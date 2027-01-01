import { describe, expect, it } from 'vitest';
import {
  MAX_GPS_ACCURACY_M,
  MAX_GPS_ROWS,
  MIN_ENU_SPAN_M,
  SHARED_ORIGIN_MAX_DIST_M,
  buildGpsTrack,
  computeCumulativeDistanceM,
  computeEnuViewport,
  findNearestTrackTimeMs,
  parseGpsCsv,
  sampleGpsAtTime,
} from './gps';
import {
  pairDroppedFiles,
  pairSessionFiles,
  parseAiBundleJson,
  parseImuCsv,
} from './parser';
import type { GpsRawPoint } from './types';

const GPS_HEADER =
  'epoch_ms,elapsed_ms,lat,lon,alt_m,msl_alt_m,speed_mps,bearing_deg,accuracy_m,vertical_accuracy_m';

describe('gps.csv parsing & SSOT accuracy/boundary filtering (FQ-ws-32 Slice 1)', () => {
  it('parses valid gps.csv, filters accuracy_m <= 15.0 and out-of-range coords, tolerates header-only CSV, and enforces MAX_GPS_ROWS', () => {
    expect(MAX_GPS_ACCURACY_M).toBe(15.0);
    expect(MAX_GPS_ROWS).toBe(50_000);
    expect(SHARED_ORIGIN_MAX_DIST_M).toBe(5_000);
    expect(MIN_ENU_SPAN_M).toBe(10.0);

    // Header-only gps.csv (e.g. indoor/park Surfskate) must succeed with empty array
    const headerOnly = parseGpsCsv(`\uFEFF${GPS_HEADER}\r\n`);
    expect(headerOnly.ok).toBe(true);
    if (headerOnly.ok) {
      expect(headerOnly.value).toHaveLength(0);
      expect(headerOnly.warnings).toHaveLength(0);
    }

    // Missing required columns fails cleanly
    expect(parseGpsCsv('epoch_ms,elapsed_ms,speed_mps\n1,0,5\n').ok).toBe(false);

    // Oversized gps.csv exceeds MAX_GPS_ROWS
    const row = '1700000000000,1000,36.65,137.85,1200,1160,5.0,180,8.5,10.0';
    const oversized = `${GPS_HEADER}\n${Array.from({ length: MAX_GPS_ROWS + 1 }, () => row).join('\n')}`;
    expect(parseGpsCsv(oversized).ok).toBe(false);

    // Mixed valid, boundary (15.0m kept), bad accuracy (>15.0m, negative, null), out-of-range lat/lon, and regressing timestamp
    const csv = [
      GPS_HEADER,
      '1700000001000,5000,36.6500,137.8500,1200,1160,5.0,350,8.5,10.0', // valid (kept)
      '1700000002000,6000,36.6501,137.8500,1198,1158,6.0,10,15.0,10.0', // boundary 15.0m (kept)
      '1700000003000,7000,36.6502,137.8500,1196,1156,7.0,20,15.1,10.0', // >15.0m (excluded)
      '1700000004000,8000,36.6503,137.8500,1194,1154,7.0,20,,10.0', // null accuracy (excluded)
      '1700000005000,9000,36.6504,137.8500,1192,1152,7.0,20,-1.0,10.0', // negative accuracy (excluded)
      '1700000006000,10000,95.0000,137.8500,1190,1150,7.0,20,5.0,10.0', // lat out of [-90,90] (excluded)
      '1700000007000,5500,36.6505,137.8500,1188,1148,7.0,20,5.0,10.0', // regressing elapsed_ms (excluded)
    ].join('\n');

    const parsed = parseGpsCsv(csv);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const track = buildGpsTrack(parsed.value, 1000);
    expect(track).not.toBeNull();
    if (!track) return;

    expect(track.points).toHaveLength(2);
    expect(track.points[0].elapsedMs).toBe(4000);
    expect(track.points[1].elapsedMs).toBe(5000);
    expect(track.points[0].speedKmh).toBeCloseTo(18.0, 4);
    expect(track.points[1].speedKmh).toBeCloseTo(21.6, 4);
    // 0.0001 deg lat ≈ 11.132 m north
    expect(track.points[1].northM).toBeCloseTo(11.132, 2);
    expect(track.totalDistanceM).toBeCloseTo(11.132, 2);

    // Midpoint sampling must wrap bearing across 350 -> 10 deg through 0 deg
    const mid = sampleGpsAtTime(track, 4500);
    expect(mid).not.toBeNull();
    expect(mid?.northM).toBeCloseTo(5.566, 2);
    expect(mid?.speedKmh).toBeCloseTo(19.8, 4);
    expect(mid?.bearingDeg).toBeCloseTo(0, 3);
  });

  it('aligns gps.csv and ai_bundle downsampled_gps using imuBaseElapsedMs', () => {
    const imuCsv = [
      'elapsed_ms,gx,gy,gz,qw,qx,qy,qz',
      '0,,,,,,,', // uninitialized row skipped
      '1200,0,9.81,0,1,0,0,0', // first valid IMU row -> baseElapsedMs = 1200
      '2200,0,9.81,0,1,0,0,0',
    ].join('\n');
    const imuRes = parseImuCsv(imuCsv);
    expect(imuRes.ok).toBe(true);
    if (!imuRes.ok) return;
    expect(imuRes.value.baseElapsedMs).toBe(1200);
    expect(imuRes.value.samples[0].elapsedMs).toBe(0);

    const rawGps: GpsRawPoint[] = [
      { rawElapsedMs: 4200, lat: 36.65, lon: 137.85, speedMps: 4.0, bearingDeg: 90, accuracyM: 8.0 },
    ];
    const track = buildGpsTrack(rawGps, imuRes.value.baseElapsedMs);
    expect(track?.points[0].elapsedMs).toBe(3000);

    // ai_bundle.json with downsampled_gps also preserves baseElapsedMs and extracts GPS rows
    const bundle = JSON.stringify({
      schema_version: 1,
      summary: { mount_position: 'Waist' },
      downsampled_imu: [
        { elapsed_ms: 800, gx: 0, gy: 9.81, gz: 0, qw: 1, qx: 0, qy: 0, qz: 0 },
        { elapsed_ms: 1800, gx: 0, gy: 9.81, gz: 0, qw: 1, qx: 0, qy: 0, qz: 0 },
      ],
      downsampled_gps: [
        { elapsed_ms: 1800, lat: 36.65, lon: 137.85, speed_mps: 5.0, bearing_deg: 180, accuracy_m: 9.0 },
      ],
    });
    const bundleRes = parseAiBundleJson(bundle);
    expect(bundleRes.ok).toBe(true);
    if (!bundleRes.ok) return;
    expect(bundleRes.value.baseElapsedMs).toBe(800);
    expect(bundleRes.value.downsampledGps).toHaveLength(1);
    const bundleTrack = buildGpsTrack(bundleRes.value.downsampledGps, bundleRes.value.baseElapsedMs);
    expect(bundleTrack?.points[0].elapsedMs).toBe(1000);
  });
});

describe('pairSessionFiles & legacy pairDroppedFiles delegation', () => {
  it('pairs direct-share prefixed imu.csv + summary.json + gps.csv and rejects gps-only drops', () => {
    const files = [
      { name: 'carvo_snowboard_20261230_135406_gps.csv', size: 10_000 },
      { name: 'carvo_snowboard_20261230_135406_imu.csv', size: 1_100_000 },
      { name: 'carvo_snowboard_20261230_135406_summary.json', size: 1_400 },
      { name: 'carvo_snowboard_20261230_140436_imu.csv', size: 630_000 },
      { name: 'carvo_snowboard_20261230_140436_gps.csv', size: 6_100 },
    ];

    const res = pairSessionFiles(files, false);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.warnings).toHaveLength(0);
    expect(res.value).toHaveLength(2);
    expect(res.value[0].slot).toBe('primary');
    expect(res.value[0].primaryFile.name).toBe('carvo_snowboard_20261230_135406_imu.csv');
    expect(res.value[0].summaryFile?.name).toBe('carvo_snowboard_20261230_135406_summary.json');
    expect(res.value[0].gpsFile?.name).toBe('carvo_snowboard_20261230_135406_gps.csv');
    expect(res.value[1].slot).toBe('ghost');
    expect(res.value[1].primaryFile.name).toBe('carvo_snowboard_20261230_140436_imu.csv');
    expect(res.value[1].summaryFile).toBeNull();
    expect(res.value[1].gpsFile?.name).toBe('carvo_snowboard_20261230_140436_gps.csv');

    // Single flat drop imu + gps pairs cleanly
    const flatSingle = pairSessionFiles(
      [
        { name: 'imu.csv', size: 1000 },
        { name: 'gps.csv', size: 500 },
      ],
      false,
    );
    expect(flatSingle.ok).toBe(true);
    if (flatSingle.ok) {
      expect(flatSingle.value[0].gpsFile?.name).toBe('gps.csv');
    }

    // Ambiguous flat drop of 2 imus + 1 gps must warn and NOT mis-pair
    const flatAmbiguous = pairSessionFiles(
      [
        { name: 'imu_a.csv', size: 1000 },
        { name: 'imu_b.csv', size: 1000 },
        { name: 'gps.csv', size: 500 },
      ],
      false,
    );
    expect(flatAmbiguous.ok).toBe(true);
    if (flatAmbiguous.ok) {
      expect(flatAmbiguous.value[0].gpsFile).toBeNull();
      expect(flatAmbiguous.value[1].gpsFile).toBeNull();
      expect(flatAmbiguous.warnings.length).toBeGreaterThanOrEqual(1);
    }

    // GPS-only drop must be rejected with clear error
    expect(pairSessionFiles([{ name: 'gps.csv', size: 500 }], false).ok).toBe(false);

    // Legacy pairDroppedFiles still rejects gps.csv (backward compatibility)
    expect(
      pairDroppedFiles(
        [
          { name: 'imu.csv', size: 1000 },
          { name: 'gps.csv', size: 500 },
        ],
        false,
      ).ok,
    ).toBe(false);
  });
});

describe('2-run ENU viewport projection, nearest-time lookup, and cumulative distance', () => {
  it('shares ENU origin within 5km, falls back to primary-only beyond 5km, and guards 0-span stationary logs', () => {
    const primaryTrack = buildGpsTrack(
      [
        { rawElapsedMs: 0, lat: 36.6500, lon: 137.8500, speedMps: 5, bearingDeg: 0, accuracyM: 8 },
        { rawElapsedMs: 10_000, lat: 36.6510, lon: 137.8500, speedMps: 6, bearingDeg: 0, accuracyM: 8 },
      ],
      0,
    )!;
    const nearbyGhost = buildGpsTrack(
      [
        { rawElapsedMs: 0, lat: 36.6505, lon: 137.8505, speedMps: 5, bearingDeg: 0, accuracyM: 8 },
        { rawElapsedMs: 10_000, lat: 36.6515, lon: 137.8505, speedMps: 6, bearingDeg: 0, accuracyM: 8 },
      ],
      0,
    )!;
    const farGhost = buildGpsTrack(
      [
        { rawElapsedMs: 0, lat: 42.8000, lon: 140.6800, speedMps: 5, bearingDeg: 0, accuracyM: 8 },
        { rawElapsedMs: 10_000, lat: 42.8010, lon: 140.6800, speedMps: 6, bearingDeg: 0, accuracyM: 8 },
      ],
      0,
    )!;

    const shared = computeEnuViewport(primaryTrack, nearbyGhost);
    expect(shared).not.toBeNull();
    expect(shared?.sharedOrigin).toBe(true);
    expect(shared?.note).toBeNull();
    expect(shared?.ghostPoints).toHaveLength(2);
    // Ghost point 0 is 0.0005 deg north of primary origin ≈ 55.66 m
    expect(shared?.ghostPoints[0].y).toBeCloseTo(55.66, 1);

    const separated = computeEnuViewport(primaryTrack, farGhost);
    expect(separated).not.toBeNull();
    expect(separated?.sharedOrigin).toBe(false);
    expect(separated?.ghostPoints).toHaveLength(0);
    expect(separated?.note).not.toBeNull();

    // Nearest track point lookup for minimap click-to-seek
    expect(findNearestTrackTimeMs(shared!.primaryPoints, 1, 100)).toBe(10_000);
    expect(findNearestTrackTimeMs(shared!.primaryPoints, 0, 5)).toBe(0);
    expect(findNearestTrackTimeMs([], 0, 0)).toBeNull();

    // Stationary GPS track (0-span) must guard min span to >= 10m without NaN
    const stationary = buildGpsTrack(
      [
        { rawElapsedMs: 0, lat: 36.65, lon: 137.85, speedMps: 0, bearingDeg: null, accuracyM: 6 },
        { rawElapsedMs: 5000, lat: 36.65, lon: 137.85, speedMps: 0, bearingDeg: null, accuracyM: 6 },
      ],
      0,
    )!;
    const statVp = computeEnuViewport(stationary, null);
    expect(statVp).not.toBeNull();
    expect(statVp!.maxX - statVp!.minX).toBeGreaterThanOrEqual(MIN_ENU_SPAN_M);
    expect(statVp!.maxY - statVp!.minY).toBeGreaterThanOrEqual(MIN_ENU_SPAN_M);

    // Deterministic cumulative distance integration (for speed-scrolling floor grid)
    const dist = computeCumulativeDistanceM(
      [0, 1000, 2000, 3000],
      [18.0, 18.0, null, 0], // 18 km/h = 5 m/s
      [false, false, false, true],
    );
    expect(dist[0]).toBe(0);
    expect(dist[1]).toBeCloseTo(5.0, 4);
    expect(dist[2]).toBeGreaterThan(5.0); // fallback cruise speed when non-idle & speed null
    expect(dist[3]).toBeCloseTo(dist[2], 4); // idle frame does not advance ground distance
  });
});
