import {
  CAMERA_PRESETS,
  PLAYBACK_SPEEDS,
  type CalibrationSource,
  type CameraPreset,
  type LoadedRun,
  type PlaybackSpeed,
  type RidingNeutralOffset,
  type SampledPose,
} from './types';

export const SEEK_BAR_MAX = 1000;

export const CAL_LABELS: Readonly<Record<CalibrationSource, string>> = {
  summary_quaternion: '基準: summary',
  first_sample_quaternion: '基準: 先頭姿勢',
  gravity_fallback: '基準: 重力(方位なし)',
};

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

export function formatTime(ms: number): string {
  const safeMs = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  const tenths = Math.round(safeMs / 100);
  const minutes = Math.floor(tenths / 600);
  const seconds = ((tenths % 600) / 10).toFixed(1).padStart(4, '0');
  return `${minutes}:${seconds}`;
}

export function formatRunMeta(run: LoadedRun): string {
  return `${run.label} (${formatTime(run.durationMs)} / ${run.mountPosition} / ${CAL_LABELS[run.calibrationSource]})`;
}

export function formatPose(name: string, pose: SampledPose | null): string | null {
  if (pose === null) return null;
  const sign = pose.rollDeg >= 0 ? '+' : '';
  return `${name}: ${pose.totalG.toFixed(2)}G / ${sign}${pose.rollDeg.toFixed(1)}°`;
}

export function formatPoseReadout(
  primaryPose: SampledPose | null,
  ghostPose: SampledPose | null,
): string {
  return [formatPose('Primary', primaryPose), formatPose('Ghost', ghostPose)]
    .filter((entry): entry is string => entry !== null)
    .join('  |  ');
}

export function formatSpeedKmh(speedKmh: number | null | undefined): string {
  if (speedKmh === null || speedKmh === undefined || !Number.isFinite(speedKmh)) return '-- km/h';
  return `${speedKmh.toFixed(1)} km/h`;
}

export function formatNeutralOffsetBadge(offset: RidingNeutralOffset | null | undefined): string {
  if (!offset) return '';
  const rSign = offset.rollOffsetDeg >= 0 ? '+' : '';
  const pSign = offset.pitchOffsetDeg >= 0 ? '+' : '';
  return `補正中: Roll ${rSign}${offset.rollOffsetDeg.toFixed(0)}° / Pitch ${pSign}${offset.pitchOffsetDeg.toFixed(0)}°`;
}

export function parseCameraPreset(raw: string | undefined): CameraPreset | null {
  if (raw === undefined) return null;
  return CAMERA_PRESETS.find((preset) => preset === raw) ?? null;
}

export function parsePlaybackSpeed(raw: string | undefined): PlaybackSpeed | null {
  if (raw === undefined || raw.trim() === '') return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return null;
  return PLAYBACK_SPEEDS.find((speed) => speed === parsed) ?? null;
}

export function computeSeekBarValue(currentTimeMs: number, durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return '0';
  const safeCurrent = Number.isFinite(currentTimeMs) ? currentTimeMs : 0;
  const ratio = clamp(safeCurrent / durationMs, 0, 1);
  return String(Math.round(ratio * SEEK_BAR_MAX));
}

export function seekTimeFromBarValue(rawValue: string | undefined, durationMs: number): number {
  if (rawValue === undefined || rawValue.trim() === '') return 0;
  if (!Number.isFinite(durationMs) || durationMs <= 0) return 0;
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed)) return 0;
  const ratio = clamp(parsed / SEEK_BAR_MAX, 0, 1);
  return ratio * durationMs;
}
