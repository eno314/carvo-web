import * as THREE from 'three';
import type { RidingNeutralOffset, SampledPose, SlotViewAdjust, Stance } from '../core/types';
import { DEFAULT_SLOT_VIEW_ADJUST, applySlotViewAdjust } from '../core/viewAdjust';

export interface RiderRig {
  readonly root: THREE.Group;
  readonly waistPlate: THREE.Mesh;
  readonly waistFrontBar: THREE.Mesh;
  readonly loadRing: THREE.Mesh;
  readonly loadRingMaterial: THREE.MeshBasicMaterial;
  readonly toeEdge: THREE.Mesh;
  readonly heelEdge: THREE.Mesh;
  readonly frontBinding: THREE.Mesh;
  readonly rearBinding: THREE.Mesh;
  readonly baseColor: THREE.Color;
  stance: Stance;
}

const AMBER_LOAD_COLOR = new THREE.Color(0xf59e0b);
const HIGH_LOAD_COLOR = new THREE.Color(0xef4444);
const TOE_EDGE_COLOR = 0x10b981;
const HEEL_EDGE_COLOR = 0xf43f5e;
const BOARD_HALF_W = 0.215;
const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

function applyStanceGeometry(rig: RiderRig, stance: Stance): void {
  const side = stance === 'goofy' ? -1 : 1; // Regular: toe at +X, heel at -X; Goofy: mirrored
  rig.toeEdge.position.x = side * BOARD_HALF_W;
  rig.heelEdge.position.x = -side * BOARD_HALF_W;
  rig.waistFrontBar.position.x = side * 0.145;
  rig.frontBinding.rotation.y = side * 0.26;
  rig.rearBinding.rotation.y = -side * 0.12;
  rig.stance = stance;
}

export function createRiderRig(options: { readonly color: number; readonly opacity: number; readonly wireframe: boolean }): RiderRig {
  const { color, opacity, wireframe } = options;
  const root = new THREE.Group();
  const transparent = opacity < 1;

  const board = new THREE.Mesh(
    new THREE.BoxGeometry(0.42, 0.04, 1.55),
    new THREE.MeshStandardMaterial({ color, roughness: 0.4, metalness: 0.2, transparent, opacity, wireframe }),
  );
  board.position.y = 0.04;

  const nose = new THREE.Mesh(
    new THREE.ConeGeometry(0.12, 0.22, 4).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.3, transparent, opacity, wireframe }),
  );
  nose.position.set(0, 0.08, -0.82);

  const edgeOpacity = Math.min(opacity * 0.95, 0.95);
  const toeEdge = new THREE.Mesh(
    new THREE.BoxGeometry(0.032, 0.046, 1.48),
    new THREE.MeshStandardMaterial({ color: TOE_EDGE_COLOR, emissive: TOE_EDGE_COLOR, emissiveIntensity: 0.25, transparent, opacity: edgeOpacity, wireframe }),
  );
  toeEdge.position.set(BOARD_HALF_W, 0.042, 0);

  const heelEdge = new THREE.Mesh(
    new THREE.BoxGeometry(0.032, 0.046, 1.48),
    new THREE.MeshStandardMaterial({ color: HEEL_EDGE_COLOR, emissive: HEEL_EDGE_COLOR, emissiveIntensity: 0.25, transparent, opacity: edgeOpacity, wireframe }),
  );
  heelEdge.position.set(-BOARD_HALF_W, 0.042, 0);

  const bindingMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.5, metalness: 0.15, transparent, opacity: opacity * 0.85, wireframe });
  const frontBinding = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.035, 0.13), bindingMat);
  frontBinding.position.set(0, 0.075, -0.28);
  const rearBinding = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.035, 0.13), bindingMat.clone());
  rearBinding.position.set(0, 0.075, 0.26);

  const waistPlate = new THREE.Mesh(
    new THREE.BoxGeometry(0.26, 0.08, 0.48),
    new THREE.MeshStandardMaterial({ color, roughness: 0.3, metalness: 0.35, transparent, opacity: Math.min(opacity + 0.1, 1), wireframe }),
  );
  waistPlate.position.y = 0.92;

  const waistFrontBar = new THREE.Mesh(
    new THREE.BoxGeometry(0.04, 0.05, 0.34),
    new THREE.MeshStandardMaterial({ color: TOE_EDGE_COLOR, emissive: TOE_EDGE_COLOR, emissiveIntensity: 0.35, transparent, opacity: edgeOpacity, wireframe }),
  );
  waistFrontBar.position.set(0.145, 0, 0);
  waistPlate.add(waistFrontBar);

  const pillar = new THREE.Mesh(
    new THREE.CylinderGeometry(0.025, 0.025, 0.88, 12),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: opacity * 0.65 }),
  );
  pillar.position.y = 0.48;

  const loadRingMaterial = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity: opacity * 0.5 });
  const loadRing = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.66, 48).rotateX(-Math.PI / 2), loadRingMaterial);
  loadRing.position.y = 0.01;

  root.add(board, nose, toeEdge, heelEdge, frontBinding, rearBinding, waistPlate, pillar, loadRing);
  const rig: RiderRig = {
    root, waistPlate, waistFrontBar, loadRing, loadRingMaterial, toeEdge, heelEdge, frontBinding, rearBinding,
    baseColor: new THREE.Color(color),
    stance: 'regular',
  };
  applyStanceGeometry(rig, 'regular');
  return rig;
}

export function applyPreviewPose(primary: RiderRig, ghost: RiderRig, elapsedSec: number): void {
  const apply = (rig: RiderRig, phase: number, bankAmp: number, sinkAmp: number, waistLag: number, waistAmp: number, ringAmp: number): void => {
    const s = Math.sin(elapsedSec * 1.15 - phase);
    rig.root.visible = true;
    if (rig.stance !== 'regular') applyStanceGeometry(rig, 'regular');
    rig.root.rotation.set(0, 0, s * bankAmp);
    rig.root.position.y = -Math.abs(s) * sinkAmp;
    rig.waistPlate.rotation.set(0, Math.sin(elapsedSec * 1.15 - waistLag) * waistAmp, 0);
    rig.loadRing.scale.setScalar(0.85 + Math.abs(s) * ringAmp);
    rig.loadRingMaterial.color.copy(rig.baseColor);
  };
  apply(primary, 0, 0.42, 0.06, 0.25, 0.28, 0.45);
  apply(ghost, 0.45, 0.36, 0.04, 0.7, 0.2, 0.35);
}

export function applyLoadedFramePose(
  rig: RiderRig,
  pose: SampledPose | null,
  options?: { readonly adjust?: SlotViewAdjust; readonly neutralOffset?: RidingNeutralOffset | null },
): void {
  if (pose === null) {
    rig.root.visible = false;
    return;
  }
  rig.root.visible = true;
  const adjust = options?.adjust ?? DEFAULT_SLOT_VIEW_ADJUST;
  if (rig.stance !== adjust.stance) applyStanceGeometry(rig, adjust.stance);

  const { rigQuat } = applySlotViewAdjust(pose, adjust, options?.neutralOffset ?? null);
  rig.root.quaternion.set(rigQuat[1], rigQuat[2], rigQuat[3], rigQuat[0]);
  rig.waistPlate.rotation.set(0, 0, 0);

  const g = Number.isFinite(pose.totalG) ? pose.totalG : 1.0;
  rig.root.position.y = -clamp(Math.max(g - 1.0, 0) * 0.08, 0, 0.14);
  rig.loadRing.scale.setScalar(clamp(0.75 + (g - 1.0) * 0.45, 0.55, 1.85));

  if (g <= 1.15) rig.loadRingMaterial.color.copy(rig.baseColor);
  else if (g < 1.8) rig.loadRingMaterial.color.copy(rig.baseColor).lerp(AMBER_LOAD_COLOR, (g - 1.15) / 0.65);
  else rig.loadRingMaterial.color.copy(AMBER_LOAD_COLOR).lerp(HIGH_LOAD_COLOR, clamp((g - 1.8) / 0.6, 0, 1));
}

export function disposeRiderRig(rig: RiderRig): void {
  rig.root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    obj.geometry.dispose();
    const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of materials) mat.dispose();
  });
}
