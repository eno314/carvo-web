import { createViewerScene } from './scene/viewerScene';
import './style.css';

const STATUS_ANIMATING = 'プレビューアニメーション表示中（WebGL）';
const STATUS_REDUCED_MOTION = 'プレビュー表示中（モーション軽減設定により静止表示）';
const STATUS_CONTEXT_LOST = 'WebGL コンテキストが一時中断されました。復帰を待機しています。';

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

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let rafId: number | null = null;
  let elapsedSec = 0.75;
  let lastFrameMs: number | null = null;

  const setStatus = (message: string): void => {
    if (statusEl) {
      statusEl.textContent = message;
    }
  };

  let syncPlayback = (): void => {};
  const scene = createViewerScene({
    container,
    onInitFailed: (message) => showFallback(container, statusEl, message),
    onContextLostChange: () => syncPlayback(),
  });
  if (!scene) return;

  const stopLoop = (): void => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    lastFrameMs = null;
  };

  const step = (nowMs: number): void => {
    if (scene.isContextLost() || document.hidden || reducedMotionQuery.matches) {
      stopLoop();
      return;
    }
    if (lastFrameMs !== null) {
      elapsedSec += Math.min((nowMs - lastFrameMs) / 1000, 0.1);
    }
    lastFrameMs = nowMs;
    scene.renderPreview(elapsedSec);
    rafId = window.requestAnimationFrame(step);
  };

  syncPlayback = (): void => {
    if (scene.isContextLost()) {
      stopLoop();
      setStatus(STATUS_CONTEXT_LOST);
      return;
    }
    if (reducedMotionQuery.matches) {
      stopLoop();
      scene.renderPreview(elapsedSec);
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

  document.addEventListener('visibilitychange', syncPlayback);
  reducedMotionQuery.addEventListener('change', syncPlayback);

  const cleanup = (): void => {
    stopLoop();
    document.removeEventListener('visibilitychange', syncPlayback);
    reducedMotionQuery.removeEventListener('change', syncPlayback);
    scene.dispose();
  };
  window.addEventListener('pagehide', cleanup, { once: true });

  syncPlayback();
}

initViewer();
