import type { CameraPreset, LoadedRun, PlaybackSpeed, RunSlot, SampledPose, SlotViewAdjust, Stance } from '../core/types';
import { DEFAULT_SLOT_VIEW_ADJUST } from '../core/viewAdjust';
import {
  computeSeekBarValue,
  formatNeutralOffsetBadge,
  formatPoseReadout,
  formatRunMeta,
  formatSpeedKmh,
  formatTime,
  parseCameraPreset,
  parsePlaybackSpeed,
  seekTimeFromBarValue,
} from '../core/viewFormat';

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
  readonly primaryAdjust: SlotViewAdjust;
  readonly ghostAdjust: SlotViewAdjust;
  readonly warnings: readonly string[];
}

export interface ViewerUiCallbacks {
  onFilesDropped(files: readonly File[], targetSlot: RunSlot | 'auto'): void;
  onClearSlot(slot: RunSlot): void;
  onResetToPreview(): void;
  onTogglePlay(): void;
  onChangeSpeed(speed: PlaybackSpeed): void;
  onSeek(timeMs: number): void;
  onJumpToRidingStart(): void;
  onSelectCamera(preset: CameraPreset): void;
  onAdjustSlot(slot: RunSlot, patch: Partial<SlotViewAdjust>): void;
}

export interface ViewerUiController {
  renderState(view: ViewerUiSnapshot): void;
  setCollapsed(collapsed: boolean): void;
  setStatus(message: string): void;
  showError(message: string | null): void;
  dispose(): void;
}

const byId = <T extends HTMLElement = HTMLElement>(id: string): T | null => document.getElementById(id) as T | null;
const asSlot = (raw: string | undefined): RunSlot | null => (raw === 'primary' || raw === 'ghost' ? raw : null);
const asStance = (raw: string | undefined): Stance | null => (raw === 'regular' || raw === 'goofy' ? raw : null);

export function bindViewerUi(callbacks: ViewerUiCallbacks): ViewerUiController {
  const mainEl = byId('main');
  const statusEl = byId('webgl-status');
  const modePill = byId('mode-pill');
  const panelBody = byId('panel-body');
  const collapseBtn = byId<HTMLButtonElement>('btn-collapse');
  const minimapBody = byId('minimap-body');
  const minimapCollapseBtn = byId<HTMLButtonElement>('btn-minimap-collapse');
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
  const jumpStartBtn = byId<HTMLButtonElement>('btn-jump-start');
  const seekBar = byId<HTMLInputElement>('seek-bar');
  const timeEl = byId('time-readout');
  const poseEl = byId('pose-readout');
  const cameraBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-camera]'));
  const speedBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-speed]'));
  const yawInputs = Array.from(document.querySelectorAll<HTMLInputElement>('input[data-adjust="yaw"]'));
  const flipBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-adjust="flip180"]'));
  const relYawBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-adjust="relYaw"]'));
  const neutralBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-adjust="neutral"]'));
  const stanceBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-stance]'));

  let lastDurationMs = 0, lastStatusText = '', lastWarningsKey = '';
  const lastAdjust: Record<RunSlot, SlotViewAdjust> = {
    primary: { ...DEFAULT_SLOT_VIEW_ADJUST },
    ghost: { ...DEFAULT_SLOT_VIEW_ADJUST },
  };
  const cleanups: (() => void)[] = [];
  const on = <K extends keyof HTMLElementEventMap>(el: HTMLElement | null, type: K, fn: (e: HTMLElementEventMap[K]) => void): void => {
    if (!el) return;
    el.addEventListener(type, fn);
    cleanups.push(() => el.removeEventListener(type, fn));
  };

  const setCollapsed = (collapsed: boolean): void => {
    if (!panelBody || !collapseBtn) return;
    panelBody.hidden = collapsed;
    collapseBtn.setAttribute('aria-expanded', String(!collapsed));
    collapseBtn.textContent = collapsed ? '開く' : '折りたたむ';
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
  on(jumpStartBtn, 'click', () => callbacks.onJumpToRidingStart());
  on(seekBar, 'input', () => callbacks.onSeek(seekTimeFromBarValue(seekBar?.value, lastDurationMs)));
  for (const btn of cameraBtns) on(btn, 'click', () => { const p = parseCameraPreset(btn.dataset.camera); if (p) callbacks.onSelectCamera(p); });
  for (const btn of speedBtns) on(btn, 'click', () => { const s = parsePlaybackSpeed(btn.dataset.speed); if (s !== null) callbacks.onChangeSpeed(s); });
  for (const input of yawInputs) on(input, 'input', () => { const s = asSlot(input.dataset.slot); const deg = Number(input.value); if (s && Number.isFinite(deg)) callbacks.onAdjustSlot(s, { mountYawOffsetDeg: deg }); });
  for (const btn of flipBtns) on(btn, 'click', () => { const s = asSlot(btn.dataset.slot); if (!s) return; const cur = lastAdjust[s].mountYawOffsetDeg; callbacks.onAdjustSlot(s, { mountYawOffsetDeg: cur > 0 ? cur - 180 : cur + 180 }); });
  for (const btn of stanceBtns) on(btn, 'click', () => { const s = asSlot(btn.dataset.slot), st = asStance(btn.dataset.stance); if (s && st) callbacks.onAdjustSlot(s, { stance: st }); });
  for (const btn of relYawBtns) on(btn, 'click', () => { const s = asSlot(btn.dataset.slot); if (s) callbacks.onAdjustSlot(s, { applyRelativeYaw: !lastAdjust[s].applyRelativeYaw }); });
  for (const btn of neutralBtns) on(btn, 'click', () => { const s = asSlot(btn.dataset.slot); if (s) callbacks.onAdjustSlot(s, { applyNeutralCorrection: !lastAdjust[s].applyNeutralCorrection }); });
  on(collapseBtn, 'click', () => { if (panelBody) setCollapsed(!panelBody.hidden); });
  on(minimapCollapseBtn, 'click', () => {
    if (!minimapBody || !minimapCollapseBtn) return;
    minimapBody.hidden = !minimapBody.hidden;
    minimapCollapseBtn.setAttribute('aria-expanded', String(!minimapBody.hidden));
    minimapCollapseBtn.textContent = minimapBody.hidden ? '表示' : '隠す';
  });

  const renderSlotAdjust = (slot: RunSlot, run: LoadedRun | null, adj: SlotViewAdjust): void => {
    lastAdjust[slot] = adj;
    const wrap = byId(`${slot}-adjust`);
    if (wrap) wrap.hidden = run === null;
    if (!run) return;
    const yawVal = byId(`${slot}-yaw-val`);
    if (yawVal) yawVal.textContent = `${adj.mountYawOffsetDeg > 0 ? '+' : ''}${adj.mountYawOffsetDeg}°`;
    for (const input of yawInputs) if (input.dataset.slot === slot) input.value = String(adj.mountYawOffsetDeg);
    const hint = byId(`${slot}-flip-hint`);
    if (hint) hint.hidden = !(run.suggestedFlip180 === true && adj.mountYawOffsetDeg === 0);
    for (const btn of stanceBtns) if (btn.dataset.slot === slot) btn.setAttribute('aria-pressed', String(btn.dataset.stance === adj.stance));
    for (const btn of relYawBtns) if (btn.dataset.slot === slot) {
      btn.disabled = run.hasWorldYaw === false;
      btn.setAttribute('aria-pressed', String(adj.applyRelativeYaw && run.hasWorldYaw !== false));
    }
    const hasNeutral = Boolean(run.neutralOffset);
    for (const btn of neutralBtns) if (btn.dataset.slot === slot) {
      btn.disabled = !hasNeutral;
      btn.setAttribute('aria-pressed', String(adj.applyNeutralCorrection && hasNeutral));
    }
    const badge = byId(`${slot}-neutral-badge`);
    if (badge) {
      const text = adj.applyNeutralCorrection ? formatNeutralOffsetBadge(run.neutralOffset) : '';
      badge.textContent = text;
      badge.hidden = text === '';
    }
  };

  return {
    setCollapsed,
    renderState(v): void {
      lastDurationMs = v.durationMs;
      const loaded = v.mode === 'loaded';
      if (modePill) modePill.textContent = loaded ? '比較再生モード' : 'プレビュー';
      if (primaryMeta) primaryMeta.textContent = v.primary ? formatRunMeta(v.primary) : 'imu.csv (+ summary.json / gps.csv) / ai_bundle.json をドロップ';
      if (ghostMeta) ghostMeta.textContent = v.ghost ? formatRunMeta(v.ghost) : '2 本目をドロップまたは選択（任意）';
      if (clearPrimary) clearPrimary.hidden = v.primary === null;
      if (clearGhost) clearGhost.hidden = v.ghost === null;
      if (primaryEnded) primaryEnded.hidden = !(loaded && v.primaryPose?.ended);
      if (ghostEnded) ghostEnded.hidden = !(loaded && v.ghostPose?.ended);
      if (resetBtn) resetBtn.hidden = !loaded;
      if (playbackEl) playbackEl.hidden = !loaded;
      if (playBtn) playBtn.textContent = v.isPlaying ? '一時停止' : '再生';
      if (jumpStartBtn) jumpStartBtn.hidden = !(loaded && (v.primary?.ridingStartMs ?? v.ghost?.ridingStartMs ?? 0) > 0);
      if (seekBar) seekBar.value = computeSeekBarValue(v.currentTimeMs, v.durationMs);
      if (timeEl) timeEl.textContent = `${formatTime(v.currentTimeMs)} / ${formatTime(v.durationMs)}`;
      if (poseEl) {
        const base = formatPoseReadout(v.primaryPose, v.ghostPose);
        const spd = v.primaryPose?.speedKmh ?? v.ghostPose?.speedKmh ?? null;
        poseEl.textContent = spd !== null && base ? `${base}  |  速度: ${formatSpeedKmh(spd)}` : base;
      }
      renderSlotAdjust('primary', v.primary, v.primaryAdjust);
      renderSlotAdjust('ghost', v.ghost, v.ghostAdjust);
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
