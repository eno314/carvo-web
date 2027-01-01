import type { GpsRawPoint, GpsTrack, GpsTrackPoint, ParseResult } from './types';

export const MAX_GPS_ROWS = 50_000;
export const MAX_GPS_ACCURACY_M = 15.0;
export const SHARED_ORIGIN_MAX_DIST_M = 5_000;
export const MIN_ENU_SPAN_M = 10.0;

const METERS_PER_DEG_LAT = 111_320;
const MAX_VALID_SPEED_MPS = 60.0;
const DEFAULT_FALLBACK_CRUISE_MPS = 4.0;

export interface EnuPoint {
  readonly x: number;
  readonly y: number;
  readonly speedKmh: number | null;
  readonly elapsedMs: number;
}

export interface EnuViewport {
  readonly primaryPoints: readonly EnuPoint[];
  readonly ghostPoints: readonly EnuPoint[];
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly sharedOrigin: boolean;
  readonly note: string | null;
}

const stripBom = (text: string): string => (text.startsWith('\uFEFF') ? text.slice(1) : text).replace(/\r\n?/g, '\n');
const finiteOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const parseNum = (raw: string | undefined): number | null => {
  const t = raw?.trim() ?? '';
  const n = t === '' ? Number.NaN : Number(t);
  return Number.isFinite(n) ? n : null;
};
const toEnu = (lat: number, lon: number, oLat: number, oLon: number): readonly [number, number] => [
  (lon - oLon) * METERS_PER_DEG_LAT * Math.max(Math.cos((oLat * Math.PI) / 180), 1e-6),
  (lat - oLat) * METERS_PER_DEG_LAT,
];
const normBearing = (deg: number | null): number | null =>
  deg !== null && Number.isFinite(deg) ? ((deg % 360) + 360) % 360 : null;
const lerpBearing = (a: number | null, b: number | null, t: number): number | null =>
  a === null ? b : b === null ? a : (((a + (((b - a + 540) % 360) - 180) * t) % 360) + 360) % 360;
const padSpan = (min: number, max: number): readonly [number, number] =>
  max - min >= MIN_ENU_SPAN_M ? [min, max] : [(min + max - MIN_ENU_SPAN_M) / 2, (min + max + MIN_ENU_SPAN_M) / 2];

export function parseGpsCsv(text: string): ParseResult<readonly GpsRawPoint[]> {
  const lines = stripBom(text).split('\n').filter((line) => line.trim() !== '');
  if (lines.length === 0) return { ok: false, error: 'gps.csv にヘッダーがありません。' };

  const h = lines[0].split(',').map((col) => col.trim());
  const [iElapsed, iLat, iLon, iSpeed, iBearing, iAcc] = [
    'elapsed_ms', 'lat', 'lon', 'speed_mps', 'bearing_deg', 'accuracy_m',
  ].map((name) => h.indexOf(name));
  if (iElapsed < 0 || iLat < 0 || iLon < 0) {
    return { ok: false, error: 'gps.csv に必須カラム（elapsed_ms, lat, lon）が不足しています。' };
  }
  const totalDataRows = lines.length - 1;
  if (totalDataRows > MAX_GPS_ROWS) {
    return { ok: false, error: `gps.csv の行数が上限（${MAX_GPS_ROWS.toLocaleString()} 行）を超えています。` };
  }
  if (totalDataRows === 0) return { ok: true, value: [], warnings: [] };

  const points: GpsRawPoint[] = [];
  let dropped = 0;
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i].split(',');
    const rawElapsedMs = parseNum(c[iElapsed]);
    const lat = parseNum(c[iLat]);
    const lon = parseNum(c[iLon]);
    if (rawElapsedMs === null || lat === null || lon === null) { dropped++; continue; }
    points.push({
      rawElapsedMs, lat, lon,
      speedMps: iSpeed >= 0 ? parseNum(c[iSpeed]) : null,
      bearingDeg: iBearing >= 0 ? parseNum(c[iBearing]) : null,
      accuracyM: iAcc >= 0 ? parseNum(c[iAcc]) : null,
    });
  }
  return { ok: true, value: points, warnings: dropped > 0 ? [`gps.csv 内の不完全な ${dropped} 行をスキップしました。`] : [] };
}

export function normalizeDownsampledGps(raw: unknown): readonly GpsRawPoint[] {
  if (!Array.isArray(raw)) return [];
  const out: GpsRawPoint[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    const rawElapsedMs = finiteOrNull(r.elapsed_ms);
    const lat = finiteOrNull(r.lat);
    const lon = finiteOrNull(r.lon);
    if (rawElapsedMs === null || lat === null || lon === null) continue;
    out.push({
      rawElapsedMs, lat, lon,
      speedMps: finiteOrNull(r.speed_mps),
      bearingDeg: finiteOrNull(r.bearing_deg),
      accuracyM: finiteOrNull(r.accuracy_m),
    });
  }
  return out;
}

export function buildGpsTrack(rawPoints: readonly GpsRawPoint[], imuBaseElapsedMs: number): GpsTrack | null {
  const safeBase = Number.isFinite(imuBaseElapsedMs) ? imuBaseElapsedMs : 0;
  const filtered: GpsRawPoint[] = [];
  let prevElapsed = -Infinity;
  for (const p of rawPoints) {
    if (!Number.isFinite(p.rawElapsedMs) || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
    if (p.lat < -90 || p.lat > 90 || p.lon < -180 || p.lon > 180) continue;
    if (p.accuracyM === null || !Number.isFinite(p.accuracyM) || p.accuracyM < 0 || p.accuracyM > MAX_GPS_ACCURACY_M) continue;
    if (p.rawElapsedMs < prevElapsed) continue;
    prevElapsed = p.rawElapsedMs;
    filtered.push(p);
  }
  if (filtered.length === 0) return null;

  const { lat: originLat, lon: originLon } = filtered[0];
  const points: GpsTrackPoint[] = [];
  let totalDistanceM = 0;
  for (const p of filtered) {
    const [eastM, northM] = toEnu(p.lat, p.lon, originLat, originLon);
    if (points.length > 0) {
      const prev = points[points.length - 1];
      totalDistanceM += Math.hypot(eastM - prev.eastM, northM - prev.northM);
    }
    const speedKmh =
      p.speedMps !== null && Number.isFinite(p.speedMps) && p.speedMps >= 0 && p.speedMps <= MAX_VALID_SPEED_MPS
        ? p.speedMps * 3.6 : null;
    points.push({
      elapsedMs: p.rawElapsedMs - safeBase, lat: p.lat, lon: p.lon,
      eastM, northM, speedKmh, bearingDeg: normBearing(p.bearingDeg),
    });
  }
  return { points, originLat, originLon, totalDistanceM };
}

export function sampleGpsAtTime(
  track: GpsTrack,
  timeMs: number,
): { readonly eastM: number; readonly northM: number; readonly speedKmh: number | null; readonly bearingDeg: number | null } | null {
  const pts = track.points;
  if (pts.length === 0) return null;
  const safeTime = Number.isFinite(timeMs) ? timeMs : 0;
  if (pts.length === 1 || safeTime <= pts[0].elapsedMs) {
    const { eastM, northM, speedKmh, bearingDeg } = pts[0];
    return { eastM, northM, speedKmh, bearingDeg };
  }
  const last = pts[pts.length - 1];
  if (safeTime >= last.elapsedMs) {
    const { eastM, northM, speedKmh, bearingDeg } = last;
    return { eastM, northM, speedKmh, bearingDeg };
  }
  let lo = 0, hi = pts.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (pts[mid].elapsedMs <= safeTime) lo = mid; else hi = mid;
  }
  const p0 = pts[lo], p1 = pts[hi];
  const span = p1.elapsedMs - p0.elapsedMs;
  const a = span > 0 ? (safeTime - p0.elapsedMs) / span : 0;
  const speedKmh = p0.speedKmh !== null && p1.speedKmh !== null ? p0.speedKmh + (p1.speedKmh - p0.speedKmh) * a : (p0.speedKmh ?? p1.speedKmh);
  return {
    eastM: p0.eastM + (p1.eastM - p0.eastM) * a,
    northM: p0.northM + (p1.northM - p0.northM) * a,
    speedKmh,
    bearingDeg: lerpBearing(p0.bearingDeg, p1.bearingDeg, a),
  };
}

const projectTrack = (track: GpsTrack, oLat: number, oLon: number): readonly EnuPoint[] =>
  track.points.map((p) => { const [x, y] = toEnu(p.lat, p.lon, oLat, oLon); return { x, y, speedKmh: p.speedKmh, elapsedMs: p.elapsedMs }; });

const centroid = (track: GpsTrack): readonly [number, number] => {
  let lat = 0, lon = 0;
  for (const p of track.points) { lat += p.lat; lon += p.lon; }
  return [lat / track.points.length, lon / track.points.length];
};

export function computeEnuViewport(primary: GpsTrack | null, ghost: GpsTrack | null): EnuViewport | null {
  const hasP = primary !== null && primary.points.length > 0;
  const hasG = ghost !== null && ghost.points.length > 0;
  if (!hasP && !hasG) return null;

  const anchor = hasP ? primary : ghost!;
  const primaryPoints = hasP ? projectTrack(primary, anchor.originLat, anchor.originLon) : [];
  let ghostPoints: readonly EnuPoint[] = [];
  let sharedOrigin = true;
  let note: string | null = null;

  if (hasG) {
    if (!hasP) {
      ghostPoints = projectTrack(ghost, anchor.originLat, anchor.originLon);
    } else {
      const [pLat, pLon] = centroid(primary);
      const [gLat, gLon] = centroid(ghost);
      const [dx, dy] = toEnu(gLat, gLon, pLat, pLon);
      if (Math.hypot(dx, dy) <= SHARED_ORIGIN_MAX_DIST_M) {
        ghostPoints = projectTrack(ghost, anchor.originLat, anchor.originLon);
      } else {
        sharedOrigin = false;
        note = '2 本の滑走地点が 5 km 以上離れているため、Primary の軌跡のみ表示しています。';
      }
    }
  }

  let rawMinX = Infinity, rawMaxX = -Infinity, rawMinY = Infinity, rawMaxY = -Infinity;
  for (const list of [primaryPoints, ghostPoints]) {
    for (const pt of list) {
      if (pt.x < rawMinX) rawMinX = pt.x;
      if (pt.x > rawMaxX) rawMaxX = pt.x;
      if (pt.y < rawMinY) rawMinY = pt.y;
      if (pt.y > rawMaxY) rawMaxY = pt.y;
    }
  }
  const [minX, maxX] = padSpan(rawMinX, rawMaxX);
  const [minY, maxY] = padSpan(rawMinY, rawMaxY);
  return { primaryPoints, ghostPoints, minX, maxX, minY, maxY, sharedOrigin, note };
}

export function findNearestTrackTimeMs(
  points: readonly { readonly x: number; readonly y: number; readonly elapsedMs: number }[],
  targetX: number,
  targetY: number,
): number | null {
  if (points.length === 0 || !Number.isFinite(targetX) || !Number.isFinite(targetY)) return null;
  let bestIdx = 0, bestDistSq = Infinity;
  for (let i = 0; i < points.length; i++) {
    const d2 = (points[i].x - targetX) ** 2 + (points[i].y - targetY) ** 2;
    if (d2 < bestDistSq) { bestDistSq = d2; bestIdx = i; }
  }
  return points[bestIdx].elapsedMs;
}

export function computeCumulativeDistanceM(
  elapsedMs: readonly number[],
  speedKmh: readonly (number | null)[],
  isIdle: readonly boolean[],
  fallbackSpeedMps = DEFAULT_FALLBACK_CRUISE_MPS,
): readonly number[] {
  const n = elapsedMs.length;
  if (n === 0) return [];
  const safeFallback = Number.isFinite(fallbackSpeedMps) && fallbackSpeedMps >= 0 ? fallbackSpeedMps : 0;
  const out = new Array<number>(n);
  out[0] = 0;
  for (let i = 1; i < n; i++) {
    const dtSec = Math.max(0, (elapsedMs[i] - elapsedMs[i - 1]) / 1000);
    const spd = speedKmh[i];
    const vMps = isIdle[i] ? 0 : spd !== null && spd !== undefined && Number.isFinite(spd) && spd >= 0 ? spd / 3.6 : safeFallback;
    out[i] = out[i - 1] + vMps * dtSec;
  }
  return out;
}
