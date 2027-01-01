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
export type Stance = 'regular' | 'goofy';

export const PLAYBACK_SPEEDS: readonly PlaybackSpeed[] = [0.25, 0.5, 1.0];
export const CAMERA_PRESETS: readonly CameraPreset[] = ['rear', 'top', 'front'];

export interface SlotViewAdjust {
  readonly mountYawOffsetDeg: number;
  readonly stance: Stance;
  readonly applyRelativeYaw: boolean;
  readonly applyNeutralCorrection: boolean;
}

export interface GpsRawPoint {
  readonly rawElapsedMs: number;
  readonly lat: number;
  readonly lon: number;
  readonly speedMps: number | null;
  readonly bearingDeg: number | null;
  readonly accuracyM: number | null;
}

export interface GpsTrackPoint {
  readonly elapsedMs: number;
  readonly lat: number;
  readonly lon: number;
  readonly eastM: number;
  readonly northM: number;
  readonly speedKmh: number | null;
  readonly bearingDeg: number | null;
}

export interface GpsTrack {
  readonly points: readonly GpsTrackPoint[];
  readonly originLat: number;
  readonly originLon: number;
  readonly totalDistanceM: number;
}

export interface RidingNeutralOffset {
  readonly invTiltQuat: Quat;
  readonly rollOffsetDeg: number;
  readonly pitchOffsetDeg: number;
}

export interface WaveformBucket {
  readonly startMs: number;
  readonly endMs: number;
  readonly minYawRateDps: number;
  readonly maxYawRateDps: number;
  readonly maxTotalG: number;
  readonly avgSpeedKmh: number | null;
  readonly isIdle: boolean;
}

export interface WaveformSeries {
  readonly durationMs: number;
  readonly buckets: readonly WaveformBucket[];
  readonly maxAbsYawRateDps: number;
  readonly maxSpeedKmh: number;
  readonly maxTotalG: number;
}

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
  readonly worldYawRad?: number | null;
  readonly relativeYawRad?: number;
  readonly yawRateDps?: number;
  readonly speedKmh?: number | null;
  readonly distanceM?: number;
  readonly isIdle?: boolean;
}

export interface LoadedRun {
  readonly label: string;
  readonly sourceKind: 'imu_csv' | 'ai_bundle';
  readonly mountPosition: MountPosition;
  readonly calibrationSource: CalibrationSource;
  readonly durationMs: number;
  readonly frames: readonly NormalizedFrame[];
  readonly warnings: readonly string[];
  readonly detectedLandscapeMount?: boolean;
  readonly suggestedFlip180?: boolean;
  readonly hasWorldYaw?: boolean;
  readonly ridingStartMs?: number;
  readonly neutralOffset?: RidingNeutralOffset | null;
  readonly gpsTrack?: GpsTrack | null;
  readonly waveform?: WaveformSeries;
}

export interface SampledPose {
  readonly viewerQuat: Quat;
  readonly totalG: number;
  readonly rollDeg: number;
  readonly ended: boolean;
  readonly relativeYawRad?: number;
  readonly yawRateDps?: number;
  readonly speedKmh?: number | null;
  readonly distanceM?: number;
  readonly isIdle?: boolean;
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
