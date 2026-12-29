import { slerpQuat } from './orientation';
import type { LoadedRun, PlaybackSpeed, SampledPose } from './types';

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

export function sampleRunAtTime(run: LoadedRun, timeMs: number): SampledPose {
  const frames = run.frames;
  const safeTime = Number.isFinite(timeMs) ? timeMs : 0;

  if (frames.length === 1 || safeTime <= frames[0].elapsedMs) {
    const first = frames[0];
    return { viewerQuat: first.viewerQuat, totalG: first.totalG, rollDeg: first.rollDeg, ended: safeTime > run.durationMs };
  }
  if (safeTime >= run.durationMs) {
    const last = frames[frames.length - 1];
    return { viewerQuat: last.viewerQuat, totalG: last.totalG, rollDeg: last.rollDeg, ended: true };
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

  return {
    viewerQuat: slerpQuat(f0.viewerQuat, f1.viewerQuat, alpha),
    totalG: f0.totalG + (f1.totalG - f0.totalG) * alpha,
    rollDeg: f0.rollDeg + (f1.rollDeg - f0.rollDeg) * alpha,
    ended: false,
  };
}
