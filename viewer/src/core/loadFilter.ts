import {
  buildWaveformSeries,
  computeLocalFallLineYaw,
  computeRidingNeutralOffset,
  computeVerticalYawRateDps,
  detectIdleSegments,
  estimateAxisFlipHint,
} from './fallLine';
import { buildGpsTrack, computeCumulativeDistanceM, sampleGpsAtTime } from './gps';
import { computeSampleViewerQuat, resolveCalibrationRef } from './orientation';
import type {
  GpsRawPoint,
  ImuRawSample,
  LoadedRun,
  NormalizedFrame,
  ParseResult,
  SessionMetadata,
  Vec3,
} from './types';

export const STANDARD_GRAVITY = 9.80665;
export const LPF_CUTOFF_HZ = 5.0;
export const LPF_MIN_SAMPLE_RATE_HZ = 12.0;

type BiquadCoeffs = readonly [b0: number, b1: number, b2: number, a1: number, a2: number];

function makeButterworthCoeffs(sampleRateHz: number, cutoffHz = LPF_CUTOFF_HZ): BiquadCoeffs {
  const k = Math.tan((Math.PI * cutoffHz) / sampleRateHz);
  const k2 = k * k;
  const s2k = Math.SQRT2 * k;
  const norm = 1 / (1 + s2k + k2);
  const b0 = k2 * norm;
  return [b0, 2 * b0, b0, 2 * (k2 - 1) * norm, (1 - s2k + k2) * norm];
}

function createBiquadState([b0, b1, b2, a1, a2]: BiquadCoeffs): (x0: number) => number {
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return (x0: number): number => {
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x0; y2 = y1; y1 = y0;
    return y0;
  };
}

export function computeTotalGSeries(
  samples: readonly ImuRawSample[],
  sampleRateHz: number | null,
): readonly number[] {
  const useLpf = sampleRateHz !== null && Number.isFinite(sampleRateHz) && sampleRateHz >= LPF_MIN_SAMPLE_RATE_HZ;
  const coeffs = useLpf ? makeButterworthCoeffs(sampleRateHz) : null;
  const fx = coeffs ? createBiquadState(coeffs) : null;
  const fy = coeffs ? createBiquadState(coeffs) : null;
  const fz = coeffs ? createBiquadState(coeffs) : null;

  return samples.map(({ linearAccel: a, gravity: g }) => {
    if (a !== null && g !== null) {
      const f: Vec3 = fx && fy && fz ? [fx(a[0]), fy(a[1]), fz(a[2])] : a;
      return Math.hypot(f[0] + g[0], f[1] + g[1], f[2] + g[2]) / STANDARD_GRAVITY;
    }
    return g !== null ? Math.hypot(g[0], g[1], g[2]) / STANDARD_GRAVITY : 1.0;
  });
}

export function buildLoadedRun(params: {
  readonly label: string;
  readonly sourceKind: 'imu_csv' | 'ai_bundle';
  readonly samples: readonly ImuRawSample[];
  readonly metadata: SessionMetadata | null;
  readonly estimatedSampleRateHz: number | null;
  readonly totalSourceRows?: number;
  readonly baseWarnings?: readonly string[];
  readonly gpsPoints?: readonly GpsRawPoint[];
  readonly imuBaseElapsedMs?: number;
}): ParseResult<LoadedRun> {
  const calRes = resolveCalibrationRef(params.samples, params.metadata);
  if (!calRes.ok) return calRes;

  const effectiveRateHz =
    params.sourceKind === 'ai_bundle'
      ? params.estimatedSampleRateHz
      : (params.metadata?.sampleRateHz ?? params.estimatedSampleRateHz);
  const gSeries = computeTotalGSeries(params.samples, effectiveRateHz);
  const gpsTrack = params.gpsPoints ? buildGpsTrack(params.gpsPoints, params.imuBaseElapsedMs ?? 0) : null;
  const gpsStartMs = gpsTrack ? gpsTrack.points[0].elapsedMs : Infinity;
  const gpsEndMs = gpsTrack ? gpsTrack.points[gpsTrack.points.length - 1].elapsedMs : -Infinity;

  const elapsedArr: number[] = [];
  const totalGArr: number[] = [];
  const rollArr: number[] = [];
  const worldYawArr: (number | null)[] = [];
  const yawRateArr: number[] = [];
  const gyroMagArr: number[] = [];
  const speedArr: (number | null)[] = [];
  const quats: NormalizedFrame['viewerQuat'][] = [];

  for (let i = 0; i < params.samples.length; i++) {
    const s = params.samples[i];
    const pose = computeSampleViewerQuat(s, calRes.value);
    if (pose === null) continue;
    elapsedArr.push(s.elapsedMs);
    totalGArr.push(gSeries[i]);
    rollArr.push(pose.rollDeg);
    worldYawArr.push(pose.worldYawRad);
    yawRateArr.push(computeVerticalYawRateDps(s, calRes.value.basis.up));
    const w = s.gyroRadPerSec;
    gyroMagArr.push(w ? Math.hypot(w[0], w[1], w[2]) : 0);
    const inGpsRange = gpsTrack !== null && s.elapsedMs >= gpsStartMs && s.elapsedMs <= gpsEndMs;
    speedArr.push(inGpsRange ? (sampleGpsAtTime(gpsTrack, s.elapsedMs)?.speedKmh ?? null) : null);
    quats.push(pose.viewerQuat);
  }
  if (elapsedArr.length === 0) return { ok: false, error: '有効な姿勢フレームを生成できませんでした。' };

  const { isIdle, ridingStartMs } = detectIdleSegments({
    elapsedMs: elapsedArr, totalG: totalGArr, gyroMagRadPerSec: gyroMagArr, speedKmh: speedArr,
  });
  const relYawArr = computeLocalFallLineYaw(elapsedArr, worldYawArr, isIdle);
  const distArr = computeCumulativeDistanceM(elapsedArr, speedArr, isIdle);
  const frames: NormalizedFrame[] = elapsedArr.map((elapsedMs, i) => ({
    elapsedMs,
    viewerQuat: quats[i],
    totalG: totalGArr[i],
    rollDeg: rollArr[i],
    worldYawRad: worldYawArr[i],
    relativeYawRad: relYawArr[i],
    yawRateDps: yawRateArr[i],
    speedKmh: speedArr[i],
    distanceM: distArr[i],
    isIdle: isIdle[i],
  }));

  const durationMs = frames[frames.length - 1].elapsedMs;
  const warnings = [...(params.baseWarnings ?? []), ...calRes.value.warnings];

  if (params.sourceKind === 'imu_csv' && params.metadata !== null) {
    const expectedCount = params.metadata.imuSampleCount;
    const actualCount = params.totalSourceRows ?? params.samples.length;
    if (expectedCount !== null && expectedCount > 0) {
      const diff = Math.abs(actualCount - expectedCount);
      if (diff > 5 && diff / expectedCount > 0.05) {
        warnings.push(
          `summary.json の imu_sample_count (${expectedCount}) と imu.csv の行数 (${actualCount}) が一致しません。別セッションの組み合わせでないか確認してください。`,
        );
      }
    }
    const expectedDur = params.metadata.durationSec;
    if (expectedDur !== null && Math.abs(durationMs / 1000 - expectedDur) > 2.0) {
      warnings.push(
        `summary.json の計測時間 (${expectedDur.toFixed(1)}秒) と imu.csv の長さ (${(durationMs / 1000).toFixed(1)}秒) が大きく異なります。`,
      );
    }
  }

  return {
    ok: true,
    value: {
      label: params.label,
      sourceKind: params.sourceKind,
      mountPosition: params.metadata?.mountPosition ?? 'Other',
      calibrationSource: calRes.value.source,
      durationMs,
      frames,
      warnings,
      detectedLandscapeMount: calRes.value.detectedLandscapeMount ?? false,
      suggestedFlip180: estimateAxisFlipHint(rollArr, yawRateArr, isIdle),
      hasWorldYaw: worldYawArr.some((y) => y !== null),
      ridingStartMs,
      neutralOffset: computeRidingNeutralOffset(frames),
      gpsTrack,
      waveform: buildWaveformSeries(frames),
    },
    warnings,
  };
}
