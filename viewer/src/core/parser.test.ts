import { describe, expect, it } from 'vitest';
import {
  MAX_FILE_BYTES,
  MAX_IMU_ROWS,
  pairDroppedFiles,
  parseAiBundleJson,
  parseImuCsv,
  parseSummaryJson,
} from './parser';

const FULL_IMU_HEADER =
  'epoch_ms,elapsed_ms,ax,ay,az,gx,gy,gz,wx,wy,wz,roll_deg,pitch_deg,yaw_deg,qw,qx,qy,qz';

describe('parseImuCsv', () => {
  it('parses valid imu.csv with UTF-8 BOM, CRLF, arbitrary column order, and shifts elapsed_ms to 0', () => {
    const csv =
      '\uFEFFqw,qx,qy,qz,elapsed_ms,ax,ay,az,gx,gy,gz,wx,wy,wz\r\n' +
      '1,0,0,0,1000,0.1,0.2,0.3,0,9.8,0,0.01,0.02,0.03\r\n' +
      '\r\n' +
      '0.99,0.1,0,0,1020,0.4,0.5,0.6,0.1,9.7,0.1,0.04,0.05,0.06\r\n' +
      '0.98,0.2,0,0,1040,0.7,0.8,0.9,0.2,9.6,0.2,0.07,0.08,0.09\r\n';

    const result = parseImuCsv(csv);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.samples).toHaveLength(3);
    expect(result.value.totalDataRows).toBe(3);
    expect(result.value.droppedRows).toBe(0);
    expect(result.warnings).toHaveLength(0);
    expect(result.value.samples[0].elapsedMs).toBe(0);
    expect(result.value.samples[1].elapsedMs).toBe(20);
    expect(result.value.samples[2].elapsedMs).toBe(40);
    expect(result.value.samples[0].quaternion).toEqual([1, 0, 0, 0]);
    expect(result.value.samples[0].gravity).toEqual([0, 9.8, 0]);
    expect(result.value.samples[0].linearAccel).toEqual([0.1, 0.2, 0.3]);
    expect(result.value.samples[0].gyroRadPerSec).toEqual([0.01, 0.02, 0.03]);
    expect(result.value.estimatedSampleRateHz).toBeCloseTo(50, 3);
  });

  it('skips incomplete initial rows and non-monotonic elapsed_ms rows with warnings', () => {
    const csv = [
      FULL_IMU_HEADER,
      '1700000000000,0,,,,,,,,,,,,,,', // uninitialized startup row
      '1700000000020,20,0,0,0,0,9.8,0,0,0,0,0,0,0,1,0,0,0',
      '1700000000010,10,0,0,0,0,9.8,0,0,0,0,0,0,0,1,0,0,0', // regressing timestamp
      '1700000000040,40,NaN,0,0,0,9.8,0,0,0,0,0,0,0,0.99,0.1,0,0', // partial non-finite accel kept via valid quat+gravity
    ].join('\n');

    const result = parseImuCsv(csv);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.samples).toHaveLength(2);
    expect(result.value.droppedRows).toBe(2);
    expect(result.value.samples[0].elapsedMs).toBe(0);
    expect(result.value.samples[1].elapsedMs).toBe(20);
    expect(result.value.samples[1].linearAccel).toBeNull();
    expect(result.warnings.length).toBeGreaterThanOrEqual(2);
  });

  it('accepts gravity-only CSV when quaternion columns are absent', () => {
    const csv = [
      'elapsed_ms,gx,gy,gz',
      '0,0,9.81,0',
      '20,0.5,9.79,0',
    ].join('\n');

    const result = parseImuCsv(csv);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.samples).toHaveLength(2);
    expect(result.value.samples[0].quaternion).toBeNull();
    expect(result.value.samples[0].gravity).toEqual([0, 9.81, 0]);
  });

  it('rejects imu.csv missing required columns, having zero valid rows, or exceeding MAX_IMU_ROWS', () => {
    const missingCols = parseImuCsv('epoch_ms,ax,ay,az\n1,0,0,0\n');
    expect(missingCols.ok).toBe(false);

    const noValidRows = parseImuCsv(`${FULL_IMU_HEADER}\n1,0,,,,,,,,,,,,,,,\n`);
    expect(noValidRows.ok).toBe(false);

    const header = 'elapsed_ms,gx,gy,gz';
    const row = '0,0,9.8,0';
    const oversized = `${header}\n${Array.from({ length: MAX_IMU_ROWS + 1 }, () => row).join('\n')}`;
    const tooMany = parseImuCsv(oversized);
    expect(tooMany.ok).toBe(false);
  });
});

describe('parseSummaryJson', () => {
  it('parses valid summary.json with calibration metadata', () => {
    const json = JSON.stringify({
      session_id: '20261212_180000_snowboard',
      activity_type: 'Snowboard',
      mount_position: 'Waist',
      sample_rate_hz: 50,
      duration_sec: 120.5,
      imu_sample_count: 6025,
      calibration: {
        skipped: false,
        gravity_ref: [0.02, 9.79, 0.31],
        quaternion_ref: [0.7071, 0.7071, 0, 0],
      },
    });

    const result = parseSummaryJson(`\uFEFF${json}`);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.warnings).toHaveLength(0);
    expect(result.value.sessionId).toBe('20261212_180000_snowboard');
    expect(result.value.mountPosition).toBe('Waist');
    expect(result.value.sampleRateHz).toBe(50);
    expect(result.value.durationSec).toBe(120.5);
    expect(result.value.imuSampleCount).toBe(6025);
    expect(result.value.calibration).toEqual({
      skipped: false,
      gravityRef: [0.02, 9.79, 0.31],
      quaternionRef: [0.7071, 0.7071, 0, 0],
    });
  });

  it('tolerates skipped or malformed calibration vectors with warnings and rejects invalid JSON', () => {
    const skipped = parseSummaryJson(
      JSON.stringify({
        mount_position: 'Board',
        calibration: { skipped: true, gravity_ref: null, quaternion_ref: null },
      }),
    );
    expect(skipped.ok).toBe(true);
    if (skipped.ok) {
      expect(skipped.value.mountPosition).toBe('Board');
      expect(skipped.value.calibration?.skipped).toBe(true);
      expect(skipped.value.calibration?.quaternionRef).toBeNull();
      expect(skipped.warnings).toHaveLength(0);
    }

    const malformedCal = parseSummaryJson(
      JSON.stringify({
        mount_position: 'UnknownMount',
        calibration: {
          skipped: false,
          gravity_ref: [0, 0, 0], // zero norm
          quaternion_ref: [1, 0, 0], // wrong length
        },
      }),
    );
    expect(malformedCal.ok).toBe(true);
    if (malformedCal.ok) {
      expect(malformedCal.value.mountPosition).toBe('Other');
      expect(malformedCal.value.calibration?.gravityRef).toBeNull();
      expect(malformedCal.value.calibration?.quaternionRef).toBeNull();
      expect(malformedCal.warnings.length).toBeGreaterThanOrEqual(2);
    }

    expect(parseSummaryJson('{broken').ok).toBe(false);
    expect(parseSummaryJson('[]').ok).toBe(false);
  });
});

describe('parseAiBundleJson', () => {
  it('parses schema_version 1 ai_bundle.json (without epoch_ms) and rejects unsupported schema', () => {
    const bundle = JSON.stringify({
      schema_version: 1,
      summary: {
        session_id: '20261212_180000_surfskate',
        activity_type: 'Surfskate',
        mount_position: 'Pocket',
        sample_rate_hz: 50,
        duration_sec: 10,
        imu_sample_count: 500,
        calibration: {
          skipped: false,
          gravity_ref: [0, 9.81, 0],
          quaternion_ref: [1, 0, 0, 0],
        },
      },
      downsampled_imu: [
        {
          elapsed_ms: 500,
          ax: 0.1,
          ay: 0.2,
          az: 0.3,
          gx: 0,
          gy: 9.81,
          gz: 0,
          wx: 0.1,
          wy: 0.2,
          wz: 0.3,
          roll_deg: 0,
          pitch_deg: 0,
          yaw_deg: 0,
          qw: 1,
          qx: 0,
          qy: 0,
          qz: 0,
        },
        {
          elapsed_ms: 1000,
          ax: 0.2,
          ay: 0.3,
          az: 0.4,
          gx: 0.1,
          gy: 9.8,
          gz: 0,
          wx: 0.2,
          wy: 0.3,
          wz: 0.4,
          roll_deg: 5,
          pitch_deg: 0,
          yaw_deg: 0,
          qw: 0.99,
          qx: 0,
          qy: 0,
          qz: 0.1,
        },
      ],
    });

    const result = parseAiBundleJson(bundle);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.metadata.mountPosition).toBe('Pocket');
      expect(result.value.samples).toHaveLength(2);
      expect(result.value.samples[0].elapsedMs).toBe(0);
      expect(result.value.samples[1].elapsedMs).toBe(500);
    }

    const unsupported = parseAiBundleJson(
      JSON.stringify({ schema_version: 2, summary: {}, downsampled_imu: [] }),
    );
    expect(unsupported.ok).toBe(false);
  });
});

describe('pairDroppedFiles', () => {
  it('pairs direct-share prefixed imu.csv and summary.json accurately including collision suffix', () => {
    const files = [
      { name: 'carvo_snowboard_20261212_180000_imu.csv', size: 1024 },
      { name: 'carvo_snowboard_20261212_180000_2_summary.json', size: 512 },
      { name: 'carvo_snowboard_20261212_180000_summary.json', size: 512 },
      { name: 'carvo_snowboard_20261212_180000_2_imu.csv', size: 1024 },
    ];

    const result = pairDroppedFiles(files, false);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.warnings).toHaveLength(0);
    expect(result.value).toHaveLength(2);
    expect(result.value[0].slot).toBe('primary');
    expect(result.value[0].primaryFile.name).toBe('carvo_snowboard_20261212_180000_imu.csv');
    expect(result.value[0].summaryFile?.name).toBe('carvo_snowboard_20261212_180000_summary.json');
    expect(result.value[1].slot).toBe('ghost');
    expect(result.value[1].primaryFile.name).toBe('carvo_snowboard_20261212_180000_2_imu.csv');
    expect(result.value[1].summaryFile?.name).toBe('carvo_snowboard_20261212_180000_2_summary.json');
  });

  it('does not mis-pair ambiguous flat drops of two imu.csv and summary.json and emits warning', () => {
    const files = [
      { name: 'imu.csv', size: 1000 },
      { name: 'summary.json', size: 400 },
      { name: 'imu_switch.csv', size: 1000 },
      { name: 'summary_switch.json', size: 400 },
    ];

    const result = pairDroppedFiles(files, false);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value).toHaveLength(2);
    expect(result.value[0].summaryFile).toBeNull();
    expect(result.value[1].summaryFile).toBeNull();
    expect(result.warnings.length).toBeGreaterThanOrEqual(1);
  });

  it('assigns single dropped run to ghost slot when primary is already loaded and enforces caps', () => {
    const secondRun = pairDroppedFiles([{ name: 'ai_bundle.json', size: 2048 }], true);
    expect(secondRun.ok).toBe(true);
    if (secondRun.ok) {
      expect(secondRun.value).toHaveLength(1);
      expect(secondRun.value[0].slot).toBe('ghost');
    }

    expect(pairDroppedFiles([{ name: 'imu.csv', size: MAX_FILE_BYTES + 1 }], false).ok).toBe(false);
    expect(
      pairDroppedFiles(
        [
          { name: 'a_imu.csv', size: 100 },
          { name: 'b_imu.csv', size: 100 },
          { name: 'c_imu.csv', size: 100 },
        ],
        false,
      ).ok,
    ).toBe(false);
    expect(pairDroppedFiles([{ name: 'summary.json', size: 200 }], false).ok).toBe(false);
    expect(pairDroppedFiles([{ name: 'notes.txt', size: 100 }], false).ok).toBe(false);
  });

  it('rejects history_summary.json and non-IMU Carvo CSV exports to prevent mis-pairing', () => {
    const withHistoryFlat = pairDroppedFiles(
      [
        { name: 'history_summary.json', size: 300 },
        { name: 'imu.csv', size: 1000 },
        { name: 'summary.json', size: 400 },
      ],
      false,
    );
    expect(withHistoryFlat.ok).toBe(false);

    const withHistoryPrefixed = pairDroppedFiles(
      [
        { name: 'carvo_snowboard_20261212_180000_history_summary.json', size: 300 },
        { name: 'carvo_snowboard_20261212_180000_imu.csv', size: 1000 },
        { name: 'carvo_snowboard_20261212_180000_summary.json', size: 400 },
      ],
      false,
    );
    expect(withHistoryPrefixed.ok).toBe(false);

    const nonImuCsvs = [
      'gps.csv',
      'carvo_snowboard_20261212_180000_gps.csv',
      'baro.csv',
      'carvo_snowboard_20261212_180000_baro.csv',
      'hr.csv',
      'markers.csv',
      'daily_sessions.csv',
      'carvo_daily_2026-12-12.csv',
    ];
    for (const badCsv of nonImuCsvs) {
      const res = pairDroppedFiles(
        [
          { name: 'imu.csv', size: 1000 },
          { name: badCsv, size: 500 },
          { name: 'summary.json', size: 400 },
        ],
        false,
      );
      expect(res.ok, `expected rejection for ${badCsv}`).toBe(false);
    }

    const zeroGravCsv = parseImuCsv('elapsed_ms,gx,gy,gz\n0,0,0,0\n20,0,9.81,0\n');
    expect(zeroGravCsv.ok).toBe(true);
    if (zeroGravCsv.ok) {
      expect(zeroGravCsv.value.samples).toHaveLength(1);
      expect(zeroGravCsv.value.droppedRows).toBe(1);
    }
  });
});
