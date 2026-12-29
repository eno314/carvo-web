import type { CameraPreset, LoadedRun, PlaybackSpeed, RunSlot, SampledPose } from '../core/types';

export interface ViewerUiSnapshot {
  readonly mode: 'preview' | 'loaded';
  readonly isPlaying: boolean;
  readonly speed: PlaybackSpeed;
  readonly currentTimeMs: number;
  readonly durationMs: number;
  readonly cameraPreset: CameraPreset;
  readonly primary: LoadedRun | null;
  readonly ghost: LoadedRun | null;
  readonly primaryPose: SampledPose | null;
  readonly ghostPose: SampledPose | null;
  readonly warnings: readonly string[];
}

export interface ViewerUiCallbacks {
  onFilesDropped(files: readonly File[], targetSlot: RunSlot | 'auto'): void;
  onClearSlot(slot: RunSlot): void;
  onResetToPreview(): void;
  onTogglePlay(): void;
  onChangeSpeed(speed: PlaybackSpeed): void;
  onSeek(timeMs: number): void;
  onSelectCamera(preset: CameraPreset): void;
}

export interface ViewerUiController {
  renderState(view: ViewerUiSnapshot): void;
  setStatus(message: string): void;
  showError(message: string | null): void;
  dispose(): void;
}

const CAL_LABELS: Record<LoadedRun['calibrationSource'], string> = {
  summary_quaternion: '基準: summary',
  first_sample_quaternion: '基準: 先頭姿勢',
  gravity_fallback: '基準: 重力(方位なし)',
};

const byId = <T extends HTMLElement = HTMLElement>(id: string): T | null => document.getElementById(id) as T | null;
const formatTime = (ms: number): string => {
  const tenths = Math.round(Math.max(0, ms) / 100);
  return `${Math.floor(tenths / 600)}:${((tenths % 600) / 10).toFixed(1).padStart(4, '0')}`;
};
const formatRunMeta = (run: LoadedRun): string =>
  `${run.label} (${formatTime(run.durationMs)} / ${run.mountPosition} / ${CAL_LABELS[run.calibrationSource]})`;
const formatPose = (name: string, pose: SampledPose | null): string | null =>
  pose ? `${name}: ${pose.totalG.toFixed(2)}G / ${pose.rollDeg >= 0 ? '+' : ''}${pose.rollDeg.toFixed(1)}°` : null;

export function bindViewerUi(callbacks: ViewerUiCallbacks): ViewerUiController {
  const mainEl = byId('main');
  const statusEl = byId('webgl-status');
  const modePill = byId('mode-pill');
  const panelBody = byId('panel-body');
  const collapseBtn = byId<HTMLButtonElement>('btn-collapse');
  const primarySlotEl = byId('slot-primary');
  const ghostSlotEl = byId('slot-ghost');
  const primaryMeta = byId('primary-meta');
  const ghostMeta = byId('ghost-meta');
  const primaryEnded = byId('primary-ended');
  const ghostEnded = byId('ghost-ended');
  const primaryInput = byId<HTMLInputElement>('input-primary');
  const ghostInput = byId<HTMLInputElement>('input-ghost');
  const clearPrimary = byId<HTMLButtonElement>('clear-primary');
  const clearGhost = byId<HTMLButtonElement>('clear-ghost');
  const resetBtn = byId<HTMLButtonElement>('btn-reset-preview');
  const errorEl = byId('viewer-error');
  const warnEl = byId('viewer-warnings');
  const playbackEl = byId('playback-controls');
  const playBtn = byId<HTMLButtonElement>('btn-play-toggle');
  const seekBar = byId<HTMLInputElement>('seek-bar');
  const timeEl = byId('time-readout');
  const poseEl = byId('pose-readout');
  const cameraBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-camera]'));
  const speedBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-speed]'));

  let lastDurationMs = 0, lastStatusText = '', lastWarningsKey = '';
  const cleanups: (() => void)[] = [];
  const on = <K extends keyof HTMLElementEventMap>(el: HTMLElement | null, type: K, fn: (e: HTMLElementEventMap[K]) => void): void => {
    if (!el) return;
    el.addEventListener(type, fn);
    cleanups.push(() => el.removeEventListener(type, fn));
  };

  const bindDrop = (el: HTMLElement | null, slot: RunSlot | 'auto'): void => {
    on(el, 'dragover', (e) => { e.preventDefault(); if (slot !== 'auto') e.stopPropagation(); el?.classList.add('is-dragover'); });
    on(el, 'dragleave', (e) => { if (e.currentTarget === el && !el?.contains(e.relatedTarget as Node | null)) el?.classList.remove('is-dragover'); });
    on(el, 'drop', (e) => {
      e.preventDefault();
      if (slot !== 'auto') e.stopPropagation();
      mainEl?.classList.remove('is-dragover');
      primarySlotEl?.classList.remove('is-dragover');
      ghostSlotEl?.classList.remove('is-dragover');
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length > 0) callbacks.onFilesDropped(files, slot);
    });
  };
  bindDrop(mainEl, 'auto');
  bindDrop(primarySlotEl, 'primary');
  bindDrop(ghostSlotEl, 'ghost');

  for (const [input, slot] of [[primaryInput, 'primary'], [ghostInput, 'ghost']] as const) {
    on(input, 'change', () => {
      const files = Array.from(input?.files ?? []);
      if (files.length > 0) callbacks.onFilesDropped(files, slot);
      if (input) input.value = '';
    });
  }
  on(clearPrimary, 'click', () => callbacks.onClearSlot('primary'));
  on(clearGhost, 'click', () => callbacks.onClearSlot('ghost'));
  on(resetBtn, 'click', () => callbacks.onResetToPreview());
  on(playBtn, 'click', () => callbacks.onTogglePlay());
  on(seekBar, 'input', () => callbacks.onSeek((Number(seekBar?.value ?? '0') / 1000) * lastDurationMs));
  for (const btn of cameraBtns) on(btn, 'click', () => callbacks.onSelectCamera(btn.dataset.camera as CameraPreset));
  for (const btn of speedBtns) on(btn, 'click', () => callbacks.onChangeSpeed(Number(btn.dataset.speed) as PlaybackSpeed));
  on(collapseBtn, 'click', () => {
    if (!panelBody || !collapseBtn) return;
    panelBody.hidden = !panelBody.hidden;
    collapseBtn.setAttribute('aria-expanded', String(!panelBody.hidden));
    collapseBtn.textContent = panelBody.hidden ? '開く' : '折りたたむ';
  });

  return {
    renderState(v): void {
      lastDurationMs = v.durationMs;
      const loaded = v.mode === 'loaded';
      if (modePill) modePill.textContent = loaded ? '比較再生モード' : 'プレビュー';
      if (primaryMeta) primaryMeta.textContent = v.primary ? formatRunMeta(v.primary) : 'imu.csv (+ summary.json) / ai_bundle.json をドロップ';
      if (ghostMeta) ghostMeta.textContent = v.ghost ? formatRunMeta(v.ghost) : '2 本目をドロップまたは選択（任意）';
      if (clearPrimary) clearPrimary.hidden = v.primary === null;
      if (clearGhost) clearGhost.hidden = v.ghost === null;
      if (primaryEnded) primaryEnded.hidden = !(loaded && v.primaryPose?.ended);
      if (ghostEnded) ghostEnded.hidden = !(loaded && v.ghostPose?.ended);
      if (resetBtn) resetBtn.hidden = !loaded;
      if (playbackEl) playbackEl.hidden = !loaded;
      if (playBtn) playBtn.textContent = v.isPlaying ? '一時停止' : '再生';
      if (seekBar) seekBar.value = v.durationMs > 0 ? String(Math.round((v.currentTimeMs / v.durationMs) * 1000)) : '0';
      if (timeEl) timeEl.textContent = `${formatTime(v.currentTimeMs)} / ${formatTime(v.durationMs)}`;
      if (poseEl) poseEl.textContent = [formatPose('Primary', v.primaryPose), formatPose('Ghost', v.ghostPose)].filter((s): s is string => s !== null).join('  |  ');
      for (const btn of cameraBtns) btn.setAttribute('aria-pressed', String(btn.dataset.camera === v.cameraPreset));
      for (const btn of speedBtns) btn.setAttribute('aria-pressed', String(Number(btn.dataset.speed) === v.speed));
      const warnKey = v.warnings.join('\n');
      if (warnEl && warnKey !== lastWarningsKey) {
        lastWarningsKey = warnKey;
        warnEl.hidden = v.warnings.length === 0;
        warnEl.replaceChildren(...v.warnings.map((w) => { const li = document.createElement('li'); li.textContent = w; return li; }));
      }
    },
    setStatus(msg): void { if (statusEl && msg !== lastStatusText) { lastStatusText = msg; statusEl.textContent = msg; } },
    showError(msg): void { if (errorEl) { errorEl.hidden = msg === null; errorEl.textContent = msg ?? ''; } },
    dispose(): void { for (const fn of cleanups) fn(); },
  };
}
