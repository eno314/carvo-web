import { multiplyQuat, normalizeQuat, wrapPi } from './orientation';
import type { Quat, RidingNeutralOffset, SampledPose, SlotViewAdjust } from './types';

export { wrapPi };

const ID_QUAT: Quat = [1, 0, 0, 0];
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export const DEFAULT_SLOT_VIEW_ADJUST: SlotViewAdjust = {
  mountYawOffsetDeg: 0,
  stance: 'regular',
  applyRelativeYaw: true,
  applyNeutralCorrection: false,
};

const canonSign = (q: Quat): Quat => (q[0] < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q);

export function lerpAngleRad(a: number, b: number, t: number): number {
  const safeA = Number.isFinite(a) ? a : 0;
  const safeB = Number.isFinite(b) ? b : 0;
  const clamped = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0));
  return wrapPi(safeA + wrapPi(safeB - safeA) * clamped);
}

function rotateQuatAroundViewerY(q: Quat, angleRad: number): Quat {
  const unit = normalizeQuat(q) ?? ID_QUAT;
  if (!Number.isFinite(angleRad) || angleRad === 0) return canonSign(unit);
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const [w, vx, vy, vz] = unit;
  return canonSign(normalizeQuat([w, c * vx + s * vz, vy, -s * vx + c * vz]) ?? ID_QUAT);
}

function yAxisRotationQuat(angleRad: number): Quat {
  const half = angleRad / 2;
  return [Math.cos(half), 0, Math.sin(half), 0];
}

export function applySlotViewAdjust(
  pose: SampledPose,
  adjust: SlotViewAdjust,
  neutralOffset: RidingNeutralOffset | null,
): { readonly rigQuat: Quat; readonly adjustedRollDeg: number } {
  const phiRad = (Number.isFinite(adjust.mountYawOffsetDeg) ? adjust.mountYawOffsetDeg : 0) * DEG_TO_RAD;
  let qTilt = rotateQuatAroundViewerY(pose.viewerQuat, -phiRad);

  if (adjust.applyNeutralCorrection && neutralOffset !== null) {
    const invNeutral = rotateQuatAroundViewerY(neutralOffset.invTiltQuat, -phiRad);
    qTilt = canonSign(normalizeQuat(multiplyQuat(invNeutral, qTilt)) ?? ID_QUAT);
  }

  const adjustedRollDeg = 2 * Math.atan2(-qTilt[3], qTilt[0]) * RAD_TO_DEG;

  if (adjust.applyRelativeYaw && pose.relativeYawRad !== undefined && Number.isFinite(pose.relativeYawRad)) {
    const qYaw = yAxisRotationQuat(pose.relativeYawRad);
    const rigQuat = canonSign(normalizeQuat(multiplyQuat(qYaw, qTilt)) ?? ID_QUAT);
    return { rigQuat, adjustedRollDeg };
  }

  return { rigQuat: qTilt, adjustedRollDeg };
}
