import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { CameraPreset, RidingNeutralOffset, SampledPose, SlotViewAdjust } from '../core/types';
import { applyLoadedFramePose, applyPreviewPose, createRiderRig, disposeRiderRig } from './rig';

export interface CameraPresetView {
  readonly position: readonly [number, number, number];
  readonly target: readonly [number, number, number];
}

export interface LoadedRenderOptions {
  readonly primaryAdjust?: SlotViewAdjust;
  readonly ghostAdjust?: SlotViewAdjust;
  readonly primaryNeutral?: RidingNeutralOffset | null;
  readonly ghostNeutral?: RidingNeutralOffset | null;
  readonly groundDistanceM?: number;
}

export const CAMERA_PRESET_VIEWS: Readonly<Record<CameraPreset, CameraPresetView>> = {
  rear: { position: [0, 1.65, 3.6], target: [0, 0.55, 0] },
  top: { position: [0, 4.6, 0.01], target: [0, 0.2, 0] },
  front: { position: [0, 1.65, -3.6], target: [0, 0.55, 0] },
};

const GRID_SIZE = 12;
const GRID_DIVISIONS = 24;
const GRID_CELL_SIZE = GRID_SIZE / GRID_DIVISIONS;
const PREVIEW_SCROLL_MPS = 2.5;

export interface ViewerSceneController {
  setCameraPreset(preset: CameraPreset): void;
  getCameraPreset(): CameraPreset;
  renderPreview(elapsedSec: number): void;
  renderLoaded(primary: SampledPose | null, ghost: SampledPose | null, options?: LoadedRenderOptions): void;
  isContextLost(): boolean;
  dispose(): void;
}

const INIT_FAILED_MSG =
  'WebGL を初期化できませんでした。対応ブラウザまたはハードウェアアクセラレーション設定をご確認ください。';

export function createViewerScene(options: {
  readonly container: HTMLElement;
  readonly onInitFailed: (message: string) => void;
  readonly onContextLostChange: (lost: boolean) => void;
}): ViewerSceneController | null {
  const { container, onInitFailed, onContextLostChange } = options;
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  } catch {
    onInitFailed(INIT_FAILED_MSG);
    return null;
  }

  const width = Math.max(container.clientWidth, 1);
  const height = Math.max(container.clientHeight, 1);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(0x0b0e11, 1);
  renderer.setSize(width, height);
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x0b0e11, 6, 16);
  const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 100);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = false;
  controls.enablePan = false;
  controls.minDistance = 1.4;
  controls.maxDistance = 10.5;
  controls.maxPolarAngle = Math.PI * 0.49;

  let activePreset: CameraPreset = 'rear';
  let contextLost = false;
  const handleControlsChange = (): void => {
    if (!contextLost) renderer.render(scene, camera);
  };
  const applyCamera = (preset: CameraPreset): void => {
    const { position: p, target: t } = CAMERA_PRESET_VIEWS[preset];
    camera.position.set(p[0], p[1], p[2]);
    controls.target.set(t[0], t[1], t[2]);
    controls.update();
  };
  applyCamera(activePreset);
  controls.addEventListener('change', handleControlsChange);

  const keyLight = new THREE.DirectionalLight(0xffffff, 1.15);
  keyLight.position.set(3, 5, 4);
  const rimLight = new THREE.DirectionalLight(0x22d3ee, 0.7);
  rimLight.position.set(-4, 2, -3);
  const grid = new THREE.GridHelper(GRID_SIZE, GRID_DIVISIONS, 0x30363d, 0x1c222a);
  const primaryRig = createRiderRig({ color: 0x22d3ee, opacity: 0.95, wireframe: false });
  const ghostRig = createRiderRig({ color: 0xf59e0b, opacity: 0.38, wireframe: true });
  scene.add(new THREE.AmbientLight(0xffffff, 0.65), keyLight, rimLight, grid, primaryRig.root, ghostRig.root);

  const applyGridScroll = (distanceM: number): void => {
    const safeD = Number.isFinite(distanceM) ? distanceM : 0;
    grid.position.z = ((safeD % GRID_CELL_SIZE) + GRID_CELL_SIZE) % GRID_CELL_SIZE;
  };

  let lastRender: (() => void) | null = null;
  const renderFrame = (apply: () => void): void => {
    lastRender = () => { if (!contextLost) { apply(); renderer.render(scene, camera); } };
    lastRender();
  };
  const handleResize = (): void => {
    const w = Math.max(container.clientWidth, 1);
    const h = Math.max(container.clientHeight, 1);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
    lastRender?.();
  };
  const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(handleResize) : null;
  resizeObserver?.observe(container);
  window.addEventListener('resize', handleResize);
  const handleContextLost = (e: Event): void => { e.preventDefault(); contextLost = true; onContextLostChange(true); };
  const handleContextRestored = (): void => { contextLost = false; onContextLostChange(false); lastRender?.(); };
  renderer.domElement.addEventListener('webglcontextlost', handleContextLost);
  renderer.domElement.addEventListener('webglcontextrestored', handleContextRestored);

  return {
    setCameraPreset(preset) { activePreset = preset; applyCamera(preset); lastRender?.(); },
    getCameraPreset: () => activePreset,
    renderPreview: (elapsedSec) => renderFrame(() => {
      applyGridScroll(elapsedSec * PREVIEW_SCROLL_MPS);
      applyPreviewPose(primaryRig, ghostRig, elapsedSec);
    }),
    renderLoaded: (p, g, renderOpts) => renderFrame(() => {
      applyGridScroll(renderOpts?.groundDistanceM ?? p?.distanceM ?? g?.distanceM ?? 0);
      applyLoadedFramePose(primaryRig, p, { adjust: renderOpts?.primaryAdjust, neutralOffset: renderOpts?.primaryNeutral });
      applyLoadedFramePose(ghostRig, g, { adjust: renderOpts?.ghostAdjust, neutralOffset: renderOpts?.ghostNeutral });
    }),
    isContextLost: () => contextLost,
    dispose(): void {
      resizeObserver?.disconnect();
      window.removeEventListener('resize', handleResize);
      controls.removeEventListener('change', handleControlsChange);
      controls.dispose();
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored);
      disposeRiderRig(primaryRig);
      disposeRiderRig(ghostRig);
      grid.dispose();
      renderer.dispose();
    },
  };
}
