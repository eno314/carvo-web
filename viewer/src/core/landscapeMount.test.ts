import { describe, expect, it } from 'vitest';
import {
  MOUNT_DEGENERATE_NORM,
  buildViewerBasis,
  computeSampleViewerQuat,
  decomposeWorldYawAndTilt,
  mapTiltToViewerQuat,
  multiplyQuat,
  removeWorldYawTwist,
  resolveCalibrationRef,
  worldUpInDeviceFrame,
  type ViewerBasis,
} from './orientation';
import {
  DEFAULT_SLOT_VIEW_ADJUST,
  applySlotViewAdjust,
  lerpAngleRad,
  wrapPi,
} from './viewAdjust';
import type {
  ImuRawSample,
  MountPosition,
  Quat,
  RidingNeutralOffset,
  SampledPose,
  SessionMetadata,
  Vec3,
} from './types';

function axisAngleQuat(axis: Vec3, deg: number): Quat {
  const rad = (deg * Math.PI) / 180;
  const half = rad / 2;
  const s = Math.sin(half);
  const norm = Math.hypot(axis[0], axis[1], axis[2]);
  return [Math.cos(half), (axis[0] / norm) * s, (axis[1] / norm) * s, (axis[2] / norm) * s];
}

function normalize3(v: Vec3): Vec3 {
  const n = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / n, v[1] / n, v[2] / n];
}

function rotateVecByQuat(q: Quat, v: Vec3): Vec3 {
  const [w, x, y, z] = q;
  const vx = v[0];
  const vy = v[1];
  const vz = v[2];
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [
    vx + w * tx + (y * tz - z * ty),
    vy + w * ty + (z * tx - x * tz),
    vz + w * tz + (x * ty - y * tx),
  ];
}

function makeMeta(mountPosition: MountPosition, qRef: Quat | null, gRef: Vec3 | null = null): SessionMetadata {
  return {
    sessionId: '20261230_140436_snowboard',
    activityType: 'Snowboard',
    mountPosition,
    sampleRateHz: 50,
    durationSec: 77.9,
    imuSampleCount: 3895,
    calibration: {
      skipped: qRef === null && gRef === null,
      gravityRef: gRef,
      quaternionRef: qRef,
    },
  };
}

describe('landscape Waist mount auto-detection & orientation extensions (FQ-ws-32 Slice 0)', () => {
  it('auto-detects landscape Waist mounts from real snowboard calibrations without axis collapse', () => {
    expect(MOUNT_DEGENERATE_NORM).toBeCloseTo(0.5, 6);

    // Real 2026-12-30 snowboard calibrations:
    // 140436: uRef ≈ [-0.992, -0.059, -0.113] (7.3 deg from -X)
    // 140253: uRef ≈ [-1.000, -0.001, -0.003] (0.2 deg from -X)
    // 154855: uRef ≈ [+0.989, -0.069, -0.128] (8.3 deg from +X, flipped phone)
    const realCases: { name: string; qRef: Quat; expectedUxSign: number }[] = [
      {
        name: '140436 landscape (-X up, 7.3 deg tilt)',
        qRef: [0.10603256326071571, 0.7199154506664264, 0.2394236951286722, -0.6427714474298398],
        expectedUxSign: -1,
      },
      {
        name: '154855 flipped landscape (+X up, 8.3 deg tilt)',
        qRef: multiplyQuat(axisAngleQuat([0, -1, 0], 82), axisAngleQuat([1, 0, 0], 10)),
        expectedUxSign: 1,
      },
    ];

    for (const tc of realCases) {
      const uRef = worldUpInDeviceFrame(tc.qRef);
      expect(uRef, tc.name).not.toBeNull();
      if (!uRef) continue;
      expect(Math.sign(uRef[0])).toBe(tc.expectedUxSign);

      // buildViewerBasis itself must reject near-vertical Waist X axis (< 30 deg from vertical)
      expect(buildViewerBasis(uRef, 'Waist'), `${tc.name} basis null`).toBeNull();

      // Pure +25 deg roll around the horizontal projection of phone long-edge Y
      const dotYU = uRef[1];
      const yHoriz = normalize3([-dotYU * uRef[0], 1 - dotYU * uRef[1], -dotYU * uRef[2]]);
      const qCurr = multiplyQuat(tc.qRef, axisAngleQuat(yHoriz, 25));
      const samples: ImuRawSample[] = [
        { elapsedMs: 0, linearAccel: null, gravity: null, gyroRadPerSec: null, quaternion: qCurr },
      ];

      const calRes = resolveCalibrationRef(samples, makeMeta('Waist', tc.qRef));
      expect(calRes.ok, tc.name).toBe(true);
      if (!calRes.ok) continue;

      expect(calRes.value.detectedLandscapeMount).toBe(true);
      expect(calRes.value.warnings.length).toBeGreaterThanOrEqual(1);
      // Forward axis should align with horizontal projection of +Y, not arbitrary X-tilt noise
      const fwdDotY =
        calRes.value.basis.forward[0] * yHoriz[0] +
        calRes.value.basis.forward[1] * yHoriz[1] +
        calRes.value.basis.forward[2] * yHoriz[2];
      expect(fwdDotY).toBeCloseTo(1.0, 5);

      const pose = computeSampleViewerQuat(samples[0], calRes.value);
      expect(pose).not.toBeNull();
      if (!pose) continue;

      expect(pose.rollDeg).toBeCloseTo(25, 3);
      // Pure roll around -Z => x and y components of viewerQuat must be ~0 (no pitch leakage!)
      expect(pose.viewerQuat[1]).toBeCloseTo(0, 4);
      expect(pose.viewerQuat[2]).toBeCloseTo(0, 4);
      expect(pose.viewerQuat[3]).toBeCloseTo(-Math.sin((12.5 * Math.PI) / 180), 4);
    }
  });

  it('preserves portrait Waist, flat Board, and upright Pocket even at 40 deg tilt', () => {
    // Portrait Waist tilted 40 deg sideways: X is 50 deg from vertical (sin(50deg)=0.766 >= 0.50)
    const uTilted = normalize3([Math.sin((40 * Math.PI) / 180), Math.cos((40 * Math.PI) / 180), 0]);
    expect(buildViewerBasis(uTilted, 'Waist')).not.toBeNull();

    const qPortraitTilted = multiplyQuat(axisAngleQuat([1, 0, 0], 90), axisAngleQuat([0, 0, 1], 40));
    const samples: ImuRawSample[] = [
      { elapsedMs: 0, linearAccel: null, gravity: null, gyroRadPerSec: null, quaternion: qPortraitTilted },
    ];
    const calRes = resolveCalibrationRef(samples, makeMeta('Waist', qPortraitTilted));
    expect(calRes.ok).toBe(true);
    if (!calRes.ok) return;
    expect(calRes.value.detectedLandscapeMount).toBe(false);
    expect(calRes.value.warnings).toHaveLength(0);
  });

  it('decomposes signed worldYawRad invariant to antipodal -q and exposes null on gravity fallback', () => {
    const qRef = axisAngleQuat([1, 0, 0], 90);
    const uRef = worldUpInDeviceFrame(qRef)!;
    const tilt = axisAngleQuat([1, 0, 0], -20);

    for (const yawDeg of [90, -120, 175, -175]) {
      const qYaw = axisAngleQuat(uRef, yawDeg);
      const qRel = multiplyQuat(qYaw, tilt);
      const qRelNeg: Quat = [-qRel[0], -qRel[1], -qRel[2], -qRel[3]];

      const pos = decomposeWorldYawAndTilt(uRef, qRel);
      const neg = decomposeWorldYawAndTilt(uRef, qRelNeg);
      const legacyTilt = removeWorldYawTwist(uRef, qRel);

      expect((pos.worldYawRad * 180) / Math.PI).toBeCloseTo(yawDeg, 3);
      expect((neg.worldYawRad * 180) / Math.PI).toBeCloseTo(yawDeg, 3);
      for (let i = 0; i < 4; i++) {
        expect(pos.qTilt[i]).toBeCloseTo(legacyTilt[i], 5);
        expect(neg.qTilt[i]).toBeCloseTo(legacyTilt[i], 5);
      }
    }

    // Gravity-only fallback must report worldYawRad: null
    const gravSamples: ImuRawSample[] = [
      { elapsedMs: 0, linearAccel: null, gravity: [0, 9.81, 0], gyroRadPerSec: null, quaternion: null },
    ];
    const gravCal = resolveCalibrationRef(gravSamples, makeMeta('Waist', null, [0, 9.81, 0]));
    expect(gravCal.ok).toBe(true);
    if (!gravCal.ok) return;
    const gravPose = computeSampleViewerQuat(gravSamples[0], gravCal.value);
    expect(gravPose?.worldYawRad).toBeNull();
  });
});

describe('O(1) slot view adjustment & relative yaw composition (viewAdjust.ts)', () => {
  it('applies mountYawOffsetDeg identically to rotating viewer basis around up', () => {
    const qRef = axisAngleQuat([1, 0, 0], 90);
    // Combine roll +25 deg around X and pitch +15 deg around Z
    const qCurr = multiplyQuat(multiplyQuat(qRef, axisAngleQuat([1, 0, 0], 25)), axisAngleQuat([0, 0, 1], 15));
    const samples: ImuRawSample[] = [
      { elapsedMs: 0, linearAccel: null, gravity: null, gyroRadPerSec: null, quaternion: qCurr },
    ];
    const calRes = resolveCalibrationRef(samples, makeMeta('Waist', qRef));
    expect(calRes.ok).toBe(true);
    if (!calRes.ok) return;

    const basePose = computeSampleViewerQuat(samples[0], calRes.value)!;
    const { qTilt } = decomposeWorldYawAndTilt(
      calRes.value.basis.up,
      multiplyQuat([qRef[0], -qRef[1], -qRef[2], -qRef[3]], qCurr),
    );

    const sampled: SampledPose = {
      viewerQuat: basePose.viewerQuat,
      totalG: 1.2,
      rollDeg: basePose.rollDeg,
      ended: false,
      relativeYawRad: 0,
    };

    for (const phiDeg of [-90, -45, 90, 180]) {
      const phi = (phiDeg * Math.PI) / 180;
      const c = Math.cos(phi);
      const s = Math.sin(phi);
      const { right, up, forward } = calRes.value.basis;
      // Rotate basis around +up by +phi (CCW):
      // forward' = cos(phi)*forward - sin(phi)*right
      // right'   = cos(phi)*right   + sin(phi)*forward
      const rotatedBasis: ViewerBasis = {
        up,
        forward: [
          c * forward[0] - s * right[0],
          c * forward[1] - s * right[1],
          c * forward[2] - s * right[2],
        ],
        right: [
          c * right[0] + s * forward[0],
          c * right[1] + s * forward[1],
          c * right[2] + s * forward[2],
        ],
      };
      const expectedQuat = mapTiltToViewerQuat(qTilt, rotatedBasis);
      const expectedRollDeg = 2 * Math.atan2(-expectedQuat[3], expectedQuat[0]) * (180 / Math.PI);

      const adjusted = applySlotViewAdjust(
        sampled,
        { ...DEFAULT_SLOT_VIEW_ADJUST, mountYawOffsetDeg: phiDeg, applyRelativeYaw: false },
        null,
      );

      for (let i = 0; i < 4; i++) {
        expect(adjusted.rigQuat[i], `phi=${phiDeg} q[${i}]`).toBeCloseTo(expectedQuat[i], 5);
      }
      expect(adjusted.adjustedRollDeg, `phi=${phiDeg} roll`).toBeCloseTo(expectedRollDeg, 4);
    }

    // 180 deg flip on pure roll must negate rollDeg cleanly
    const pureRollPose: SampledPose = {
      viewerQuat: axisAngleQuat([0, 0, -1], 28),
      totalG: 1.0,
      rollDeg: 28,
      ended: false,
    };
    const flipped = applySlotViewAdjust(
      pureRollPose,
      { ...DEFAULT_SLOT_VIEW_ADJUST, mountYawOffsetDeg: 180, applyRelativeYaw: false },
      null,
    );
    expect(flipped.adjustedRollDeg).toBeCloseTo(-28, 4);
  });

  it('left-multiplies relative yaw without tilting board into ground and supports opt-in neutral offset', () => {
    const bank30 = axisAngleQuat([0, 0, -1], 30);
    const yaw60Rad = (60 * Math.PI) / 180;
    const pose: SampledPose = {
      viewerQuat: bank30,
      totalG: 1.5,
      rollDeg: 30,
      ended: false,
      relativeYawRad: yaw60Rad,
    };

    const withYaw = applySlotViewAdjust(
      pose,
      { ...DEFAULT_SLOT_VIEW_ADJUST, applyRelativeYaw: true },
      null,
    );
    // Board's local +Y rotated by rigQuat must still have Y component = cos(30 deg) (pure bank angle preserved!)
    const boardUp = rotateVecByQuat(withYaw.rigQuat, [0, 1, 0]);
    expect(boardUp[1]).toBeCloseTo(Math.cos((30 * Math.PI) / 180), 5);
    // Board's local nose (-Z) rotated by +60 deg around +Y should point toward (-sin60, 0, -cos60)
    const boardNose = rotateVecByQuat(withYaw.rigQuat, [0, 0, -1]);
    expect(boardNose[0]).toBeCloseTo(-Math.sin(yaw60Rad), 5);
    expect(boardNose[1]).toBeCloseTo(0, 5);
    expect(boardNose[2]).toBeCloseTo(-Math.cos(yaw60Rad), 5);

    // Opt-in neutral correction cancels matching neutral pose even under non-zero mountYawOffsetDeg
    const invBank30: Quat = [bank30[0], -bank30[1], -bank30[2], -bank30[3]];
    const neutral: RidingNeutralOffset = {
      invTiltQuat: invBank30,
      rollOffsetDeg: 30,
      pitchOffsetDeg: 0,
    };
    const corrected = applySlotViewAdjust(
      pose,
      {
        ...DEFAULT_SLOT_VIEW_ADJUST,
        mountYawOffsetDeg: 45,
        applyRelativeYaw: false,
        applyNeutralCorrection: true,
      },
      neutral,
    );
    expect(corrected.adjustedRollDeg).toBeCloseTo(0, 4);
    expect(corrected.rigQuat[0]).toBeCloseTo(1, 5);

    // Default (applyNeutralCorrection: false) leaves pose un-neutralized
    const uncorrected = applySlotViewAdjust(
      pose,
      { ...DEFAULT_SLOT_VIEW_ADJUST, applyRelativeYaw: false, applyNeutralCorrection: false },
      neutral,
    );
    expect(uncorrected.adjustedRollDeg).toBeCloseTo(30, 4);
  });

  it('wraps and interpolates angles across the ±pi seam via shortest path', () => {
    expect(wrapPi(Math.PI + 0.2)).toBeCloseTo(-Math.PI + 0.2, 6);
    expect(wrapPi(-Math.PI - 0.2)).toBeCloseTo(Math.PI - 0.2, 6);

    const a = (170 * Math.PI) / 180;
    const b = (-170 * Math.PI) / 180;
    const mid = lerpAngleRad(a, b, 0.5);
    expect(Math.abs(mid)).toBeCloseTo(Math.PI, 5);

    const quarter = lerpAngleRad(a, b, 0.25);
    expect((quarter * 180) / Math.PI).toBeCloseTo(175, 4);
  });
});
