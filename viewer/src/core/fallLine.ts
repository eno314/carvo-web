import { conjugateQuat, multiplyQuat, normalizeQuat, worldUpInDeviceFrame, wrapPi } from './orientation';
import type { ImuRawSample, NormalizedFrame, Quat, RidingNeutralOffset, Vec3, WaveformBucket, WaveformSeries } from './types';

export const IDLE_MIN_DURATION_MS = 2_500;
export const FALL_LINE_WINDOW_MS = 14_000;
export const MAX_WAVEFORM_BUCKETS = 1_500;

const RAD_TO_DEG = 180 / Math.PI;
const IDLE_SPEED_KMH = 5.0;
const IDLE_G_RMS = 0.08;
const IDLE_GYRO_RMS = 0.25;
const IMU_RMS_HALF_WIN_MS = 500;
const MAX_NEUTRAL_SAMPLES = 2_000;
const MIN_FLIP_TURN_DPS = 15;
const MIN_FLIP_SAMPLES = 20;
const FLIP_CORR_THRESHOLD = 0.25;
const ID_QUAT: Quat = [1, 0, 0, 0];

const normVec = (v: Vec3): Vec3 | null => {
  if (!Number.isFinite(v[0]) || !Number.isFinite(v[1]) || !Number.isFinite(v[2])) return null;
  const n = Math.hypot(v[0], v[1], v[2]);
  return n >= 1e-9 ? [v[0] / n, v[1] / n, v[2] / n] : null;
};

export function computeVerticalYawRateDps(sample: ImuRawSample, fallbackUp: Vec3): number {
  const w = sample.gyroRadPerSec;
  if (w === null || !Number.isFinite(w[0]) || !Number.isFinite(w[1]) || !Number.isFinite(w[2])) return 0;
  const qUnit = sample.quaternion ? normalizeQuat(sample.quaternion) : null;
  const uCurr = (sample.gravity ? normVec(sample.gravity) : null) ?? (qUnit ? worldUpInDeviceFrame(qUnit) : null) ?? normVec(fallbackUp);
  if (uCurr === null) return 0;
  const rateRad = w[0] * uCurr[0] + w[1] * uCurr[1] + w[2] * uCurr[2];
  return Number.isFinite(rateRad) ? rateRad * RAD_TO_DEG : 0;
}

export function detectIdleSegments(params: {
  readonly elapsedMs: readonly number[];
  readonly totalG: readonly number[];
  readonly gyroMagRadPerSec: readonly number[];
  readonly speedKmh: readonly (number | null)[];
}): { readonly isIdle: readonly boolean[]; readonly ridingStartMs: number } {
  const { elapsedMs, totalG, gyroMagRadPerSec, speedKmh } = params;
  const n = elapsedMs.length;
  if (n === 0) return { isIdle: [], ridingStartMs: 0 };

  const prefG2 = new Float64Array(n + 1);
  const prefW2 = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const dg = (Number.isFinite(totalG[i]) ? totalG[i] : 1.0) - 1.0;
    const w = Number.isFinite(gyroMagRadPerSec[i]) ? gyroMagRadPerSec[i] : 0;
    prefG2[i + 1] = prefG2[i] + dg * dg;
    prefW2[i + 1] = prefW2[i] + w * w;
  }

  const instantIdle = new Uint8Array(n);
  let lo = 0, hi = 0;
  for (let i = 0; i < n; i++) {
    const t = elapsedMs[i];
    while (lo < i && t - elapsedMs[lo] > IMU_RMS_HALF_WIN_MS) lo++;
    while (hi + 1 < n && elapsedMs[hi + 1] - t <= IMU_RMS_HALF_WIN_MS) hi++;
    const spd = speedKmh[i];
    if (spd !== null && spd !== undefined && Number.isFinite(spd) && spd >= 0) {
      instantIdle[i] = spd < IDLE_SPEED_KMH ? 1 : 0;
    } else {
      const cnt = hi - lo + 1;
      const gRms = Math.sqrt((prefG2[hi + 1] - prefG2[lo]) / cnt);
      const wRms = Math.sqrt((prefW2[hi + 1] - prefW2[lo]) / cnt);
      instantIdle[i] = gRms < IDLE_G_RMS && wRms < IDLE_GYRO_RMS ? 1 : 0;
    }
  }

  const isIdle = new Array<boolean>(n).fill(false);
  let i = 0;
  while (i < n) {
    if (instantIdle[i] === 0) { i++; continue; }
    const start = i;
    while (i < n && instantIdle[i] === 1) i++;
    const end = i - 1;
    const span = elapsedMs[end] - elapsedMs[start];
    const nextSpan = i < n ? elapsedMs[i] - elapsedMs[start] : span;
    if (span >= IDLE_MIN_DURATION_MS || nextSpan >= IDLE_MIN_DURATION_MS) {
      for (let k = start; k <= end; k++) isIdle[k] = true;
    }
  }

  const firstRiding = isIdle.findIndex((idle) => !idle);
  return { isIdle, ridingStartMs: firstRiding >= 0 ? elapsedMs[firstRiding] : (elapsedMs[0] ?? 0) };
}

export function computeLocalFallLineYaw(
  elapsedMs: readonly number[],
  worldYawRad: readonly (number | null)[],
  isIdle: readonly boolean[],
  windowMs = FALL_LINE_WINDOW_MS,
): readonly number[] {
  const n = elapsedMs.length;
  if (n === 0) return [];
  const firstValidIdx = worldYawRad.findIndex((y) => y !== null && Number.isFinite(y));
  if (firstValidIdx < 0) return new Array<number>(n).fill(0);

  const unwrapped = new Float64Array(n);
  let prevWrapped = worldYawRad[firstValidIdx]!;
  let acc = prevWrapped;
  for (let i = 0; i < n; i++) {
    const y = worldYawRad[i];
    if (y !== null && Number.isFinite(y)) {
      acc += wrapPi(y - prevWrapped);
      prevWrapped = y;
    }
    unwrapped[i] = acc;
  }

  const halfWin = Math.max(windowMs / 2, 1);
  const fallLine = new Float64Array(n);
  const hasFallLine = new Uint8Array(n);
  let lo = 0, hi = -1, sumV = 0, sumW = 0;

  for (let i = 0; i < n; i++) {
    const t = elapsedMs[i];
    while (hi + 1 < n && elapsedMs[hi + 1] - t <= halfWin) {
      hi++;
      if (!isIdle[hi] && worldYawRad[hi] !== null && Number.isFinite(worldYawRad[hi]!)) {
        sumV += unwrapped[hi];
        sumW += 1;
      }
    }
    while (lo <= hi && t - elapsedMs[lo] > halfWin) {
      if (!isIdle[lo] && worldYawRad[lo] !== null && Number.isFinite(worldYawRad[lo]!)) {
        sumV -= unwrapped[lo];
        sumW -= 1;
      }
      lo++;
    }
    if (sumW > 0) {
      fallLine[i] = sumV / sumW;
      hasFallLine[i] = 1;
    }
  }

  // Forward-hold across idle gaps, then backfill leading gaps
  let lastValid = unwrapped[firstValidIdx];
  for (let i = 0; i < n; i++) {
    if (hasFallLine[i] === 1 && !isIdle[i]) lastValid = fallLine[i];
    else if (hasFallLine[i] === 0 || isIdle[i]) fallLine[i] = lastValid;
  }
  const firstActive = isIdle.findIndex((idle, idx) => !idle && hasFallLine[idx] === 1);
  if (firstActive > 0) {
    for (let i = 0; i < firstActive; i++) fallLine[i] = fallLine[firstActive];
  }

  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    out[i] = worldYawRad[i] !== null && Number.isFinite(worldYawRad[i]!) ? wrapPi(unwrapped[i] - fallLine[i]) : 0;
  }
  return out;
}

const percentile = (sorted: ArrayLike<number>, len: number, p: number): number =>
  sorted[Math.min(len - 1, Math.max(0, Math.floor((len - 1) * p)))];

export function computeRidingNeutralOffset(
  frames: readonly { readonly viewerQuat: Quat; readonly isIdle?: boolean }[],
): RidingNeutralOffset | null {
  const n = frames.length;
  if (n === 0) return null;
  const stride = Math.max(1, Math.ceil(n / MAX_NEUTRAL_SAMPLES));
  const maxSamples = Math.ceil(n / stride);
  const rolls = new Float64Array(maxSamples);
  const pitches = new Float64Array(maxSamples);
  let count = 0;

  const collect = (includeIdle: boolean): void => {
    for (let i = 0; i < n && count < maxSamples; i += stride) {
      if (!includeIdle && frames[i].isIdle === true) continue;
      const q = normalizeQuat(frames[i].viewerQuat) ?? ID_QUAT;
      const sign = q[0] < 0 ? -1 : 1;
      const w = sign * q[0], x = sign * q[1], z = sign * q[3];
      rolls[count] = 2 * Math.atan2(-z, w);
      pitches[count] = 2 * Math.atan2(x, w);
      count++;
    }
  };
  collect(false);
  if (count === 0) collect(true);
  if (count === 0) return null;

  const rSlice = rolls.subarray(0, count).sort();
  const pSlice = pitches.subarray(0, count).sort();
  const rollRad = count >= 5 ? (percentile(rSlice, count, 0.1) + percentile(rSlice, count, 0.9)) / 2 : percentile(rSlice, count, 0.5);
  const pitchRad = percentile(pSlice, count, 0.5);
  const qRoll: Quat = [Math.cos(rollRad / 2), 0, 0, -Math.sin(rollRad / 2)];
  const qPitch: Quat = [Math.cos(pitchRad / 2), Math.sin(pitchRad / 2), 0, 0];
  const qNeutral = normalizeQuat(multiplyQuat(qPitch, qRoll)) ?? ID_QUAT;
  return {
    invTiltQuat: conjugateQuat(qNeutral),
    rollOffsetDeg: rollRad * RAD_TO_DEG,
    pitchOffsetDeg: pitchRad * RAD_TO_DEG,
  };
}

export function estimateAxisFlipHint(
  rollDeg: readonly number[],
  yawRateDps: readonly number[],
  isIdle: readonly boolean[],
): boolean {
  let cnt = 0, sumR = 0, sumW = 0, sumRR = 0, sumWW = 0, sumRW = 0;
  for (let i = 0; i < rollDeg.length; i++) {
    if (isIdle[i]) continue;
    const r = rollDeg[i], w = yawRateDps[i];
    if (!Number.isFinite(r) || !Number.isFinite(w) || Math.abs(w) < MIN_FLIP_TURN_DPS) continue;
    cnt++; sumR += r; sumW += w; sumRR += r * r; sumWW += w * w; sumRW += r * w;
  }
  if (cnt < MIN_FLIP_SAMPLES) return false;
  const cov = sumRW - (sumR * sumW) / cnt;
  const varR = sumRR - (sumR * sumR) / cnt;
  const varW = sumWW - (sumW * sumW) / cnt;
  if (varR <= 1e-6 || varW <= 1e-6) return false;
  return cov / Math.sqrt(varR * varW) > FLIP_CORR_THRESHOLD;
}

export function buildWaveformSeries(frames: readonly NormalizedFrame[], maxBuckets = MAX_WAVEFORM_BUCKETS): WaveformSeries {
  if (frames.length === 0) return { durationMs: 0, buckets: [], maxAbsYawRateDps: 0, maxSpeedKmh: 0, maxTotalG: 1 };
  const durationMs = frames[frames.length - 1].elapsedMs;
  const bucketCount = Math.min(Math.max(1, Math.floor(maxBuckets)), frames.length);
  const buckets: WaveformBucket[] = [];
  let maxAbsYawRateDps = 0, maxSpeedKmh = 0, maxTotalG = 1;

  for (let b = 0; b < bucketCount; b++) {
    const startIdx = Math.floor((b * frames.length) / bucketCount);
    const endIdx = Math.max(startIdx + 1, Math.floor(((b + 1) * frames.length) / bucketCount));
    let minY = Infinity, maxY = -Infinity, maxG = 0, sumSpd = 0, spdCnt = 0, idleCnt = 0;
    for (let i = startIdx; i < endIdx; i++) {
      const f = frames[i];
      const yr = f.yawRateDps ?? 0;
      if (Number.isFinite(yr)) {
        if (yr < minY) minY = yr;
        if (yr > maxY) maxY = yr;
      }
      if (Number.isFinite(f.totalG) && f.totalG > maxG) maxG = f.totalG;
      if (f.speedKmh !== null && f.speedKmh !== undefined && Number.isFinite(f.speedKmh)) {
        sumSpd += f.speedKmh; spdCnt++;
        if (f.speedKmh > maxSpeedKmh) maxSpeedKmh = f.speedKmh;
      }
      if (f.isIdle) idleCnt++;
    }
    const safeMinY = Number.isFinite(minY) ? minY : 0;
    const safeMaxY = Number.isFinite(maxY) ? maxY : 0;
    const absY = Math.max(Math.abs(safeMinY), Math.abs(safeMaxY));
    if (absY > maxAbsYawRateDps) maxAbsYawRateDps = absY;
    if (maxG > maxTotalG) maxTotalG = maxG;
    buckets.push({
      startMs: frames[startIdx].elapsedMs,
      endMs: frames[endIdx - 1].elapsedMs,
      minYawRateDps: safeMinY,
      maxYawRateDps: safeMaxY,
      maxTotalG: maxG,
      avgSpeedKmh: spdCnt > 0 ? sumSpd / spdCnt : null,
      isIdle: idleCnt * 2 > endIdx - startIdx,
    });
  }
  return { durationMs, buckets, maxAbsYawRateDps, maxSpeedKmh, maxTotalG };
}
