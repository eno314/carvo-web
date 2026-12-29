import { describe, expect, it } from 'vitest';
import {
  advancePlaybackState,
  computeTimelineDurationMs,
  createInitialPlaybackState,
  sampleRunAtTime,
  seekPlaybackState,
  setPlaybackSpeed,
  togglePlayback,
  type PlaybackState,
} from './playback';
import type { LoadedRun, Quat } from './types';

function zRotQuat(deg: number): Quat {
  const half = ((deg * Math.PI) / 180) / 2;
  return [Math.cos(half), 0, 0, Math.sin(half)];
}

function makeRun(durationMs: number, endDeg: number, endG: number): LoadedRun {
  return {
    label: `run-${durationMs}`,
    sourceKind: 'imu_csv',
    mountPosition: 'Waist',
    calibrationSource: 'summary_quaternion',
    durationMs,
    frames: [
      { elapsedMs: 0, viewerQuat: zRotQuat(0), totalG: 1.0, rollDeg: 0 },
      { elapsedMs: durationMs, viewerQuat: zRotQuat(endDeg), totalG: endG, rollDeg: endDeg },
    ],
    warnings: [],
  };
}

describe('playback timeline & sampling', () => {
  it('uses max duration across two runs and clamps shorter run with ended flag', () => {
    const shortRun = makeRun(10_000, 30, 1.8);
    const longRun = makeRun(25_000, 50, 2.2);

    expect(computeTimelineDurationMs(shortRun, longRun)).toBe(25_000);

    const shortAt15s = sampleRunAtTime(shortRun, 15_000);
    expect(shortAt15s.ended).toBe(true);
    expect(shortAt15s.totalG).toBeCloseTo(1.8, 5);
    expect(shortAt15s.rollDeg).toBeCloseTo(30, 5);

    const longAt15s = sampleRunAtTime(longRun, 15_000);
    expect(longAt15s.ended).toBe(false);
    expect(longAt15s.rollDeg).toBeCloseTo(30, 4);
  });

  it('interpolates frames at arbitrary timestamps with SLERP and linear G', () => {
    const run = makeRun(1000, 40, 2.0);
    const mid = sampleRunAtTime(run, 500);
    const expectedQuat = zRotQuat(20);

    expect(mid.ended).toBe(false);
    expect(mid.totalG).toBeCloseTo(1.5, 5);
    expect(mid.rollDeg).toBeCloseTo(20, 4);
    for (let i = 0; i < 4; i++) {
      expect(mid.viewerQuat[i]).toBeCloseTo(expectedQuat[i], 5);
    }
  });

  it('advances playback according to 0.25x/0.5x/1.0x speed, pauses cleanly, seeks, and loops at end', () => {
    const init = createInitialPlaybackState();
    expect(init.mode).toBe('preview');
    expect(advancePlaybackState(init, 1.0).currentTimeMs).toBe(0);

    let state: PlaybackState = { ...init, mode: 'loaded', isPlaying: true, durationMs: 4000 };
    state = setPlaybackSpeed(state, 0.25);
    state = advancePlaybackState(state, 2.0); // +500ms
    expect(state.currentTimeMs).toBeCloseTo(500, 5);

    state = setPlaybackSpeed(state, 0.5);
    state = advancePlaybackState(state, 2.0); // +1000ms -> 1500ms
    expect(state.currentTimeMs).toBeCloseTo(1500, 5);

    state = togglePlayback(state); // paused
    expect(state.isPlaying).toBe(false);
    expect(advancePlaybackState(state, 1.0).currentTimeMs).toBeCloseTo(1500, 5);

    state = togglePlayback(state); // resumed
    state = setPlaybackSpeed(state, 1.0);
    state = advancePlaybackState(state, 3.0); // 1500 + 3000 = 4500 -> wraps to 500ms
    expect(state.currentTimeMs).toBeCloseTo(500, 5);

    expect(seekPlaybackState(state, -50).currentTimeMs).toBe(0);
    expect(seekPlaybackState(state, 99_999).currentTimeMs).toBe(4000);
  });
});
