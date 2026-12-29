import { buildLoadedRun } from './core/loadFilter';
import { MAX_FILE_BYTES, pairDroppedFiles, parseAiBundleJson, parseImuCsv, parseSummaryJson } from './core/parser';
import {
  advancePlaybackState, computeTimelineDurationMs, createInitialPlaybackState,
  sampleRunAtTime, seekPlaybackState, setPlaybackSpeed, togglePlayback, type PlaybackState,
} from './core/playback';
import type { LoadedRun, ParseResult, RunSlot } from './core/types';
import { createViewerScene } from './scene/viewerScene';
import { bindViewerUi } from './ui/controls';
import './style.css';

const STATUS_ANIMATING = 'プレビューアニメーション表示中（WebGL）';
const STATUS_LOADED_PLAYING = '比較データを再生中（ブラウザ内ローカル処理）';
const STATUS_LOADED_PAUSED = '一時停止中（シークバー・視点切替に対応）';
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

async function loadPairedRun(primaryFile: File, summaryFile: File | null, baseWarnings: readonly string[]): Promise<ParseResult<LoadedRun>> {
  if (primaryFile.size > MAX_FILE_BYTES || (summaryFile && summaryFile.size > MAX_FILE_BYTES)) {
    return { ok: false, error: 'ファイルサイズが上限（50 MB）を超えています。' };
  }
  const primaryText = await primaryFile.text();
  if (primaryFile.name.toLowerCase().endsWith('.json')) {
    const bundleRes = parseAiBundleJson(primaryText);
    if (!bundleRes.ok) return bundleRes;
    const s = bundleRes.value.samples;
    const spanSec = s.length >= 2 ? (s[s.length - 1].elapsedMs - s[0].elapsedMs) / 1000 : 0;
    return buildLoadedRun({
      label: primaryFile.name, sourceKind: 'ai_bundle', samples: s, metadata: bundleRes.value.metadata,
      estimatedSampleRateHz: spanSec > 0 ? (s.length - 1) / spanSec : null, baseWarnings: [...baseWarnings, ...bundleRes.warnings],
    });
  }
  const csvRes = parseImuCsv(primaryText);
  if (!csvRes.ok) return csvRes;
  const warnings = [...baseWarnings, ...csvRes.warnings];
  let metadata = null;
  if (summaryFile) {
    const sumRes = parseSummaryJson(await summaryFile.text());
    if (!sumRes.ok) return sumRes;
    metadata = sumRes.value;
    warnings.push(...sumRes.warnings);
  }
  return buildLoadedRun({
    label: primaryFile.name, sourceKind: 'imu_csv', samples: csvRes.value.samples, metadata,
    estimatedSampleRateHz: csvRes.value.estimatedSampleRateHz, totalSourceRows: csvRes.value.totalDataRows, baseWarnings: warnings,
  });
}

function initViewer(): void {
  const container = document.getElementById('canvas-container');
  const statusEl = document.getElementById('webgl-status');
  if (!container) return;

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let rafId: number | null = null;
  let elapsedSec = 0.75;
  let lastFrameMs: number | null = null;
  let loadSeq = 0;
  let primaryRun: LoadedRun | null = null;
  let ghostRun: LoadedRun | null = null;
  let playback: PlaybackState = createInitialPlaybackState();

  let syncPlayback = (): void => {};
  const scene = createViewerScene({
    container,
    onInitFailed: (message) => showFallback(container, statusEl, message),
    onContextLostChange: () => syncPlayback(),
  });
  if (!scene) return;

  const renderCurrent = (): void => {
    const pPose = playback.mode === 'loaded' && primaryRun ? sampleRunAtTime(primaryRun, playback.currentTimeMs) : null;
    const gPose = playback.mode === 'loaded' && ghostRun ? sampleRunAtTime(ghostRun, playback.currentTimeMs) : null;
    if (playback.mode === 'loaded') scene.renderLoaded(pPose, gPose);
    else scene.renderPreview(elapsedSec);
    ui.renderState({
      mode: playback.mode, isPlaying: playback.isPlaying, speed: playback.speed,
      currentTimeMs: playback.currentTimeMs, durationMs: playback.durationMs, cameraPreset: scene.getCameraPreset(),
      primary: primaryRun, ghost: ghostRun, primaryPose: pPose, ghostPose: gPose,
      warnings: [...(primaryRun?.warnings ?? []), ...(ghostRun?.warnings ?? [])],
    });
  };

  const refreshTimeline = (resetTime: boolean): void => {
    const durationMs = computeTimelineDurationMs(primaryRun, ghostRun);
    playback = primaryRun || ghostRun
      ? {
          mode: 'loaded',
          isPlaying: playback.mode === 'loaded' ? playback.isPlaying : !reducedMotionQuery.matches,
          speed: playback.speed,
          currentTimeMs: resetTime ? 0 : Math.min(playback.currentTimeMs, durationMs),
          durationMs,
        }
      : createInitialPlaybackState();
    syncPlayback();
  };

  const ui = bindViewerUi({
    onFilesDropped: (files, targetSlot) => {
      const seq = ++loadSeq;
      ui.showError(null);
      const pairedRes = pairDroppedFiles(files, targetSlot === 'auto' ? primaryRun !== null : false);
      if (!pairedRes.ok) { ui.showError(pairedRes.error); return; }
      if (targetSlot !== 'auto' && pairedRes.value.length > 1) { ui.showError('個別スロットには 1 ラン分のファイルのみ投入してください。'); return; }
      void Promise.all(pairedRes.value.map(async (item, i) => ({
        slot: targetSlot === 'auto' ? item.slot : targetSlot,
        res: await loadPairedRun(item.primaryFile, item.summaryFile, i === 0 ? pairedRes.warnings : []),
      })))
        .then((results) => {
          if (seq !== loadSeq) return;
          const err = results.find((r): r is { slot: RunSlot; res: { ok: false; error: string } } => !r.res.ok);
          if (err) { ui.showError(err.res.error); return; }
          for (const { slot, res } of results) if (res.ok) { if (slot === 'primary') primaryRun = res.value; else ghostRun = res.value; }
          refreshTimeline(true);
        })
        .catch(() => { if (seq === loadSeq) ui.showError('ファイルの読み込み中にエラーが発生しました。'); });
    },
    onClearSlot: (slot: RunSlot) => { loadSeq++; if (slot === 'primary') primaryRun = null; else ghostRun = null; ui.showError(null); refreshTimeline(false); },
    onResetToPreview: () => { loadSeq++; primaryRun = null; ghostRun = null; ui.showError(null); refreshTimeline(true); },
    onTogglePlay: () => { if (playback.mode === 'loaded') { playback = togglePlayback(playback); syncPlayback(); } },
    onChangeSpeed: (speed) => { playback = setPlaybackSpeed(playback, speed); renderCurrent(); },
    onSeek: (timeMs) => { playback = seekPlaybackState(playback, timeMs); renderCurrent(); },
    onSelectCamera: (preset) => { scene.setCameraPreset(preset); renderCurrent(); },
  });

  const stopLoop = (): void => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    lastFrameMs = null;
  };

  const shouldAnimate = (): boolean =>
    !scene.isContextLost() && !document.hidden && (playback.mode === 'preview' ? !reducedMotionQuery.matches : playback.isPlaying);

  const step = (nowMs: number): void => {
    if (!shouldAnimate()) {
      stopLoop();
      return;
    }
    if (lastFrameMs !== null) {
      const dtSec = Math.min((nowMs - lastFrameMs) / 1000, 0.1);
      if (playback.mode === 'loaded') playback = advancePlaybackState(playback, dtSec);
      else elapsedSec += dtSec;
    }
    lastFrameMs = nowMs;
    renderCurrent();
    rafId = window.requestAnimationFrame(step);
  };

  syncPlayback = (): void => {
    if (scene.isContextLost()) {
      stopLoop();
      ui.setStatus(STATUS_CONTEXT_LOST);
      return;
    }
    ui.setStatus(
      playback.mode === 'preview'
        ? (reducedMotionQuery.matches ? STATUS_REDUCED_MOTION : STATUS_ANIMATING)
        : (playback.isPlaying ? STATUS_LOADED_PLAYING : STATUS_LOADED_PAUSED),
    );
    renderCurrent();
    if (!shouldAnimate()) {
      stopLoop();
      return;
    }
    if (rafId === null) {
      rafId = window.requestAnimationFrame(step);
    }
  };

  const handleReducedMotionChange = (): void => {
    if (reducedMotionQuery.matches && playback.mode === 'loaded' && playback.isPlaying) {
      playback = { ...playback, isPlaying: false };
    }
    syncPlayback();
  };

  document.addEventListener('visibilitychange', syncPlayback);
  reducedMotionQuery.addEventListener('change', handleReducedMotionChange);

  const cleanup = (): void => {
    loadSeq++;
    stopLoop();
    document.removeEventListener('visibilitychange', syncPlayback);
    reducedMotionQuery.removeEventListener('change', handleReducedMotionChange);
    ui.dispose();
    scene.dispose();
  };
  window.addEventListener('pagehide', cleanup, { once: true });

  syncPlayback();
}

initViewer();
