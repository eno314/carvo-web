import * as THREE from 'three';
import type { SampledPose } from '../core/types';

export interface RiderRig {
  readonly root: THREE.Group;
  readonly waistPlate: THREE.Mesh;
  readonly loadRing: THREE.Mesh;
  readonly loadRingMaterial: THREE.MeshBasicMaterial;
  readonly baseColor: THREE.Color;
}

const AMBER_LOAD_COLOR = new THREE.Color(0xf59e0b);
const HIGH_LOAD_COLOR = new THREE.Color(0xef4444);
const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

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

  const waistPlate = new THREE.Mesh(
    new THREE.BoxGeometry(0.48, 0.08, 0.26),
    new THREE.MeshStandardMaterial({ color, roughness: 0.3, metalness: 0.35, transparent, opacity: Math.min(opacity + 0.1, 1), wireframe }),
  );
  waistPlate.position.y = 0.92;

  const pillar = new THREE.Mesh(
    new THREE.CylinderGeometry(0.025, 0.025, 0.88, 12),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: opacity * 0.65 }),
  );
  pillar.position.y = 0.48;

  const loadRingMaterial = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity: opacity * 0.5 });
  const loadRing = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.66, 48).rotateX(-Math.PI / 2), loadRingMaterial);
  loadRing.position.y = 0.01;

  root.add(board, nose, waistPlate, pillar, loadRing);
  return { root, waistPlate, loadRing, loadRingMaterial, baseColor: new THREE.Color(color) };
}

export function applyPreviewPose(primary: RiderRig, ghost: RiderRig, elapsedSec: number): void {
  const apply = (rig: RiderRig, phase: number, bankAmp: number, sinkAmp: number, waistLag: number, waistAmp: number, ringAmp: number): void => {
    const s = Math.sin(elapsedSec * 1.15 - phase);
    rig.root.visible = true;
    rig.root.rotation.set(0, 0, s * bankAmp);
    rig.root.position.y = -Math.abs(s) * sinkAmp;
    rig.waistPlate.rotation.set(0, Math.sin(elapsedSec * 1.15 - waistLag) * waistAmp, 0);
    rig.loadRing.scale.setScalar(0.85 + Math.abs(s) * ringAmp);
    rig.loadRingMaterial.color.copy(rig.baseColor);
  };
  apply(primary, 0, 0.42, 0.06, 0.25, 0.28, 0.45);
  apply(ghost, 0.45, 0.36, 0.04, 0.7, 0.2, 0.35);
}

export function applyLoadedFramePose(rig: RiderRig, pose: SampledPose | null): void {
  if (pose === null) {
    rig.root.visible = false;
    return;
  }
  rig.root.visible = true;
  const [w, x, y, z] = pose.viewerQuat;
  rig.root.quaternion.set(x, y, z, w);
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
