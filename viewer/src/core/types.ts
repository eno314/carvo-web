export type Vec3 = readonly [x: number, y: number, z: number];
export type Quat = readonly [w: number, x: number, y: number, z: number];

export type MountPosition = 'Waist' | 'Board' | 'Pocket' | 'Other';
export type RollAxis = 'X' | 'Y' | 'Z';
export type CalibrationSource =
  | 'summary_quaternion'
  | 'first_sample_quaternion'
  | 'gravity_fallback';
export type PlaybackSpeed = 0.25 | 0.5 | 1.0;
export type CameraPreset = 'rear' | 'top' | 'front';
export type RunSlot = 'primary' | 'ghost';

export const PLAYBACK_SPEEDS: readonly PlaybackSpeed[] = [0.25, 0.5, 1.0];
export const CAMERA_PRESETS: readonly CameraPreset[] = ['rear', 'top', 'front'];

export interface ImuRawSample {
  readonly elapsedMs: number;
  readonly linearAccel: Vec3 | null;
  readonly gravity: Vec3 | null;
  readonly gyroRadPerSec: Vec3 | null;
  readonly quaternion: Quat | null;
}

export interface SessionCalibration {
  readonly skipped: boolean;
  readonly gravityRef: Vec3 | null;
  readonly quaternionRef: Quat | null;
}

export interface SessionMetadata {
  readonly sessionId: string | null;
  readonly activityType: string | null;
  readonly mountPosition: MountPosition;
  readonly sampleRateHz: number | null;
  readonly durationSec: number | null;
  readonly imuSampleCount: number | null;
  readonly calibration: SessionCalibration | null;
}

export interface NormalizedFrame {
  readonly elapsedMs: number;
  readonly viewerQuat: Quat;
  readonly totalG: number;
  readonly rollDeg: number;
}

export interface LoadedRun {
  readonly label: string;
  readonly sourceKind: 'imu_csv' | 'ai_bundle';
  readonly mountPosition: MountPosition;
  readonly calibrationSource: CalibrationSource;
  readonly durationMs: number;
  readonly frames: readonly NormalizedFrame[];
  readonly warnings: readonly string[];
}

export interface SampledPose {
  readonly viewerQuat: Quat;
  readonly totalG: number;
  readonly rollDeg: number;
  readonly ended: boolean;
}

export type ParseResult<T> =
  | { readonly ok: true; readonly value: T; readonly warnings: readonly string[] }
  | { readonly ok: false; readonly error: string };

export function normalizeMountPosition(value: unknown): MountPosition {
  if (value === 'Waist' || value === 'Board' || value === 'Pocket' || value === 'Other') {
    return value;
  }
  return 'Other';
}

export function rollAxisForMount(mount: MountPosition): RollAxis {
  switch (mount) {
    case 'Waist':
      return 'X';
    case 'Board':
      return 'Y';
    case 'Pocket':
    case 'Other':
      return 'Z';
  }
}
