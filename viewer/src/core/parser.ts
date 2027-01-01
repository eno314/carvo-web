import { normalizeDownsampledGps } from './gps';
import {
  normalizeMountPosition,
  type GpsRawPoint,
  type ImuRawSample,
  type ParseResult,
  type Quat,
  type RunSlot,
  type SessionCalibration,
  type SessionMetadata,
  type Vec3,
} from './types';

export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_IMU_ROWS = 200_000;

const ZERO_NORM_EPSILON = 1e-9;
const DIRECT_SHARE_PREFIX_RE = /^(carvo_[a-z0-9]+_\d{8}_\d{6}(?:_\d+)?)_/i;

export interface ParsedImuCsv {
  readonly samples: readonly ImuRawSample[];
  readonly totalDataRows: number;
  readonly droppedRows: number;
  readonly estimatedSampleRateHz: number | null;
  readonly baseElapsedMs: number;
}

export interface ParsedAiBundle {
  readonly metadata: SessionMetadata;
  readonly samples: readonly ImuRawSample[];
  readonly baseElapsedMs: number;
  readonly downsampledGps: readonly GpsRawPoint[];
}

export interface FileEntryLike {
  readonly name: string;
  readonly size: number;
}

export interface PairedSlotInput<T extends FileEntryLike> {
  readonly slot: RunSlot;
  readonly primaryFile: T;
  readonly summaryFile: T | null;
  readonly gpsFile?: T | null;
}

type JsonRecord = Record<string, unknown>;

interface RawRowInput {
  readonly rawElapsedMs: number | null;
  readonly linearAccel: Vec3 | null;
  readonly gravity: Vec3 | null;
  readonly gyroRadPerSec: Vec3 | null;
  readonly quaternion: Quat | null;
}

const fail = <T>(error: string): ParseResult<T> => ({ ok: false, error });
const stripBomAndNormalize = (text: string): string =>
  (text.startsWith('\uFEFF') ? text.slice(1) : text).replace(/\r\n?/g, '\n');
const isPlainObject = (v: unknown): v is JsonRecord =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const finiteOrNull = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

function parseCellNumber(raw: string | undefined): number | null {
  const trimmed = raw?.trim() ?? '';
  if (trimmed === '') return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

function readTuple<N extends 3 | 4>(
  getter: (i: number) => number | null,
  len: N,
  requireNonZeroNorm = false,
): (N extends 3 ? Vec3 : Quat) | null {
  const out: number[] = [];
  for (let i = 0; i < len; i++) {
    const n = getter(i);
    if (n === null) return null;
    out.push(n);
  }
  if (requireNonZeroNorm && Math.hypot(...out) < ZERO_NORM_EPSILON) return null;
  return out as unknown as N extends 3 ? Vec3 : Quat;
}

const readCsvTuple = <N extends 3 | 4>(
  cells: readonly string[],
  indices: readonly number[],
  len: N,
  requireNonZeroNorm = false,
): (N extends 3 ? Vec3 : Quat) | null =>
  indices.some((i) => i < 0)
    ? null
    : readTuple((i) => parseCellNumber(cells[indices[i]]), len, requireNonZeroNorm);

const readJsonTuple = <N extends 3 | 4>(
  row: JsonRecord,
  keys: readonly string[],
  len: N,
  requireNonZeroNorm = false,
): (N extends 3 ? Vec3 : Quat) | null =>
  readTuple((i) => finiteOrNull(row[keys[i]]), len, requireNonZeroNorm);

const parseVectorArray = <N extends 3 | 4>(
  value: unknown,
  len: N,
): (N extends 3 ? Vec3 : Quat) | null =>
  Array.isArray(value) && value.length === len
    ? readTuple((i) => finiteOrNull(value[i]), len, true)
    : null;

function parseJsonObject(text: string, label: string): ParseResult<JsonRecord> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBomAndNormalize(text));
  } catch {
    return fail(`${label} の JSON 構文が不正です。`);
  }
  return isPlainObject(parsed)
    ? { ok: true, value: parsed, warnings: [] }
    : fail(`${label} のルートは JSON オブジェクトである必要があります。`);
}

function estimateSampleRateHz(samples: readonly ImuRawSample[]): number | null {
  if (samples.length < 2) return null;
  const dts: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    const dt = samples[i].elapsedMs - samples[i - 1].elapsedMs;
    if (dt > 0) dts.push(dt);
  }
  if (dts.length === 0) return null;
  dts.sort((a, b) => a - b);
  return 1000 / dts[Math.floor(dts.length / 2)];
}

function collectMonotonicSamples(rows: readonly RawRowInput[]) {
  const samples: ImuRawSample[] = [];
  let incompleteDropped = 0;
  let nonMonotonicDropped = 0;
  let baseElapsedMs: number | null = null;
  let prevRawElapsedMs = -Infinity;

  for (const row of rows) {
    if (row.rawElapsedMs === null || (row.quaternion === null && row.gravity === null)) {
      incompleteDropped++;
      continue;
    }
    if (row.rawElapsedMs < prevRawElapsedMs) {
      nonMonotonicDropped++;
      continue;
    }
    prevRawElapsedMs = row.rawElapsedMs;
    baseElapsedMs ??= row.rawElapsedMs;
    samples.push({
      elapsedMs: row.rawElapsedMs - baseElapsedMs,
      linearAccel: row.linearAccel,
      gravity: row.gravity,
      gyroRadPerSec: row.gyroRadPerSec,
      quaternion: row.quaternion,
    });
  }
  return { samples, incompleteDropped, nonMonotonicDropped, baseElapsedMs: baseElapsedMs ?? 0 };
}

export function parseImuCsv(text: string): ParseResult<ParsedImuCsv> {
  const lines = stripBomAndNormalize(text)
    .split('\n')
    .filter((line) => line.trim() !== '');
  if (lines.length < 2) return fail('imu.csv にヘッダーまたはデータ行がありません。');

  const headers = lines[0].split(',').map((h) => h.trim());
  const idx = (...names: string[]): number[] => names.map((n) => headers.indexOf(n));
  const iElapsed = headers.indexOf('elapsed_ms');
  const iAcc = idx('ax', 'ay', 'az');
  const iGrav = idx('gx', 'gy', 'gz');
  const iGyro = idx('wx', 'wy', 'wz');
  const iQuat = idx('qw', 'qx', 'qy', 'qz');

  if (iElapsed < 0 || (iQuat.some((i) => i < 0) && iGrav.some((i) => i < 0))) {
    return fail('imu.csv に必須カラム（elapsed_ms および qw..qz または gx..gz）が不足しています。');
  }

  const totalDataRows = lines.length - 1;
  if (totalDataRows > MAX_IMU_ROWS) {
    return fail(`imu.csv の行数が上限（${MAX_IMU_ROWS.toLocaleString()} 行）を超えています。`);
  }

  const rawRows: RawRowInput[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i].split(',');
    rawRows.push({
      rawElapsedMs: parseCellNumber(cells[iElapsed]),
      linearAccel: readCsvTuple(cells, iAcc, 3),
      gravity: readCsvTuple(cells, iGrav, 3, true),
      gyroRadPerSec: readCsvTuple(cells, iGyro, 3),
      quaternion: readCsvTuple(cells, iQuat, 4, true),
    });
  }

  const { samples, incompleteDropped, nonMonotonicDropped, baseElapsedMs } = collectMonotonicSamples(rawRows);
  if (samples.length === 0) return fail('imu.csv に有効な姿勢サンプルが含まれていません。');

  const warnings: string[] = [];
  if (incompleteDropped > 0) warnings.push(`欠損または未初期化の ${incompleteDropped} 行をスキップしました。`);
  if (nonMonotonicDropped > 0) warnings.push(`時刻が逆行した ${nonMonotonicDropped} 行を除外しました。`);

  return {
    ok: true,
    value: {
      samples,
      totalDataRows,
      droppedRows: incompleteDropped + nonMonotonicDropped,
      estimatedSampleRateHz: estimateSampleRateHz(samples),
      baseElapsedMs,
    },
    warnings,
  };
}

function parseSummaryObject(obj: JsonRecord): {
  readonly metadata: SessionMetadata;
  readonly warnings: readonly string[];
} {
  const warnings: string[] = [];
  let calibration: SessionCalibration | null = null;

  if (isPlainObject(obj.calibration)) {
    const cal = obj.calibration;
    const gravityRef = cal.gravity_ref == null ? null : parseVectorArray(cal.gravity_ref, 3);
    if (cal.gravity_ref != null && gravityRef === null) {
      warnings.push('summary.json の calibration.gravity_ref が不正なため無視しました。');
    }
    const quaternionRef = cal.quaternion_ref == null ? null : parseVectorArray(cal.quaternion_ref, 4);
    if (cal.quaternion_ref != null && quaternionRef === null) {
      warnings.push('summary.json の calibration.quaternion_ref が不正なため無視しました。');
    }
    calibration = { skipped: cal.skipped === true, gravityRef, quaternionRef };
  }

  const rawRate = finiteOrNull(obj.sample_rate_hz);
  const rawDuration = finiteOrNull(obj.duration_sec);
  const rawCount = finiteOrNull(obj.imu_sample_count);

  return {
    metadata: {
      sessionId: typeof obj.session_id === 'string' ? obj.session_id : null,
      activityType: typeof obj.activity_type === 'string' ? obj.activity_type : null,
      mountPosition: normalizeMountPosition(obj.mount_position),
      sampleRateHz: rawRate !== null && rawRate > 0 ? rawRate : null,
      durationSec: rawDuration !== null && rawDuration >= 0 ? rawDuration : null,
      imuSampleCount:
        rawCount !== null && rawCount >= 0 && Number.isInteger(rawCount) ? rawCount : null,
      calibration,
    },
    warnings,
  };
}

export function parseSummaryJson(text: string): ParseResult<SessionMetadata> {
  const objRes = parseJsonObject(text, 'summary.json');
  if (!objRes.ok) return objRes;
  const { metadata, warnings } = parseSummaryObject(objRes.value);
  return { ok: true, value: metadata, warnings };
}

export function parseAiBundleJson(text: string): ParseResult<ParsedAiBundle> {
  const objRes = parseJsonObject(text, 'ai_bundle.json');
  if (!objRes.ok) return objRes;
  const parsed = objRes.value;
  if (parsed.schema_version !== 1) {
    return fail(`未対応の ai_bundle.json スキーマバージョンです（schema_version: ${String(parsed.schema_version)}）。`);
  }
  if (!isPlainObject(parsed.summary) || !Array.isArray(parsed.downsampled_imu)) {
    return fail('ai_bundle.json に summary または downsampled_imu が含まれていません。');
  }
  if (parsed.downsampled_imu.length > MAX_IMU_ROWS) {
    return fail(`ai_bundle.json の IMU 行数が上限（${MAX_IMU_ROWS.toLocaleString()} 行）を超えています。`);
  }

  const { metadata, warnings: summaryWarnings } = parseSummaryObject(parsed.summary);
  const rawRows: RawRowInput[] = parsed.downsampled_imu.map((entry) =>
    isPlainObject(entry)
      ? {
          rawElapsedMs: finiteOrNull(entry.elapsed_ms),
          linearAccel: readJsonTuple(entry, ['ax', 'ay', 'az'], 3),
          gravity: readJsonTuple(entry, ['gx', 'gy', 'gz'], 3, true),
          gyroRadPerSec: readJsonTuple(entry, ['wx', 'wy', 'wz'], 3),
          quaternion: readJsonTuple(entry, ['qw', 'qx', 'qy', 'qz'], 4, true),
        }
      : { rawElapsedMs: null, linearAccel: null, gravity: null, gyroRadPerSec: null, quaternion: null },
  );

  const { samples, incompleteDropped, nonMonotonicDropped, baseElapsedMs } = collectMonotonicSamples(rawRows);
  if (samples.length === 0) return fail('ai_bundle.json に有効な IMU サンプルが含まれていません。');
  const downsampledGps = normalizeDownsampledGps(parsed.downsampled_gps);
  const dropped = incompleteDropped + nonMonotonicDropped;
  const warnings =
    dropped > 0
      ? [...summaryWarnings, `ai_bundle.json 内の不正または逆行した ${dropped} 行をスキップしました。`]
      : [...summaryWarnings];
  return { ok: true, value: { metadata, samples, baseElapsedMs, downsampledGps }, warnings };
}

const GPS_CSV_RE = /(?:^|_)gps\.csv$/i;
const NON_IMU_CSV_RE = /(?:^|_)(gps|baro|hr|markers|daily_sessions)\.csv$|^carvo_daily_.*\.csv$/i;

function classifyFileName(name: string, allowGps: boolean): 'imu' | 'summary' | 'ai_bundle' | 'gps' | null {
  const lower = name.toLowerCase();
  if (lower.endsWith('.csv')) {
    if (allowGps && GPS_CSV_RE.test(lower)) return 'gps';
    return NON_IMU_CSV_RE.test(lower) ? null : 'imu';
  }
  if (lower.endsWith('.json')) {
    if (lower.includes('history_summary')) return null;
    if (lower.includes('ai_bundle')) return 'ai_bundle';
    if (lower.includes('summary')) return 'summary';
  }
  return null;
}

const extractPrefix = (name: string): string | null =>
  DIRECT_SHARE_PREFIX_RE.exec(name)?.[1].toLowerCase() ?? null;

function pairSidecarFiles<T extends FileEntryLike>(
  runs: readonly { primaryFile: T; summaryFile: T | null; gpsFile: T | null }[],
  sidecars: readonly T[],
  field: 'summaryFile' | 'gpsFile',
  label: string,
  warnings: string[],
): void {
  const remaining = [...sidecars];
  for (const run of runs) {
    const prefix = extractPrefix(run.primaryFile.name);
    const idx = prefix === null ? -1 : remaining.findIndex((s) => extractPrefix(s.name) === prefix);
    if (idx >= 0) run[field] = remaining.splice(idx, 1)[0];
  }
  if (remaining.length === 0) return;

  const unpaired = runs.filter((run) => run[field] === null);
  if (unpaired.length === 1 && remaining.length === 1) {
    const imuPrefix = extractPrefix(unpaired[0].primaryFile.name);
    const sidePrefix = extractPrefix(remaining[0].name);
    if (imuPrefix === null || sidePrefix === null || imuPrefix === sidePrefix) {
      unpaired[0][field] = remaining.pop() ?? null;
    } else {
      warnings.push(`imu.csv と ${label} のセッションプレフィックスが一致しないため自動ペアリングをスキップしました。`);
    }
  } else if (unpaired.length > 1) {
    warnings.push(
      `複数の imu.csv と ${label} の対応を一意に判定できないため、${label} の自動紐付けをスキップしました。各スロットへ個別に投入してください。`,
    );
  } else {
    warnings.push(`対応する imu.csv が見つからない ${label} を無視しました。`);
  }
}

export function pairSessionFiles<T extends FileEntryLike>(
  files: readonly T[],
  existingPrimary: boolean,
  options?: { readonly allowGps?: boolean },
): ParseResult<readonly PairedSlotInput<T>[]> {
  if (files.length === 0) return fail('ファイルが選択されていません。');
  const allowGps = options?.allowGps ?? true;

  const imuFiles: T[] = [];
  const bundleFiles: T[] = [];
  const summaryFiles: T[] = [];
  const gpsFiles: T[] = [];

  for (const file of files) {
    if (file.size > MAX_FILE_BYTES) {
      return fail(`ファイルサイズが上限（50 MB）を超えています: ${file.name}`);
    }
    const kind = classifyFileName(file.name, allowGps);
    if (kind === null) {
      const supported = allowGps
        ? 'imu.csv / summary.json / gps.csv / ai_bundle.json'
        : 'imu.csv / summary.json / ai_bundle.json';
      return fail(`未対応のファイル形式です（${supported} に対応）: ${file.name}`);
    }
    if (kind === 'imu') imuFiles.push(file);
    else if (kind === 'ai_bundle') bundleFiles.push(file);
    else if (kind === 'gps') gpsFiles.push(file);
    else summaryFiles.push(file);
  }

  const runCount = imuFiles.length + bundleFiles.length;
  if (runCount === 0) {
    const onlyLabel = gpsFiles.length > 0 && summaryFiles.length === 0 ? 'gps.csv' : 'summary.json / gps.csv';
    return fail(`${onlyLabel} のみでは表示できません。imu.csv または ai_bundle.json を一緒に投入してください。`);
  }
  if (runCount > 2) return fail('読み込めるランは最大 2 本までです。');

  const warnings: string[] = [];
  const pairedRuns: { primaryFile: T; summaryFile: T | null; gpsFile: T | null }[] = imuFiles.map((imuFile) => ({
    primaryFile: imuFile,
    summaryFile: null,
    gpsFile: null,
  }));

  pairSidecarFiles(pairedRuns, summaryFiles, 'summaryFile', 'summary.json', warnings);
  if (allowGps) pairSidecarFiles(pairedRuns, gpsFiles, 'gpsFile', 'gps.csv', warnings);

  for (const bundleFile of bundleFiles) {
    pairedRuns.push({ primaryFile: bundleFile, summaryFile: null, gpsFile: null });
  }

  const slots: RunSlot[] = pairedRuns.length === 1 && existingPrimary ? ['ghost'] : ['primary', 'ghost'];
  return {
    ok: true,
    value: pairedRuns.map((run, i) =>
      allowGps
        ? { slot: slots[i], primaryFile: run.primaryFile, summaryFile: run.summaryFile, gpsFile: run.gpsFile }
        : { slot: slots[i], primaryFile: run.primaryFile, summaryFile: run.summaryFile },
    ),
    warnings,
  };
}

export function pairDroppedFiles<T extends FileEntryLike>(
  files: readonly T[],
  existingPrimary: boolean,
): ParseResult<readonly PairedSlotInput<T>[]> {
  return pairSessionFiles(files, existingPrimary, { allowGps: false });
}
