import {
  rollAxisForMount,
  type CalibrationSource,
  type ImuRawSample,
  type MountPosition,
  type ParseResult,
  type Quat,
  type RollAxis,
  type SessionMetadata,
  type Vec3,
} from './types';

const ZERO_EPS = 1e-9;
const DEGENERATE_NORM = 1e-3;
export const MOUNT_DEGENERATE_NORM = 0.5;
const LANDSCAPE_WAIST_UP_X_MIN = Math.cos(Math.PI / 6);
const RAD_TO_DEG = 180 / Math.PI;
const TWO_PI = Math.PI * 2;
const ID_QUAT: Quat = [1, 0, 0, 0];

export interface ViewerBasis {
  readonly right: Vec3;
  readonly up: Vec3;
  readonly forward: Vec3;
}

export interface ResolvedCalibration {
  readonly source: CalibrationSource;
  readonly quaternionRef: Quat | null;
  readonly gravityRef: Vec3 | null;
  readonly basis: ViewerBasis;
  readonly warnings: readonly string[];
  readonly detectedLandscapeMount?: boolean;
}

const dot3 = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm3 = (v: Vec3): number => Math.hypot(v[0], v[1], v[2]);
const cross3 = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const canonSign = (q: Quat): Quat => (q[0] < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q);
const axisVec = (axis: RollAxis): Vec3 => (axis === 'X' ? [1, 0, 0] : axis === 'Y' ? [0, 1, 0] : [0, 0, 1]);

export function wrapPi(rad: number): number {
  if (!Number.isFinite(rad)) return 0;
  let wrapped = (rad + Math.PI) % TWO_PI;
  if (wrapped < 0) wrapped += TWO_PI;
  wrapped -= Math.PI;
  return wrapped <= -Math.PI ? Math.PI : wrapped;
}

function normalizeVec3(v: Vec3): Vec3 | null {
  if (!Number.isFinite(v[0]) || !Number.isFinite(v[1]) || !Number.isFinite(v[2])) return null;
  const n = norm3(v);
  return n >= ZERO_EPS ? [v[0] / n, v[1] / n, v[2] / n] : null;
}

function projectPerp(v: Vec3, unitAxis: Vec3): Vec3 {
  const p = dot3(v, unitAxis);
  return [v[0] - p * unitAxis[0], v[1] - p * unitAxis[1], v[2] - p * unitAxis[2]];
}

export function normalizeQuat(q: Quat): Quat | null {
  if (!q.every(Number.isFinite)) return null;
  const n = Math.hypot(q[0], q[1], q[2], q[3]);
  return n >= ZERO_EPS ? [q[0] / n, q[1] / n, q[2] / n, q[3] / n] : null;
}

export const conjugateQuat = (q: Quat): Quat => [q[0], -q[1], -q[2], -q[3]];

export const multiplyQuat = (a: Quat, b: Quat): Quat => [
  a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
  a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
  a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
  a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
];

export const worldUpInDeviceFrame = ([w, x, y, z]: Quat): Vec3 | null =>
  normalizeVec3([2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)]);

export function decomposeWorldYawAndTilt(
  uRef: Vec3,
  unitRel: Quat,
): { readonly qTilt: Quat; readonly worldYawRad: number } {
  const d = unitRel[1] * uRef[0] + unitRel[2] * uRef[1] + unitRel[3] * uRef[2];
  const twist = normalizeQuat([unitRel[0], d * uRef[0], d * uRef[1], d * uRef[2]]) ?? ID_QUAT;
  const worldYawRad = wrapPi(2 * Math.atan2(d, unitRel[0]));
  const qTilt = canonSign(normalizeQuat(multiplyQuat(conjugateQuat(twist), unitRel)) ?? ID_QUAT);
  return { qTilt, worldYawRad };
}

export function removeWorldYawTwist(uRef: Vec3, unitRel: Quat): Quat {
  return decomposeWorldYawAndTilt(uRef, unitRel).qTilt;
}

function basisFromForwardAndUp(up: Vec3, rawForward: Vec3, minHorizNorm = DEGENERATE_NORM): ViewerBasis | null {
  const horiz = projectPerp(rawForward, up);
  if (norm3(horiz) < minHorizNorm) return null;
  const forward = normalizeVec3(horiz);
  const right = forward ? normalizeVec3(cross3(forward, up)) : null;
  return forward && right ? { right, up, forward } : null;
}

export function buildViewerBasis(uRef: Vec3, mount: MountPosition): ViewerBasis | null {
  const up = normalizeVec3(uRef);
  return up ? basisFromForwardAndUp(up, axisVec(rollAxisForMount(mount)), MOUNT_DEGENERATE_NORM) : null;
}

export function resolveCalibrationRef(
  samples: readonly ImuRawSample[],
  metadata: SessionMetadata | null,
): ParseResult<ResolvedCalibration> {
  const mount = metadata?.mountPosition ?? 'Other';
  const warnings: string[] = [];
  const metaQ = metadata?.calibration?.quaternionRef ? normalizeQuat(metadata.calibration.quaternionRef) : null;
  const firstQ = samples.map((s) => (s.quaternion ? normalizeQuat(s.quaternion) : null)).find((q) => q !== null) ?? null;

  let source: CalibrationSource;
  let quaternionRef: Quat | null = null;
  let gravityRef: Vec3 | null = null;
  let uRef: Vec3 | null = null;

  if (metaQ !== null && firstQ !== null) {
    source = 'summary_quaternion';
    quaternionRef = metaQ;
    uRef = worldUpInDeviceFrame(metaQ);
  } else if (firstQ !== null) {
    source = 'first_sample_quaternion';
    quaternionRef = firstQ;
    uRef = worldUpInDeviceFrame(firstQ);
  } else {
    const metaG = metadata?.calibration?.gravityRef ? normalizeVec3(metadata.calibration.gravityRef) : null;
    const firstG = samples.map((s) => (s.gravity ? normalizeVec3(s.gravity) : null)).find((g) => g !== null) ?? null;
    const chosenG = metaG ?? firstG;
    if (chosenG === null) {
      return { ok: false, error: '基準姿勢を算出できるクォータニオンまたは重力サンプルがありません。' };
    }
    source = 'gravity_fallback';
    gravityRef = chosenG;
    uRef = chosenG;
    warnings.push('クォータニオン欠損のため重力ベクトル基準で補正しています（方位情報なし）。');
  }

  if (uRef === null) return { ok: false, error: '基準姿勢の鉛直軸を算出できませんでした。' };

  let detectedLandscapeMount = false;
  let basis = buildViewerBasis(uRef, mount);
  if (basis === null) {
    if (mount === 'Waist' && Math.abs(uRef[0]) >= LANDSCAPE_WAIST_UP_X_MIN) {
      basis = basisFromForwardAndUp(uRef, [0, 1, 0], DEGENERATE_NORM);
      if (basis === null) return { ok: false, error: '座標基底の構築に失敗しました。' };
      detectedLandscapeMount = true;
      warnings.push('横向き腰装着を自動検出しました（端末長辺 Y 軸を基準に補正しています）。');
    } else {
      const fallbackAxis: Vec3 = Math.abs(uRef[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      basis = basisFromForwardAndUp(uRef, fallbackAxis, DEGENERATE_NORM);
      if (basis === null) return { ok: false, error: '座標基底の構築に失敗しました。' };
      warnings.push('装着軸が重力方向と平行に近いため代替座標軸を使用しました。');
    }
  }

  return { ok: true, value: { source, quaternionRef, gravityRef, basis, warnings, detectedLandscapeMount }, warnings };
}

export function mapTiltToViewerQuat(qTilt: Quat, basis: ViewerBasis): Quat {
  const v: Vec3 = [qTilt[1], qTilt[2], qTilt[3]];
  return canonSign(normalizeQuat([qTilt[0], dot3(v, basis.right), dot3(v, basis.up), -dot3(v, basis.forward)]) ?? ID_QUAT);
}

function shortestArcQuat(fromUnit: Vec3, toUnit: Vec3): Quat {
  const d = dot3(fromUnit, toUnit);
  if (d > 1 - 1e-12) return ID_QUAT;
  if (d < -1 + 1e-6) {
    const axis = normalizeVec3(cross3(fromUnit, Math.abs(fromUnit[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])) ?? [1, 0, 0];
    return [0, axis[0], axis[1], axis[2]];
  }
  const c = cross3(fromUnit, toUnit);
  return canonSign(normalizeQuat([1 + d, c[0], c[1], c[2]]) ?? ID_QUAT);
}

export function computeSampleViewerQuat(
  sample: ImuRawSample,
  calibration: ResolvedCalibration,
): { readonly viewerQuat: Quat; readonly rollDeg: number; readonly worldYawRad: number | null } | null {
  let qTilt: Quat;
  let worldYawRad: number | null = null;
  if (calibration.quaternionRef !== null && sample.quaternion !== null) {
    const unitCurr = normalizeQuat(sample.quaternion);
    if (unitCurr === null) return null;
    const qRel = canonSign(normalizeQuat(multiplyQuat(conjugateQuat(calibration.quaternionRef), unitCurr)) ?? ID_QUAT);
    const decomposed = decomposeWorldYawAndTilt(calibration.basis.up, qRel);
    qTilt = decomposed.qTilt;
    worldYawRad = decomposed.worldYawRad;
  } else if (calibration.gravityRef !== null && sample.gravity !== null) {
    const gCurr = normalizeVec3(sample.gravity);
    if (gCurr === null) return null;
    qTilt = shortestArcQuat(gCurr, calibration.gravityRef);
  } else {
    return null;
  }

  const vDotH = dot3([qTilt[1], qTilt[2], qTilt[3]], calibration.basis.forward);
  return {
    viewerQuat: mapTiltToViewerQuat(qTilt, calibration.basis),
    rollDeg: 2 * Math.atan2(vDotH, qTilt[0]) * RAD_TO_DEG,
    worldYawRad,
  };
}

export function slerpQuat(a: Quat, b: Quat, t: number): Quat {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0));
  const qa = normalizeQuat(a) ?? ID_QUAT;
  let qb = normalizeQuat(b) ?? ID_QUAT;
  let dot = qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3];
  if (dot < 0) {
    dot = -dot;
    qb = [-qb[0], -qb[1], -qb[2], -qb[3]];
  }
  const [wa, wb] =
    dot > 0.9995
      ? [1 - clamped, clamped]
      : (() => {
          const theta = Math.acos(Math.min(1, dot));
          const invSin = 1 / Math.sin(theta);
          return [Math.sin((1 - clamped) * theta) * invSin, Math.sin(clamped * theta) * invSin];
        })();
  return canonSign(
    normalizeQuat([
      wa * qa[0] + wb * qb[0],
      wa * qa[1] + wb * qb[1],
      wa * qa[2] + wb * qb[2],
      wa * qa[3] + wb * qb[3],
    ]) ?? ID_QUAT,
  );
}
