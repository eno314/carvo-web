import * as THREE from 'three';
import './style.css';

interface CarvoPreviewRig {
  root: THREE.Group;
  waistPlate: THREE.Mesh;
  loadRing: THREE.Mesh;
}

const STATUS_ANIMATING = 'プレビューアニメーション表示中（WebGL）';
const STATUS_REDUCED_MOTION = 'プレビュー表示中（モーション軽減設定により静止表示）';
const STATUS_CONTEXT_LOST = 'WebGL コンテキストが一時中断されました。復帰を待機しています。';
const STATUS_INIT_FAILED =
  'WebGL を初期化できませんでした。対応ブラウザまたはハードウェアアクセラレーション設定をご確認ください。';

function createRiderRig(color: number, opacity: number, wireframe: boolean): CarvoPreviewRig {
  const root = new THREE.Group();

  // Stylized board deck (oriented along Z = nose/tail)
  const boardGeo = new THREE.BoxGeometry(0.42, 0.04, 1.55);
  const boardMat = new THREE.MeshStandardMaterial({
    color,
    roughness: 0.4,
    metalness: 0.2,
    transparent: opacity < 1,
    opacity,
    wireframe,
  });
  const board = new THREE.Mesh(boardGeo, boardMat);
  board.position.y = 0.04;
  root.add(board);

  // Subtle nose marker cone
  const noseGeo = new THREE.ConeGeometry(0.12, 0.22, 4);
  noseGeo.rotateX(-Math.PI / 2);
  const noseMat = new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: 0.3,
    transparent: opacity < 1,
    opacity,
    wireframe,
  });
  const nose = new THREE.Mesh(noseGeo, noseMat);
  nose.position.set(0, 0.08, -0.82);
  root.add(nose);

  // Waist plate representing the 1-point hip/waist IMU sensor position
  const waistGeo = new THREE.BoxGeometry(0.48, 0.08, 0.26);
  const waistMat = new THREE.MeshStandardMaterial({
    color,
    roughness: 0.3,
    metalness: 0.35,
    transparent: opacity < 1,
    opacity: Math.min(opacity + 0.1, 1),
    wireframe,
  });
  const waistPlate = new THREE.Mesh(waistGeo, waistMat);
  waistPlate.position.y = 0.92;
  root.add(waistPlate);

  // Center-of-mass link pillar between board and waist plate
  const pillarGeo = new THREE.CylinderGeometry(0.025, 0.025, 0.88, 12);
  const pillarMat = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: opacity * 0.65,
  });
  const pillar = new THREE.Mesh(pillarGeo, pillarMat);
  pillar.position.y = 0.48;
  root.add(pillar);

  // Load (G) ring on the ground plane
  const ringGeo = new THREE.RingGeometry(0.55, 0.66, 48);
  ringGeo.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({
    color,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: opacity * 0.5,
  });
  const loadRing = new THREE.Mesh(ringGeo, ringMat);
  loadRing.position.y = 0.01;
  root.add(loadRing);

  return { root, waistPlate, loadRing };
}

function applyPreviewPose(primaryRig: CarvoPreviewRig, ghostRig: CarvoPreviewRig, t: number): void {
  // Gentle carving bank preview for primary run
  const primaryBank = Math.sin(t * 1.15) * 0.42;
  const primaryLoad = 0.85 + Math.abs(Math.sin(t * 1.15)) * 0.45;
  primaryRig.root.rotation.z = primaryBank;
  primaryRig.root.position.y = -Math.abs(Math.sin(t * 1.15)) * 0.06;
  primaryRig.waistPlate.rotation.y = Math.sin(t * 1.15 - 0.25) * 0.28;
  primaryRig.loadRing.scale.setScalar(primaryLoad);

  // Phase-shifted ghost comparison preview
  const ghostBank = Math.sin(t * 1.15 - 0.45) * 0.36;
  const ghostLoad = 0.85 + Math.abs(Math.sin(t * 1.15 - 0.45)) * 0.35;
  ghostRig.root.rotation.z = ghostBank;
  ghostRig.root.position.y = -Math.abs(Math.sin(t * 1.15 - 0.45)) * 0.04;
  ghostRig.waistPlate.rotation.y = Math.sin(t * 1.15 - 0.7) * 0.2;
  ghostRig.loadRing.scale.setScalar(ghostLoad);
}

function showFallback(container: HTMLElement, statusEl: HTMLElement | null, message: string): void {
  const fallback = document.createElement('div');
  fallback.className = 'canvas-fallback';
  fallback.textContent = message;
  container.replaceChildren(fallback);
  if (statusEl) {
    statusEl.textContent = message;
  }
}

function initViewer(): void {
  const container = document.getElementById('canvas-container');
  const statusEl = document.getElementById('webgl-status');
  if (!container) return;

  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  } catch {
    showFallback(container, statusEl, STATUS_INIT_FAILED);
    return;
  }

  const initialWidth = Math.max(container.clientWidth, 1);
  const initialHeight = Math.max(container.clientHeight, 1);

  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(0x0b0e11, 1);
  renderer.setSize(initialWidth, initialHeight);
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x0b0e11, 6, 16);

  const camera = new THREE.PerspectiveCamera(45, initialWidth / initialHeight, 0.1, 100);
  camera.position.set(2.3, 1.9, 3.3);
  camera.lookAt(0, 0.55, 0);

  const ambient = new THREE.AmbientLight(0xffffff, 0.65);
  scene.add(ambient);

  const keyLight = new THREE.DirectionalLight(0xffffff, 1.15);
  keyLight.position.set(3, 5, 4);
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0x22d3ee, 0.7);
  rimLight.position.set(-4, 2, -3);
  scene.add(rimLight);

  const grid = new THREE.GridHelper(10, 20, 0x30363d, 0x1c222a);
  scene.add(grid);

  const primaryRig = createRiderRig(0x22d3ee, 0.95, false);
  const ghostRig = createRiderRig(0xf59e0b, 0.38, true);
  scene.add(primaryRig.root);
  scene.add(ghostRig.root);

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let rafId: number | null = null;
  let elapsedSec = 0.75;
  let lastFrameMs: number | null = null;
  let contextLost = false;

  const setStatus = (message: string): void => {
    if (statusEl) {
      statusEl.textContent = message;
    }
  };

  const renderStaticFrame = (): void => {
    if (contextLost) return;
    applyPreviewPose(primaryRig, ghostRig, elapsedSec);
    renderer.render(scene, camera);
  };

  const stopLoop = (): void => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    lastFrameMs = null;
  };

  const step = (nowMs: number): void => {
    if (contextLost || document.hidden || reducedMotionQuery.matches) {
      stopLoop();
      return;
    }
    if (lastFrameMs !== null) {
      elapsedSec += Math.min((nowMs - lastFrameMs) / 1000, 0.1);
    }
    lastFrameMs = nowMs;
    applyPreviewPose(primaryRig, ghostRig, elapsedSec);
    renderer.render(scene, camera);
    rafId = window.requestAnimationFrame(step);
  };

  const syncPlayback = (): void => {
    if (contextLost) {
      stopLoop();
      setStatus(STATUS_CONTEXT_LOST);
      return;
    }
    if (reducedMotionQuery.matches) {
      stopLoop();
      renderStaticFrame();
      setStatus(STATUS_REDUCED_MOTION);
      return;
    }
    setStatus(STATUS_ANIMATING);
    if (document.hidden) {
      stopLoop();
      return;
    }
    if (rafId === null) {
      rafId = window.requestAnimationFrame(step);
    }
  };

  const handleResize = (): void => {
    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height);
    if (reducedMotionQuery.matches || document.hidden) {
      renderStaticFrame();
    }
  };

  const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(handleResize) : null;
  resizeObserver?.observe(container);
  window.addEventListener('resize', handleResize);
  document.addEventListener('visibilitychange', syncPlayback);
  reducedMotionQuery.addEventListener('change', syncPlayback);

  const handleContextLost = (event: Event): void => {
    event.preventDefault();
    contextLost = true;
    syncPlayback();
  };
  const handleContextRestored = (): void => {
    contextLost = false;
    syncPlayback();
  };
  renderer.domElement.addEventListener('webglcontextlost', handleContextLost);
  renderer.domElement.addEventListener('webglcontextrestored', handleContextRestored);

  const cleanup = (): void => {
    stopLoop();
    resizeObserver?.disconnect();
    window.removeEventListener('resize', handleResize);
    document.removeEventListener('visibilitychange', syncPlayback);
    reducedMotionQuery.removeEventListener('change', syncPlayback);
    renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
    renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored);
    renderer.dispose();
  };
  window.addEventListener('pagehide', cleanup, { once: true });

  syncPlayback();
}

initViewer();
