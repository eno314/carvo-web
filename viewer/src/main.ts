import { parseGpsCsv } from './core/gps';
import { buildLoadedRun } from './core/loadFilter';
import { MAX_FILE_BYTES, pairSessionFiles, parseAiBundleJson, parseImuCsv, parseSummaryJson } from './core/parser';
import {
  advancePlaybackState, computeTimelineDurationMs, createInitialPlaybackState,
  sampleRunAtTime, seekPlaybackState, setPlaybackSpeed, togglePlayback, type PlaybackState,
} from './core/playback';
import type { GpsRawPoint, LoadedRun, ParseResult, RunSlot, SlotViewAdjust } from './core/types';
import { DEFAULT_SLOT_VIEW_ADJUST } from './core/viewAdjust';
import { createViewerScene } from './scene/viewerScene';
import { bindViewerUi } from './ui/controls';
import { createMinimap } from './ui/minimap';
import { createWaveform } from './ui/waveform';
import './style.css';

const STATUS_ANIMATING = 'プレビューアニメーション表示中（WebGL）';
const STATUS_LOADED_PLAYING = '比較データを再生中（ブラウザ内ローカル処理）';
const STATUS_LOADED_PAUSED = '一時停止中（波形・ミニマップ・ドラッグ視点に対応）';
const STATUS_REDUCED_MOTION = 'プレビュー表示中（モーション軽減設定により静止表示）';
const STATUS_CONTEXT_LOST = 'WebGL コンテキストが一時中断されました。復帰を待機しています。';
const clampDeg = (deg: number): number => Math.max(-180, Math.min(180, Math.round(deg)));

function showFallback(container: HTMLElement, statusEl: HTMLElement | null, message: string): void {
  const fallback = document.createElement('div');
  fallback.className = 'canvas-fallback';
  fallback.textContent = message;
  container.replaceChildren(fallback);
  if (statusEl) {
    statusEl.textContent = message;
  }
}

async function loadPairedRun(primaryFile: File, summaryFile: File | null, gpsFile: File | null, baseWarnings: readonly string[]): Promise<ParseResult<LoadedRun>> {
  if (primaryFile.size > MAX_FILE_BYTES || (summaryFile && summaryFile.size > MAX_FILE_BYTES) || (gpsFile && gpsFile.size > MAX_FILE_BYTES)) {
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
      gpsPoints: bundleRes.value.downsampledGps, imuBaseElapsedMs: bundleRes.value.baseElapsedMs,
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
  let gpsPoints: readonly GpsRawPoint[] | undefined;
  if (gpsFile) {
    const gpsRes = parseGpsCsv(await gpsFile.text());
    if (!gpsRes.ok) return gpsRes;
    gpsPoints = gpsRes.value;
    warnings.push(...gpsRes.warnings);
  }
  return buildLoadedRun({
    label: primaryFile.name, sourceKind: 'imu_csv', samples: csvRes.value.samples, metadata,
    estimatedSampleRateHz: csvRes.value.estimatedSampleRateHz, totalSourceRows: csvRes.value.totalDataRows, baseWarnings: warnings,
    gpsPoints, imuBaseElapsedMs: csvRes.value.baseElapsedMs,
  });
}

function initViewer(): void {
  const container = document.getElementById('canvas-container');
  const statusEl = document.getElementById('webgl-status');
  if (!container) return;

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const mobileQuery = window.matchMedia('(max-width: 768px)');
  let rafId: number | null = null;
  let elapsedSec = 0.75;
  let lastFrameMs: number | null = null;
  let loadSeq = 0;
  let primaryRun: LoadedRun | null = null;
  let ghostRun: LoadedRun | null = null;
  let primaryAdjust: SlotViewAdjust = { ...DEFAULT_SLOT_VIEW_ADJUST };
  let ghostAdjust: SlotViewAdjust = { ...DEFAULT_SLOT_VIEW_ADJUST };
  let playback: PlaybackState = createInitialPlaybackState();

  let syncPlayback = (): void => {};
  const scene = createViewerScene({
    container,
    onInitFailed: (message) => showFallback(container, statusEl, message),
    onContextLostChange: () => syncPlayback(),
  });
  if (!scene) return;

  const seekTo = (timeMs: number): void => { if (playback.mode === 'loaded') { playback = seekPlaybackState(playback, timeMs); renderCurrent(); } };
  const minimapCard = document.getElementById('minimap-card'), minimapCanvas = document.getElementById('minimap-canvas') as HTMLCanvasElement | null;
  const minimap = minimapCard && minimapCanvas ? createMinimap({ container: minimapCard, canvas: minimapCanvas, noteEl: document.getElementById('minimap-note'), onSeek: seekTo }) : null;
  const waveformWrap = document.getElementById('waveform-wrap'), waveformCanvas = document.getElementById('waveform-canvas') as HTMLCanvasElement | null;
  const waveform = waveformWrap && waveformCanvas ? createWaveform({ container: waveformWrap, canvas: waveformCanvas, onSeek: seekTo }) : null;

  const renderCurrent = (): void => {
    const pPose = playback.mode === 'loaded' && primaryRun ? sampleRunAtTime(primaryRun, playback.currentTimeMs) : null;
    const gPose = playback.mode === 'loaded' && ghostRun ? sampleRunAtTime(ghostRun, playback.currentTimeMs) : null;
    ui.renderState({
      mode: playback.mode, isPlaying: playback.isPlaying, speed: playback.speed,
      currentTimeMs: playback.currentTimeMs, durationMs: playback.durationMs, cameraPreset: scene.getCameraPreset(),
      primary: primaryRun, ghost: ghostRun, primaryPose: pPose, ghostPose: gPose, primaryAdjust, ghostAdjust,
      warnings: [...(primaryRun?.warnings ?? []), ...(ghostRun?.warnings ?? [])],
    });
    if (playback.mode === 'loaded') {
      scene.renderLoaded(pPose, gPose, {
        primaryAdjust, ghostAdjust, primaryNeutral: primaryRun?.neutralOffset ?? null, ghostNeutral: ghostRun?.neutralOffset ?? null,
        groundDistanceM: pPose?.distanceM ?? gPose?.distanceM ?? 0,
      });
      minimap?.renderAtTime(playback.currentTimeMs, primaryRun, ghostRun);
      waveform?.renderAtTime(playback.currentTimeMs, playback.durationMs);
    } else scene.renderPreview(elapsedSec);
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
    minimap?.setRuns(primaryRun, ghostRun);
    waveform?.setRuns(primaryRun, ghostRun, playback.durationMs);
    syncPlayback();
  };

  const resetAdj = (cur: SlotViewAdjust): SlotViewAdjust => ({ ...DEFAULT_SLOT_VIEW_ADJUST, stance: cur.stance });
  const ui = bindViewerUi({
    onFilesDropped: (files, targetSlot) => {
      const seq = ++loadSeq;
      ui.showError(null);
      const pairedRes = pairSessionFiles(files, targetSlot === 'auto' ? primaryRun !== null : false, { allowGps: true });
      if (!pairedRes.ok) { ui.showError(pairedRes.error); return; }
      if (targetSlot !== 'auto' && pairedRes.value.length > 1) { ui.showError('個別スロットには 1 ラン分のファイルのみ投入してください。'); return; }
      void Promise.all(pairedRes.value.map(async (item, i) => ({
        slot: targetSlot === 'auto' ? item.slot : targetSlot,
        res: await loadPairedRun(item.primaryFile, item.summaryFile, item.gpsFile ?? null, i === 0 ? pairedRes.warnings : []),
      })))
        .then((results) => {
          if (seq !== loadSeq) return;
          const err = results.find((r): r is { slot: RunSlot; res: { ok: false; error: string } } => !r.res.ok);
          if (err) { ui.showError(err.res.error); return; }
          for (const { slot, res } of results) if (res.ok) {
            if (slot === 'primary') { primaryRun = res.value; primaryAdjust = resetAdj(primaryAdjust); }
            else { ghostRun = res.value; ghostAdjust = resetAdj(ghostAdjust); }
          }
          if (mobileQuery.matches) ui.setCollapsed(true);
          refreshTimeline(true);
        })
        .catch(() => { if (seq === loadSeq) ui.showError('ファイルの読み込み中にエラーが発生しました。'); });
    },
    onClearSlot: (slot: RunSlot) => { loadSeq++; if (slot === 'primary') { primaryRun = null; primaryAdjust = resetAdj(primaryAdjust); } else { ghostRun = null; ghostAdjust = resetAdj(ghostAdjust); } ui.showError(null); refreshTimeline(false); },
    onResetToPreview: () => { loadSeq++; primaryRun = null; ghostRun = null; primaryAdjust = { ...DEFAULT_SLOT_VIEW_ADJUST }; ghostAdjust = { ...DEFAULT_SLOT_VIEW_ADJUST }; ui.showError(null); refreshTimeline(true); },
    onTogglePlay: () => { if (playback.mode === 'loaded') { playback = togglePlayback(playback); syncPlayback(); } },
    onChangeSpeed: (speed) => { playback = setPlaybackSpeed(playback, speed); renderCurrent(); },
    onSeek: seekTo,
    onJumpToRidingStart: () => seekTo(primaryRun?.ridingStartMs ?? ghostRun?.ridingStartMs ?? 0),
    onSelectCamera: (preset) => { scene.setCameraPreset(preset); renderCurrent(); },
    onAdjustSlot: (slot, patch) => {
      const merge = (cur: SlotViewAdjust): SlotViewAdjust => ({ ...cur, ...patch, mountYawOffsetDeg: patch.mountYawOffsetDeg !== undefined ? clampDeg(patch.mountYawOffsetDeg) : cur.mountYawOffsetDeg });
      if (slot === 'primary') primaryAdjust = merge(primaryAdjust); else ghostAdjust = merge(ghostAdjust);
      renderCurrent();
    },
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
    minimap?.dispose();
    waveform?.dispose();
    ui.dispose();
    scene.dispose();
  };
  window.addEventListener('pagehide', cleanup, { once: true });

  syncPlayback();
}

initViewer();
