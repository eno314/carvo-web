import { describe, expect, it } from 'vitest';
import type { LoadedRun, SampledPose } from './types';
import {
  CAL_LABELS,
  computeSeekBarValue,
  formatPose,
  formatPoseReadout,
  formatRunMeta,
  formatTime,
  parseCameraPreset,
  parsePlaybackSpeed,
  seekTimeFromBarValue,
} from './viewFormat';

const makeRun = (overrides: Partial<LoadedRun> = {}): LoadedRun => ({
  label: 'session_01.csv',
  sourceKind: 'imu_csv',
  mountPosition: 'Waist',
  calibrationSource: 'summary_quaternion',
  durationMs: 12_340,
  frames: [],
  warnings: [],
  ...overrides,
});

const makePose = (overrides: Partial<SampledPose> = {}): SampledPose => ({
  viewerQuat: [1, 0, 0, 0],
  totalG: 1.25,
  rollDeg: 12.34,
  ended: false,
  ...overrides,
});

describe('formatTime', () => {
  it('formats zero, negative, and non-finite inputs as 0:00.0', () => {
    expect(formatTime(0)).toBe('0:00.0');
    expect(formatTime(-500)).toBe('0:00.0');
    expect(formatTime(Number.NaN)).toBe('0:00.0');
    expect(formatTime(Number.POSITIVE_INFINITY)).toBe('0:00.0');
  });

  it('formats seconds, minutes, and minute rollover rounding', () => {
    expect(formatTime(4_200)).toBe('0:04.2');
    expect(formatTime(65_000)).toBe('1:05.0');
    expect(formatTime(59_950)).toBe('1:00.0');
  });
});

describe('formatRunMeta', () => {
  it('includes label, formatted duration, mount position, and calibration label', () => {
    expect(formatRunMeta(makeRun({ calibrationSource: 'summary_quaternion' }))).toBe(
      `session_01.csv (0:12.3 / Waist / ${CAL_LABELS.summary_quaternion})`,
    );
    expect(
      formatRunMeta(
        makeRun({
          label: 'bundle.json',
          durationMs: 70_000,
          mountPosition: 'Board',
          calibrationSource: 'first_sample_quaternion',
        }),
      ),
    ).toBe(`bundle.json (1:10.0 / Board / ${CAL_LABELS.first_sample_quaternion})`);
    expect(
      formatRunMeta(
        makeRun({
          label: 'fallback.csv',
          durationMs: 0,
          mountPosition: 'Pocket',
          calibrationSource: 'gravity_fallback',
        }),
      ),
    ).toBe(`fallback.csv (0:00.0 / Pocket / ${CAL_LABELS.gravity_fallback})`);
  });
});

describe('formatPose and formatPoseReadout', () => {
  it('formats null, positive, zero, and negative roll angles', () => {
    expect(formatPose('Primary', null)).toBeNull();
    expect(formatPose('Primary', makePose({ totalG: 1.5, rollDeg: 0 }))).toBe('Primary: 1.50G / +0.0°');
    expect(formatPose('Ghost', makePose({ totalG: 2.04, rollDeg: -18.26 }))).toBe('Ghost: 2.04G / -18.3°');
  });

  it('joins available pose readouts with double-spaced pipe', () => {
    expect(formatPoseReadout(null, null)).toBe('');
    expect(formatPoseReadout(makePose(), null)).toBe('Primary: 1.25G / +12.3°');
    expect(formatPoseReadout(null, makePose({ totalG: 0.9, rollDeg: -5 }))).toBe('Ghost: 0.90G / -5.0°');
    expect(formatPoseReadout(makePose(), makePose({ totalG: 0.9, rollDeg: -5 }))).toBe(
      'Primary: 1.25G / +12.3°  |  Ghost: 0.90G / -5.0°',
    );
  });
});

describe('parseCameraPreset and parsePlaybackSpeed', () => {
  it('accepts valid camera presets and rejects invalid inputs', () => {
    expect(parseCameraPreset('rear')).toBe('rear');
    expect(parseCameraPreset('top')).toBe('top');
    expect(parseCameraPreset('front')).toBe('front');
    expect(parseCameraPreset(undefined)).toBeNull();
    expect(parseCameraPreset('')).toBeNull();
    expect(parseCameraPreset('side')).toBeNull();
  });

  it('accepts valid playback speeds and rejects invalid inputs', () => {
    expect(parsePlaybackSpeed('0.25')).toBe(0.25);
    expect(parsePlaybackSpeed('0.5')).toBe(0.5);
    expect(parsePlaybackSpeed('1')).toBe(1.0);
    expect(parsePlaybackSpeed('1.0')).toBe(1.0);
    expect(parsePlaybackSpeed(undefined)).toBeNull();
    expect(parsePlaybackSpeed('   ')).toBeNull();
    expect(parsePlaybackSpeed('2')).toBeNull();
    expect(parsePlaybackSpeed('NaN')).toBeNull();
  });
});

describe('computeSeekBarValue and seekTimeFromBarValue', () => {
  it('maps playback progress to clamped 0..1000 slider values', () => {
    expect(computeSeekBarValue(500, 0)).toBe('0');
    expect(computeSeekBarValue(0, 10_000)).toBe('0');
    expect(computeSeekBarValue(2_500, 10_000)).toBe('250');
    expect(computeSeekBarValue(-100, 10_000)).toBe('0');
    expect(computeSeekBarValue(15_000, 10_000)).toBe('1000');
    expect(computeSeekBarValue(Number.NaN, 10_000)).toBe('0');
  });

  it('maps slider string values back to clamped timeline milliseconds', () => {
    expect(seekTimeFromBarValue(undefined, 10_000)).toBe(0);
    expect(seekTimeFromBarValue('  ', 10_000)).toBe(0);
    expect(seekTimeFromBarValue('500', 0)).toBe(0);
    expect(seekTimeFromBarValue('500', 10_000)).toBe(5_000);
    expect(seekTimeFromBarValue('-20', 10_000)).toBe(0);
    expect(seekTimeFromBarValue('1500', 10_000)).toBe(10_000);
    expect(seekTimeFromBarValue('abc', 10_000)).toBe(0);
  });
});
