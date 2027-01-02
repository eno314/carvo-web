import { slerpQuat } from './orientation';
import { lerpAngleRad } from './viewAdjust';
import type { LoadedRun, NormalizedFrame, PlaybackSpeed, SampledPose } from './types';

export interface PlaybackState {
  readonly mode: 'preview' | 'loaded';
  readonly isPlaying: boolean;
  readonly speed: PlaybackSpeed;
  readonly currentTimeMs: number;
  readonly durationMs: number;
}

export const createInitialPlaybackState = (): PlaybackState => ({
  mode: 'preview',
  isPlaying: true,
  speed: 1.0,
  currentTimeMs: 0,
  durationMs: 0,
});

export const computeTimelineDurationMs = (primary: LoadedRun | null, ghost: LoadedRun | null): number =>
  Math.max(primary?.durationMs ?? 0, ghost?.durationMs ?? 0);

export function advancePlaybackState(state: PlaybackState, deltaSec: number): PlaybackState {
  if (state.mode !== 'loaded' || !state.isPlaying || state.durationMs <= 0 || !Number.isFinite(deltaSec) || deltaSec <= 0) {
    return state;
  }
  const next = state.currentTimeMs + deltaSec * 1000 * state.speed;
  return { ...state, currentTimeMs: next >= state.durationMs ? next % state.durationMs : next };
}

export const seekPlaybackState = (state: PlaybackState, timeMs: number): PlaybackState => ({
  ...state,
  currentTimeMs: Math.min(state.durationMs, Math.max(0, Number.isFinite(timeMs) ? timeMs : 0)),
});

export const setPlaybackSpeed = (state: PlaybackState, speed: PlaybackSpeed): PlaybackState => ({
  ...state,
  speed,
});

export const togglePlayback = (state: PlaybackState): PlaybackState => ({
  ...state,
  isPlaying: !state.isPlaying,
});

const lerpOpt = (a: number | undefined, b: number | undefined, t: number): number | undefined =>
  a !== undefined && b !== undefined ? a + (b - a) * t : (a ?? b);

const lerpSpeed = (a: number | null | undefined, b: number | null | undefined, t: number): number | null | undefined => {
  if (a === undefined && b === undefined) return undefined;
  if (a !== null && a !== undefined && b !== null && b !== undefined) return a + (b - a) * t;
  return a ?? b ?? null;
};

function frameToPose(f: NormalizedFrame, ended: boolean): SampledPose {
  return {
    viewerQuat: f.viewerQuat,
    totalG: f.totalG,
    rollDeg: f.rollDeg,
    ended,
    ...(f.relativeYawRad !== undefined ? { relativeYawRad: f.relativeYawRad } : {}),
    ...(f.yawRateDps !== undefined ? { yawRateDps: f.yawRateDps } : {}),
    ...(f.speedKmh !== undefined ? { speedKmh: f.speedKmh } : {}),
    ...(f.distanceM !== undefined ? { distanceM: f.distanceM } : {}),
    ...(f.isIdle !== undefined ? { isIdle: f.isIdle } : {}),
  };
}

export function sampleRunAtTime(run: LoadedRun, timeMs: number): SampledPose {
  const frames = run.frames;
  const safeTime = Number.isFinite(timeMs) ? timeMs : 0;

  if (frames.length === 1 || safeTime <= frames[0].elapsedMs) {
    return frameToPose(frames[0], safeTime > run.durationMs);
  }
  if (safeTime >= run.durationMs) {
    return frameToPose(frames[frames.length - 1], true);
  }

  let lo = 0;
  let hi = frames.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (frames[mid].elapsedMs <= safeTime) lo = mid;
    else hi = mid;
  }

  const f0 = frames[lo];
  const f1 = frames[hi];
  const span = f1.elapsedMs - f0.elapsedMs;
  const alpha = span > 0 ? (safeTime - f0.elapsedMs) / span : 0;
  const relYaw =
    f0.relativeYawRad !== undefined && f1.relativeYawRad !== undefined
      ? lerpAngleRad(f0.relativeYawRad, f1.relativeYawRad, alpha)
      : (f0.relativeYawRad ?? f1.relativeYawRad);
  const speedKmh = lerpSpeed(f0.speedKmh, f1.speedKmh, alpha);
  const yawRateDps = lerpOpt(f0.yawRateDps, f1.yawRateDps, alpha);
  const distanceM = lerpOpt(f0.distanceM, f1.distanceM, alpha);
  const isIdle = f0.isIdle !== undefined || f1.isIdle !== undefined ? (alpha < 0.5 ? f0.isIdle : f1.isIdle) : undefined;

  return {
    viewerQuat: slerpQuat(f0.viewerQuat, f1.viewerQuat, alpha),
    totalG: f0.totalG + (f1.totalG - f0.totalG) * alpha,
    rollDeg: f0.rollDeg + (f1.rollDeg - f0.rollDeg) * alpha,
    ended: false,
    ...(relYaw !== undefined ? { relativeYawRad: relYaw } : {}),
    ...(yawRateDps !== undefined ? { yawRateDps } : {}),
    ...(speedKmh !== undefined ? { speedKmh } : {}),
    ...(distanceM !== undefined ? { distanceM } : {}),
    ...(isIdle !== undefined ? { isIdle } : {}),
  };
}
