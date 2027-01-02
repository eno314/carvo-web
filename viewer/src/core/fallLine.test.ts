import { describe, expect, it } from 'vitest';
import {
  IDLE_MIN_DURATION_MS,
  MAX_WAVEFORM_BUCKETS,
  buildWaveformSeries,
  computeLocalFallLineYaw,
  computeRidingNeutralOffset,
  computeVerticalYawRateDps,
  detectIdleSegments,
  estimateAxisFlipHint,
} from './fallLine';
import { STANDARD_GRAVITY, buildLoadedRun } from './loadFilter';
import { sampleRunAtTime } from './playback';
import { formatNeutralOffsetBadge, formatSpeedKmh } from './viewFormat';
import type { GpsRawPoint, ImuRawSample, LoadedRun, NormalizedFrame, Quat, SessionMetadata, Vec3 } from './types';

function axisAngleQuat(axis: Vec3, deg: number): Quat {
  const half = ((deg * Math.PI) / 180) / 2;
  const s = Math.sin(half);
  const n = Math.hypot(axis[0], axis[1], axis[2]);
  return [Math.cos(half), (axis[0] / n) * s, (axis[1] / n) * s, (axis[2] / n) * s];
}

function mulQ(a: Quat, b: Quat): Quat {
  return [
    a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
    a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
    a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
    a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
  ];
}

describe('coordinate-independent vertical yaw rate & flip hint (FQ-ws-32 Slice 2)', () => {
  it('computes identical vertical yaw rate (w·u_curr) across portrait, landscape, and flipped phone orientations', () => {
    const rateRad = (60 * Math.PI) / 180; // +60 deg/s CCW (left turn)
    // Portrait (+Y up): gyro = (0, +rate, 0)
    const portrait: ImuRawSample = {
      elapsedMs: 0, linearAccel: null, gravity: [0, 9.81, 0], gyroRadPerSec: [0, rateRad, 0], quaternion: null,
    };
    // Landscape (-X up): world-up in device frame is -X, so CCW left turn has gyro = (-rate, 0, 0)
    const landscapeNegX: ImuRawSample = {
      elapsedMs: 0, linearAccel: null, gravity: [-9.81, 0, 0], gyroRadPerSec: [-rateRad, 0, 0], quaternion: null,
    };
    // Flipped landscape (+X up): gyro = (+rate, 0, 0)
    const landscapePosX: ImuRawSample = {
      elapsedMs: 0, linearAccel: null, gravity: [9.81, 0, 0], gyroRadPerSec: [rateRad, 0, 0], quaternion: null,
    };

    expect(computeVerticalYawRateDps(portrait, [0, 1, 0])).toBeCloseTo(60, 3);
    expect(computeVerticalYawRateDps(landscapeNegX, [-1, 0, 0])).toBeCloseTo(60, 3);
    expect(computeVerticalYawRateDps(landscapePosX, [1, 0, 0])).toBeCloseTo(60, 3);
  });

  it('suggests 180-deg flip hint when turn yaw rate and roll sign are positively coupled (inverted mount)', () => {
    const n = 60;
    const yawRates = Array.from({ length: n }, (_, i) => Math.sin((i / n) * Math.PI * 4) * 50);
    const isIdle = Array.from({ length: n }, () => false);
    // Correct mount: right turn (yaw < 0) => right bank (roll > 0) => negative correlation
    const normalRolls = yawRates.map((w) => -w * 0.5);
    // Inverted 180 deg mount: right turn (yaw < 0) => negative roll => positive correlation
    const flippedRolls = yawRates.map((w) => w * 0.5);

    expect(estimateAxisFlipHint(normalRolls, yawRates, isIdle)).toBe(false);
    expect(estimateAxisFlipHint(flippedRolls, yawRates, isIdle)).toBe(true);
  });
});

describe('sustained idle detection & local fall-line relative yaw', () => {
  it('detects sustained (>=2.5s) idle segments without false triggers at brief turn apexes (GPS and IMU-only)', () => {
    expect(IDLE_MIN_DURATION_MS).toBe(2_500);
    // 10s at 10Hz (100 samples): 0..3.5s idle, 3.5..10s riding with a brief 0.4s low-speed/zero-gyro apex at 6.5s
    const n = 100;
    const elapsedMs = Array.from({ length: n }, (_, i) => i * 100);
    const speedKmh = elapsedMs.map((t) => (t < 3500 ? 1.0 : t >= 6500 && t < 6900 ? 3.0 : 20.0));
    const totalG = elapsedMs.map((t) => (t < 3500 ? 1.0 : 1.35));
    const gyroMag = elapsedMs.map((t) => (t < 3500 ? 0.02 : t >= 6500 && t < 6900 ? 0.01 : 0.8));

    const withGps = detectIdleSegments({ elapsedMs, totalG, gyroMagRadPerSec: gyroMag, speedKmh });
    expect(withGps.isIdle[0]).toBe(true);
    expect(withGps.isIdle[30]).toBe(true);
    expect(withGps.ridingStartMs).toBe(3500);
    // Brief 0.4s dip at 6.5s must NOT be marked idle
    expect(withGps.isIdle[66]).toBe(false);

    // Without GPS (Surfskate): IMU activity distinguishes idle start from active riding
    const noGps = detectIdleSegments({
      elapsedMs,
      totalG,
      gyroMagRadPerSec: gyroMag,
      speedKmh: elapsedMs.map(() => null),
    });
    expect(noGps.isIdle[0]).toBe(true);
    expect(noGps.isIdle[75]).toBe(false);
    expect(noGps.ridingStartMs).toBeGreaterThanOrEqual(2500);
    expect(noGps.ridingStartMs).toBeLessThanOrEqual(4200);
  });

  it('tracks a 180-deg curving trail via active-riding zero-phase local fall-line and zeroes gravity_fallback', () => {
    // 40s run at 5Hz (200 samples): trail curves smoothly by +180 deg while rider carves ±25 deg S-turns (4s period)
    // Plus a 6s idle pause at 16..22s where rider stands sideways (+70 deg off trail)
    const n = 200;
    const elapsedMs = Array.from({ length: n }, (_, i) => i * 200);
    const isIdle = elapsedMs.map((t) => t >= 16_000 && t < 22_000);
    const worldYaw = elapsedMs.map((t, i) => {
      const trailHeading = (t / 40_000) * Math.PI; // 0 -> +180 deg
      const carve = isIdle[i] ? 1.2 : Math.sin((t / 4000) * Math.PI * 2) * ((25 * Math.PI) / 180);
      // Wrap into (-pi, pi] as real sensor output would
      const raw = trailHeading + carve;
      return Math.atan2(Math.sin(raw), Math.cos(raw));
    });

    const relYaw = computeLocalFallLineYaw(elapsedMs, worldYaw, isIdle, 14_000);
    expect(relYaw).toHaveLength(n);
    // During active riding near the end (trail turned ~160 deg), relative yaw must remain bounded S-turns (< 45 deg), NOT ~160 deg!
    const lateActiveMax = Math.max(...relYaw.slice(140, 190).map(Math.abs));
    expect((lateActiveMax * 180) / Math.PI).toBeLessThan(45);
    expect((lateActiveMax * 180) / Math.PI).toBeGreaterThan(15);

    // Gravity-only fallback (all null worldYawRad) must return all 0
    const fallback = computeLocalFallLineYaw(elapsedMs, elapsedMs.map(() => null), isIdle);
    expect(fallback.every((v) => v === 0)).toBe(true);
  });
});

describe('neutral offset, 1500-bucket waveform compression, and playback/loadFilter integration', () => {
  it('computes constant riding-neutral offset and compresses 200k frames into <= 1500 buckets preserving peaks', () => {
    const bank20 = axisAngleQuat([0, 0, -1], 20);
    const neutral = computeRidingNeutralOffset(
      Array.from({ length: 50 }, () => ({ viewerQuat: bank20, isIdle: false })),
    );
    expect(neutral).not.toBeNull();
    expect(neutral?.rollOffsetDeg).toBeCloseTo(20, 2);
    expect(neutral?.pitchOffsetDeg).toBeCloseTo(0, 2);
    expect(formatNeutralOffsetBadge(neutral)).toContain('20');
    expect(formatSpeedKmh(23.46)).toBe('23.5 km/h');
    expect(formatSpeedKmh(null)).toBe('-- km/h');

    // Build 10,000 synthetic frames with a sharp yaw-rate & G spike in the middle
    const frames: NormalizedFrame[] = Array.from({ length: 10_000 }, (_, i) => ({
      elapsedMs: i * 20,
      viewerQuat: [1, 0, 0, 0],
      totalG: i === 5000 ? 3.4 : 1.0,
      rollDeg: 0,
      yawRateDps: i === 5000 ? -140 : 10,
      speedKmh: 20,
      isIdle: false,
    }));
    const wf = buildWaveformSeries(frames);
    expect(wf.buckets.length).toBeLessThanOrEqual(MAX_WAVEFORM_BUCKETS);
    expect(wf.maxTotalG).toBeCloseTo(3.4, 3);
    expect(wf.maxAbsYawRateDps).toBeCloseTo(140, 3);
    expect(wf.buckets.some((b) => b.minYawRateDps <= -139 && b.maxTotalG >= 3.3)).toBe(true);
  });

  it('interpolates relativeYawRad across ±pi seam in sampleRunAtTime and wires buildLoadedRun end-to-end', () => {
    const run: LoadedRun = {
      label: 'seam.csv',
      sourceKind: 'imu_csv',
      mountPosition: 'Waist',
      calibrationSource: 'summary_quaternion',
      durationMs: 1000,
      frames: [
        {
          elapsedMs: 0, viewerQuat: [1, 0, 0, 0], totalG: 1.0, rollDeg: 0,
          relativeYawRad: (170 * Math.PI) / 180, yawRateDps: 20, speedKmh: 10, distanceM: 0, isIdle: false,
        },
        {
          elapsedMs: 1000, viewerQuat: [1, 0, 0, 0], totalG: 1.4, rollDeg: 10,
          relativeYawRad: (-170 * Math.PI) / 180, yawRateDps: 40, speedKmh: 20, distanceM: 5, isIdle: false,
        },
      ],
      warnings: [],
    };
    const mid = sampleRunAtTime(run, 500);
    expect(Math.abs(mid.relativeYawRad ?? 0)).toBeCloseTo(Math.PI, 4);
    expect(mid.speedKmh).toBeCloseTo(15, 4);
    expect(mid.distanceM).toBeCloseTo(2.5, 4);

    // End-to-end buildLoadedRun with GPS + IMU populates gpsTrack, waveform, ridingStartMs, neutralOffset
    const qRef = axisAngleQuat([1, 0, 0], 90);
    const samples: ImuRawSample[] = Array.from({ length: 40 }, (_, i) => ({
      elapsedMs: i * 100,
      linearAccel: [0, 0, 0],
      gravity: [0, STANDARD_GRAVITY, 0],
      gyroRadPerSec: [0, Math.sin(i * 0.4) * 0.8, 0],
      quaternion: mulQ(qRef, axisAngleQuat([1, 0, 0], Math.sin(i * 0.4) * 20)),
    }));
    const gpsPoints: GpsRawPoint[] = [
      { rawElapsedMs: 1000, lat: 36.6500, lon: 137.8500, speedMps: 6.0, bearingDeg: 180, accuracyM: 8.0 },
      { rawElapsedMs: 4900, lat: 36.6498, lon: 137.8500, speedMps: 7.0, bearingDeg: 180, accuracyM: 8.0 },
    ];
    const meta: SessionMetadata = {
      sessionId: '20261230_140436_snowboard',
      activityType: 'Snowboard',
      mountPosition: 'Waist',
      sampleRateHz: 10,
      durationSec: 3.9,
      imuSampleCount: 40,
      calibration: { skipped: false, gravityRef: [0, STANDARD_GRAVITY, 0], quaternionRef: qRef },
    };
    const res = buildLoadedRun({
      label: 'imu.csv',
      sourceKind: 'imu_csv',
      samples,
      metadata: meta,
      estimatedSampleRateHz: 10,
      gpsPoints,
      imuBaseElapsedMs: 1000,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.gpsTrack?.points).toHaveLength(2);
    expect(res.value.waveform?.buckets.length).toBeGreaterThan(0);
    expect(res.value.hasWorldYaw).toBe(true);
    expect(res.value.ridingStartMs).toBe(0);
    expect(res.value.frames[39].distanceM).toBeGreaterThan(15);
  });

  it('falls back to IMU idle detection before delayed first GPS fix and guards non-finite waveform buckets', () => {
    const qRef = axisAngleQuat([1, 0, 0], 90);
    // 0..4.0s stationary (IMU idle), 4.0..8.0s active riding; GPS first locks late at t=5.0s with 25 km/h
    const samples: ImuRawSample[] = Array.from({ length: 80 }, (_, i) => {
      const tMs = i * 100;
      const riding = tMs >= 4000;
      return {
        elapsedMs: tMs,
        linearAccel: riding ? [0, 3.0, 0] : [0, 0, 0],
        gravity: [0, STANDARD_GRAVITY, 0],
        gyroRadPerSec: riding ? [0, 0.9, 0] : [0, 0, 0],
        quaternion: qRef,
      };
    });
    const delayedGps: GpsRawPoint[] = [
      { rawElapsedMs: 5000, lat: 36.6500, lon: 137.8500, speedMps: 7.0, bearingDeg: 180, accuracyM: 8.0 },
      { rawElapsedMs: 7900, lat: 36.6498, lon: 137.8500, speedMps: 7.0, bearingDeg: 180, accuracyM: 8.0 },
    ];
    const res = buildLoadedRun({
      label: 'delayed-gps.csv',
      sourceKind: 'imu_csv',
      samples,
      metadata: null,
      estimatedSampleRateHz: 10,
      gpsPoints: delayedGps,
      imuBaseElapsedMs: 0,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // Before GPS lock (t < 5000), speedKmh must be null (not clamped to 25.2 km/h) so IMU detects leading idle!
    expect(res.value.frames[0].speedKmh).toBeNull();
    expect(res.value.frames[0].isIdle).toBe(true);
    expect(res.value.frames[0].distanceM).toBe(0);
    expect(res.value.frames[20].distanceM).toBe(0);
    expect(res.value.ridingStartMs).toBeGreaterThanOrEqual(3000);

    // Non-finite yawRateDps bucket must never leak Infinity into maxAbsYawRateDps
    const nanWf = buildWaveformSeries([
      { elapsedMs: 0, viewerQuat: [1, 0, 0, 0], totalG: Number.NaN, rollDeg: 0, yawRateDps: Number.NaN, isIdle: false },
    ]);
    expect(Number.isFinite(nanWf.maxAbsYawRateDps)).toBe(true);
    expect(nanWf.maxAbsYawRateDps).toBe(0);
    expect(nanWf.buckets[0].minYawRateDps).toBe(0);
    expect(nanWf.buckets[0].maxYawRateDps).toBe(0);
  });
});
