import { describe, expect, it } from 'vitest';
import {
  CAMERA_PRESETS,
  PLAYBACK_SPEEDS,
  normalizeMountPosition,
  rollAxisForMount,
} from './types';

describe('viewer core types contract', () => {
  it('maps Carvo mount positions to SSOT roll axes', () => {
    expect(rollAxisForMount('Waist')).toBe('X');
    expect(rollAxisForMount('Board')).toBe('Y');
    expect(rollAxisForMount('Pocket')).toBe('Z');
    expect(rollAxisForMount('Other')).toBe('Z');
  });

  it('normalizes known mount position wire names and falls back to Other', () => {
    expect(normalizeMountPosition('Waist')).toBe('Waist');
    expect(normalizeMountPosition('Board')).toBe('Board');
    expect(normalizeMountPosition('Pocket')).toBe('Pocket');
    expect(normalizeMountPosition('Other')).toBe('Other');
    expect(normalizeMountPosition('Helmet')).toBe('Other');
    expect(normalizeMountPosition(null)).toBe('Other');
    expect(normalizeMountPosition(undefined)).toBe('Other');
  });

  it('defines Phase 1 playback speed and camera preset constants', () => {
    expect(PLAYBACK_SPEEDS).toEqual([0.25, 0.5, 1.0]);
    expect(CAMERA_PRESETS).toEqual(['rear', 'top', 'front']);
  });
});
