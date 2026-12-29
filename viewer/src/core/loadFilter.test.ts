import { describe, expect, it } from 'vitest';
import { STANDARD_GRAVITY, buildLoadedRun, computeTotalGSeries } from './loadFilter';
import type { ImuRawSample, SessionMetadata } from './types';

function makeStaticSample(elapsedMs: number, ax = 0, ay = 0, az = 0): ImuRawSample {
  return {
    elapsedMs,
    linearAccel: [ax, ay, az],
    gravity: [0, STANDARD_GRAVITY, 0],
    gyroRadPerSec: [0, 0, 0],
    quaternion: [0.70710678, 0.70710678, 0, 0],
  };
}

describe('loadFilter (Butterworth 5Hz LPF & buildLoadedRun)', () => {
  it('attenuates high-frequency 20Hz linear-accel spikes on 50Hz data and converges to 1.0G at rest', () => {
    const restSamples = Array.from({ length: 50 }, (_, i) => makeStaticSample(i * 20));
    const restG = computeTotalGSeries(restSamples, 50);
    expect(restG[restG.length - 1]).toBeCloseTo(1.0, 2);

    // Alternating +/-10 m/s^2 at 25Hz (Nyquist at 50Hz) should be strongly attenuated by 5Hz Butterworth LPF
    const noisySamples = Array.from({ length: 60 }, (_, i) =>
      makeStaticSample(i * 20, 0, i % 2 === 0 ? 10 : -10, 0),
    );
    const filteredG = computeTotalGSeries(noisySamples, 50);
    const rawPeakG = (STANDARD_GRAVITY + 10) / STANDARD_GRAVITY; // ~2.02G
    const steadyTailMax = Math.max(...filteredG.slice(25));
    expect(steadyTailMax).toBeLessThan(1.15);
    expect(steadyTailMax).toBeLessThan(rawPeakG - 0.8);
  });

  it('bypasses Butterworth LPF for low-rate ai_bundle data without violating Nyquist', () => {
    const samples: ImuRawSample[] = [
      makeStaticSample(0, 0, STANDARD_GRAVITY, 0), // 2.0G raw
      makeStaticSample(500, 0, 0, 0), // 1.0G raw (2Hz effective)
    ];

    const series = computeTotalGSeries(samples, 2);
    expect(series[0]).toBeCloseTo(2.0, 4);
    expect(series[1]).toBeCloseTo(1.0, 4);

    // Even if summary.sample_rate_hz is 50, ai_bundle uses estimatedSampleRateHz (~2Hz) and bypasses LPF
    const metadata: SessionMetadata = {
      sessionId: '20261212_180000_snowboard',
      activityType: 'Snowboard',
      mountPosition: 'Waist',
      sampleRateHz: 50,
      durationSec: 120,
      imuSampleCount: 6000,
      calibration: { skipped: false, gravityRef: [0, STANDARD_GRAVITY, 0], quaternionRef: [0.70710678, 0.70710678, 0, 0] },
    };
    const runRes = buildLoadedRun({
      label: 'ai_bundle.json',
      sourceKind: 'ai_bundle',
      samples,
      metadata,
      estimatedSampleRateHz: 2,
    });
    expect(runRes.ok).toBe(true);
    if (!runRes.ok) return;
    expect(runRes.value.frames[0].totalG).toBeCloseTo(2.0, 4);
    // ai_bundle is intentionally downsampled, so no sample-count mismatch warning should fire
    expect(runRes.value.warnings.some((w) => w.includes('一致しません'))).toBe(false);
  });

  it('warns when summary.json imu_sample_count or duration_sec mismatches imu.csv', () => {
    const samples = Array.from({ length: 50 }, (_, i) => makeStaticSample(i * 20)); // ~0.98s, 50 rows
    const mismatchedMeta: SessionMetadata = {
      sessionId: '20261212_190000_snowboard',
      activityType: 'Snowboard',
      mountPosition: 'Waist',
      sampleRateHz: 50,
      durationSec: 30.0,
      imuSampleCount: 1500,
      calibration: { skipped: false, gravityRef: [0, STANDARD_GRAVITY, 0], quaternionRef: [0.70710678, 0.70710678, 0, 0] },
    };

    const runRes = buildLoadedRun({
      label: 'imu.csv',
      sourceKind: 'imu_csv',
      samples,
      metadata: mismatchedMeta,
      estimatedSampleRateHz: 50,
    });
    expect(runRes.ok).toBe(true);
    if (!runRes.ok) return;
    expect(runRes.value.warnings.length).toBeGreaterThanOrEqual(2);
  });
});
