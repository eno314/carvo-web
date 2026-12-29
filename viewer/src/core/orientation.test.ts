import { describe, expect, it } from 'vitest';
import {
  buildViewerBasis,
  computeSampleViewerQuat,
  multiplyQuat,
  normalizeQuat,
  removeWorldYawTwist,
  resolveCalibrationRef,
  slerpQuat,
  worldUpInDeviceFrame,
} from './orientation';
import type { ImuRawSample, MountPosition, Quat, SessionMetadata, Vec3 } from './types';

function axisAngleQuat(axis: Vec3, deg: number): Quat {
  const rad = (deg * Math.PI) / 180;
  const half = rad / 2;
  const s = Math.sin(half);
  const norm = Math.hypot(axis[0], axis[1], axis[2]);
  return [Math.cos(half), (axis[0] / norm) * s, (axis[1] / norm) * s, (axis[2] / norm) * s];
}

function makeMeta(mountPosition: MountPosition, qRef: Quat | null, gRef: Vec3 | null = null): SessionMetadata {
  return {
    sessionId: '20261212_180000_snowboard',
    activityType: 'Snowboard',
    mountPosition,
    sampleRateHz: 50,
    durationSec: 1,
    imuSampleCount: 2,
    calibration: {
      skipped: qRef === null && gRef === null,
      gravityRef: gRef,
      quaternionRef: qRef,
    },
  };
}

describe('orientation math (Carvo SSOT)', () => {
  it('maps +-30 deg pure roll consistently for Waist (X), Board (Y), and Pocket (Z) mounts', () => {
    const cases: { mount: MountPosition; qRef: Quat; rollAxis: Vec3 }[] = [
      // Waist vertical portrait: phone screen upright -> q_ref rotates Z_world to +Y_dev
      { mount: 'Waist', qRef: axisAngleQuat([1, 0, 0], 90), rollAxis: [1, 0, 0] },
      // Board flat horizontal: Z_world = +Z_dev, nose along +Y_dev
      { mount: 'Board', qRef: [1, 0, 0, 0], rollAxis: [0, 1, 0] },
      // Pocket upright sideways: Z_world = +Y_dev, roll along +Z_dev
      { mount: 'Pocket', qRef: axisAngleQuat([1, 0, 0], 90), rollAxis: [0, 0, 1] },
    ];

    for (const { mount, qRef, rollAxis } of cases) {
      const qCurr = multiplyQuat(qRef, axisAngleQuat(rollAxis, 30));
      const samples: ImuRawSample[] = [
        { elapsedMs: 0, linearAccel: null, gravity: null, gyroRadPerSec: null, quaternion: qCurr },
      ];
      const calRes = resolveCalibrationRef(samples, makeMeta(mount, qRef));
      expect(calRes.ok, `cal for ${mount}`).toBe(true);
      if (!calRes.ok) continue;

      const pose = computeSampleViewerQuat(samples[0], calRes.value);
      expect(pose, `pose for ${mount}`).not.toBeNull();
      if (!pose) continue;

      expect(pose.rollDeg).toBeCloseTo(30, 3);
      // +30 deg around nose (-Z in Three.js) => [cos(15deg), 0, 0, -sin(15deg)]
      const rad15 = (15 * Math.PI) / 180;
      expect(pose.viewerQuat[0]).toBeCloseTo(Math.cos(rad15), 4);
      expect(pose.viewerQuat[1]).toBeCloseTo(0, 4);
      expect(pose.viewerQuat[2]).toBeCloseTo(0, 4);
      expect(pose.viewerQuat[3]).toBeCloseTo(-Math.sin(rad15), 4);
    }
  });

  it('removes arbitrary 90/180 deg world-yaw twist without distorting tilt', () => {
    const qRef = axisAngleQuat([1, 0, 0], 90);
    const uRef = worldUpInDeviceFrame(qRef);
    expect(uRef).not.toBeNull();
    if (!uRef) return;

    const tilt = axisAngleQuat([1, 0, 0], -25);
    const yaw180 = axisAngleQuat(uRef, 180);
    const qRelWithYaw = multiplyQuat(yaw180, tilt);
    const qTilt = removeWorldYawTwist(uRef, qRelWithYaw);

    expect(qTilt[0]).toBeCloseTo(tilt[0], 4);
    expect(qTilt[1]).toBeCloseTo(tilt[1], 4);
    expect(qTilt[2]).toBeCloseTo(tilt[2], 4);
    expect(qTilt[3]).toBeCloseTo(tilt[3], 4);
  });

  it('uses first valid sample quaternion when calibration is skipped (SSOT match)', () => {
    const qFirst = axisAngleQuat([1, 0, 0], 90);
    const qTilted = multiplyQuat(qFirst, axisAngleQuat([1, 0, 0], 20));
    const samples: ImuRawSample[] = [
      { elapsedMs: 0, linearAccel: null, gravity: [0, 9.81, 0], gyroRadPerSec: null, quaternion: qFirst },
      { elapsedMs: 20, linearAccel: null, gravity: [0, 9.2, -3.3], gyroRadPerSec: null, quaternion: qTilted },
    ];

    const calRes = resolveCalibrationRef(samples, makeMeta('Waist', null, null));
    expect(calRes.ok).toBe(true);
    if (!calRes.ok) return;

    expect(calRes.value.source).toBe('first_sample_quaternion');
    const p0 = computeSampleViewerQuat(samples[0], calRes.value);
    const p1 = computeSampleViewerQuat(samples[1], calRes.value);
    expect(p0?.rollDeg).toBeCloseTo(0, 4);
    expect(p1?.rollDeg).toBeCloseTo(20, 3);
  });

  it('falls back to gravity with sign negation and warning when quaternions are absent', () => {
    const deg30 = (30 * Math.PI) / 180;
    // Device upright (+Y up). Rotating device +30 deg around +X rotates gravity in device frame by -30 deg around +X: (0, cos30, -sin30)
    const samples: ImuRawSample[] = [
      { elapsedMs: 0, linearAccel: null, gravity: [0, 9.81, 0], gyroRadPerSec: null, quaternion: null },
      {
        elapsedMs: 20,
        linearAccel: null,
        gravity: [0, 9.81 * Math.cos(deg30), -9.81 * Math.sin(deg30)],
        gyroRadPerSec: null,
        quaternion: null,
      },
    ];

    const calRes = resolveCalibrationRef(samples, makeMeta('Waist', null, null));
    expect(calRes.ok).toBe(true);
    if (!calRes.ok) return;

    expect(calRes.value.source).toBe('gravity_fallback');
    expect(calRes.value.warnings.length).toBeGreaterThanOrEqual(1);
    const pose = computeSampleViewerQuat(samples[1], calRes.value);
    expect(pose).not.toBeNull();
    expect(pose?.rollDeg).toBeCloseTo(30, 3);
  });

  it('handles antipodal quaternions with shortest-path SLERP', () => {
    const a: Quat = [1, 0, 0, 0];
    const bPos = axisAngleQuat([0, 0, 1], 40);
    const bNeg: Quat = [-bPos[0], -bPos[1], -bPos[2], -bPos[3]];

    const midPos = slerpQuat(a, bPos, 0.5);
    const midNeg = slerpQuat(a, bNeg, 0.5);
    const expected = axisAngleQuat([0, 0, 1], 20);

    for (let i = 0; i < 4; i++) {
      expect(midPos[i]).toBeCloseTo(expected[i], 5);
      expect(midNeg[i]).toBeCloseTo(expected[i], 5);
    }
  });

  it('survives degenerate mount axis parallel to gravity and zero-norm inputs without NaN', () => {
    // Waist roll axis is X; if u_ref is also [1, 0, 0], buildViewerBasis detects degeneracy
    expect(buildViewerBasis([1, 0, 0], 'Waist')).toBeNull();
    expect(normalizeQuat([0, 0, 0, 0])).toBeNull();

    // qRef that maps world up (+Z) onto device +X: 90 deg rotation around -Y
    const qDegenerate = axisAngleQuat([0, -1, 0], 90);
    const samples: ImuRawSample[] = [
      { elapsedMs: 0, linearAccel: null, gravity: null, gyroRadPerSec: null, quaternion: qDegenerate },
    ];
    const calRes = resolveCalibrationRef(samples, makeMeta('Waist', qDegenerate));
    expect(calRes.ok).toBe(true);
    if (!calRes.ok) return;

    expect(calRes.value.warnings.length).toBeGreaterThanOrEqual(1);
    const pose = computeSampleViewerQuat(samples[0], calRes.value);
    expect(pose).not.toBeNull();
    expect(pose?.viewerQuat.every((v) => Number.isFinite(v))).toBe(true);
  });
});
