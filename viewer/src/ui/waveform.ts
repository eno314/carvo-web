import type { LoadedRun, WaveformSeries } from '../core/types';

export interface WaveformController {
  setRuns(primary: LoadedRun | null, ghost: LoadedRun | null, timelineDurationMs: number): void;
  renderAtTime(currentTimeMs: number, timelineDurationMs: number): void;
  dispose(): void;
}

export interface WaveformOptions {
  readonly container: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  readonly onSeek: (timeMs: number) => void;
}

const PAD_X = 8, PAD_Y = 6;
const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));
const finiteMax = (floor: number, ...vals: readonly (number | undefined)[]): number => {
  let best = floor;
  for (const v of vals) { if (v !== undefined && Number.isFinite(v) && v > best) best = v; }
  return best;
};

function resolveDuration(primary: LoadedRun | null, ghost: LoadedRun | null, hintMs: number): number {
  return finiteMax(0, hintMs, primary?.durationMs, ghost?.durationMs, primary?.waveform?.durationMs, ghost?.waveform?.durationMs);
}

function drawSpeedAndG(
  ctx: CanvasRenderingContext2D, series: WaveformSeries, toX: (ms: number) => number,
  topY: number, plotH: number, maxSpeed: number, maxG: number,
): void {
  const bottomY = topY + plotH;
  if (maxSpeed > 0) {
    const pts: Array<[number, number]> = [];
    const flush = (): void => {
      if (pts.length >= 2) {
        ctx.fillStyle = 'rgba(34, 211, 238, 0.14)';
        ctx.beginPath(); ctx.moveTo(pts[0][0], bottomY);
        for (const [x, y] of pts) ctx.lineTo(x, y);
        ctx.lineTo(pts[pts.length - 1][0], bottomY); ctx.closePath(); ctx.fill();
        ctx.strokeStyle = 'rgba(34, 211, 238, 0.52)'; ctx.lineWidth = 1.25;
        ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.stroke();
      } else if (pts.length === 1) {
        ctx.fillStyle = 'rgba(34, 211, 238, 0.52)'; ctx.fillRect(pts[0][0] - 1, pts[0][1] - 1, 2, 2);
      }
      pts.length = 0;
    };
    for (const b of series.buckets) {
      if (b.avgSpeedKmh === null || !Number.isFinite(b.avgSpeedKmh)) { flush(); continue; }
      pts.push([toX((b.startMs + b.endMs) * 0.5), bottomY - clamp(b.avgSpeedKmh / maxSpeed, 0, 1) * (plotH * 0.85)]);
    }
    flush();
  }
  const gSpan = Math.max(maxG - 0.8, 1.2);
  ctx.strokeStyle = 'rgba(245, 158, 11, 0.72)'; ctx.lineWidth = 1.15; ctx.beginPath();
  let started = false;
  for (const b of series.buckets) {
    if (!Number.isFinite(b.maxTotalG)) continue;
    const x = toX((b.startMs + b.endMs) * 0.5), y = bottomY - clamp((b.maxTotalG - 0.8) / gSpan, 0, 1) * (plotH * 0.9);
    if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
  }
  if (started) ctx.stroke();
}

export function createWaveform(options: WaveformOptions): WaveformController {
  const { container, canvas, onSeek } = options;
  const ctx = canvas.getContext('2d');
  const offscreen = document.createElement('canvas');
  const offCtx = offscreen.getContext('2d');
  let primaryRun: LoadedRun | null = null, ghostRun: LoadedRun | null = null;
  let durationMs = 0, currentTimeMs = 0, cssW = 0, cssH = 0, dpr = 1;
  let hasCache = false, activePointerId: number | null = null;

  const hasData = (): boolean =>
    durationMs > 0 && ((primaryRun?.waveform?.buckets.length ?? 0) > 0 || (ghostRun?.waveform?.buckets.length ?? 0) > 0);
  const toX = (ms: number): number => PAD_X + (durationMs > 0 ? clamp(ms / durationMs, 0, 1) : 0) * Math.max(cssW - PAD_X * 2, 1);

  const rebuildCache = (): void => {
    hasCache = false;
    if (!ctx || !offCtx || !hasData()) return;
    const w = Math.round(canvas.clientWidth), h = Math.round(canvas.clientHeight);
    if (w <= 0 || h <= 0) return;
    cssW = w; cssH = h; dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = offscreen.width = Math.round(w * dpr);
    canvas.height = offscreen.height = Math.round(h * dpr);

    const plotH = Math.max(cssH - PAD_Y * 2, 1), midY = PAD_Y + plotH * 0.5, halfH = plotH * 0.44;
    const pWave = primaryRun?.waveform ?? null, gWave = ghostRun?.waveform ?? null, mainWave = pWave ?? gWave!;
    const maxAbsYaw = finiteMax(30, pWave?.maxAbsYawRateDps, gWave?.maxAbsYawRateDps);
    const maxSpeed = finiteMax(0, pWave?.maxSpeedKmh, gWave?.maxSpeedKmh);
    const maxG = finiteMax(2.0, pWave?.maxTotalG, gWave?.maxTotalG);

    offCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    offCtx.fillStyle = '#0d1117'; offCtx.fillRect(0, 0, cssW, cssH);

    offCtx.fillStyle = 'rgba(148, 163, 184, 0.18)';
    for (const b of mainWave.buckets) {
      if (!b.isIdle) continue;
      const x0 = toX(b.startMs); offCtx.fillRect(x0, PAD_Y, Math.max(toX(b.endMs) - x0, 1), plotH);
    }

    offCtx.strokeStyle = 'rgba(148, 163, 184, 0.25)'; offCtx.lineWidth = 1;
    offCtx.beginPath(); offCtx.moveTo(PAD_X, midY); offCtx.lineTo(cssW - PAD_X, midY); offCtx.stroke();

    drawSpeedAndG(offCtx, mainWave, toX, PAD_Y, plotH, maxSpeed, maxG);

    if (pWave && gWave && gWave.buckets.length > 0) {
      offCtx.strokeStyle = 'rgba(245, 158, 11, 0.45)'; offCtx.lineWidth = 1.2; offCtx.beginPath();
      let started = false;
      for (const b of gWave.buckets) {
        const peak = Math.abs(b.maxYawRateDps) >= Math.abs(b.minYawRateDps) ? b.maxYawRateDps : b.minYawRateDps;
        if (!Number.isFinite(peak)) continue;
        const x = toX((b.startMs + b.endMs) * 0.5), y = midY - clamp(peak / maxAbsYaw, -1, 1) * halfH;
        if (!started) { offCtx.moveTo(x, y); started = true; } else offCtx.lineTo(x, y);
      }
      if (started) offCtx.stroke();
    }

    for (const b of mainWave.buckets) {
      const x0 = toX(b.startMs), bw = Math.max(toX(b.endMs) - x0, 1.2);
      if (Number.isFinite(b.maxYawRateDps) && b.maxYawRateDps > 0) {
        const hPos = clamp(b.maxYawRateDps / maxAbsYaw, 0, 1) * halfH;
        offCtx.fillStyle = 'rgba(16, 185, 129, 0.85)'; offCtx.fillRect(x0, midY - hPos, bw, hPos);
      }
      if (Number.isFinite(b.minYawRateDps) && b.minYawRateDps < 0) {
        const hNeg = clamp(-b.minYawRateDps / maxAbsYaw, 0, 1) * halfH;
        offCtx.fillStyle = 'rgba(244, 63, 94, 0.85)'; offCtx.fillRect(x0, midY, bw, hNeg);
      }
    }

    const startMs = primaryRun?.ridingStartMs ?? ghostRun?.ridingStartMs ?? 0;
    if (Number.isFinite(startMs) && startMs > 0 && startMs < durationMs) {
      const sx = toX(startMs);
      offCtx.strokeStyle = 'rgba(16, 185, 129, 0.75)'; offCtx.lineWidth = 1; offCtx.setLineDash([2, 2]);
      offCtx.beginPath(); offCtx.moveTo(sx, PAD_Y); offCtx.lineTo(sx, cssH - PAD_Y); offCtx.stroke(); offCtx.setLineDash([]);
    }
    hasCache = true;
  };

  const drawFrame = (): void => {
    if (!ctx || !hasData()) return;
    const w = Math.round(canvas.clientWidth), h = Math.round(canvas.clientHeight);
    if (w <= 0 || h <= 0) return;
    if (!hasCache || w !== cssW || h !== cssH || Math.min(window.devicePixelRatio || 1, 2) !== dpr) rebuildCache();
    if (!hasCache) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, cssW, cssH); ctx.drawImage(offscreen, 0, 0, cssW, cssH);
    const px = toX(currentTimeMs);
    ctx.strokeStyle = '#f0f6fc'; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(px, 2); ctx.lineTo(px, cssH - 2); ctx.stroke();
    ctx.fillStyle = '#f0f6fc';
    ctx.beginPath(); ctx.moveTo(px, 8); ctx.lineTo(px - 4, 2); ctx.lineTo(px + 4, 2); ctx.closePath(); ctx.fill();
  };

  const seekAt = (e: PointerEvent): void => {
    if (!hasData()) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0) return;
    onSeek(clamp((e.clientX - rect.left - PAD_X) / Math.max(rect.width - PAD_X * 2, 1), 0, 1) * durationMs);
  };
  const onDown = (e: PointerEvent): void => {
    if ((e.pointerType === 'mouse' && e.button !== 0) || !hasData()) return;
    activePointerId = e.pointerId;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* unsupported */ }
    seekAt(e);
  };
  const onMove = (e: PointerEvent): void => { if (activePointerId === e.pointerId) seekAt(e); };
  const onUp = (e: PointerEvent): void => {
    if (activePointerId !== e.pointerId) return;
    activePointerId = null;
    try { if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
  };
  const onResize = (): void => { if (hasData()) { rebuildCache(); drawFrame(); } };

  canvas.addEventListener('pointerdown', onDown); canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp); canvas.addEventListener('pointercancel', onUp);
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
  ro?.observe(canvas); window.addEventListener('resize', onResize);
  container.hidden = true;

  return {
    setRuns(primary, ghost, timelineDurationMs) {
      primaryRun = primary; ghostRun = ghost; activePointerId = null;
      durationMs = resolveDuration(primary, ghost, timelineDurationMs);
      if (!hasData()) { hasCache = false; container.hidden = true; offscreen.width = offscreen.height = 0; return; }
      container.hidden = false; rebuildCache(); drawFrame();
    },
    renderAtTime(timeMs, timelineDurationMs) {
      currentTimeMs = Number.isFinite(timeMs) ? Math.max(0, timeMs) : 0;
      const nextDuration = resolveDuration(primaryRun, ghostRun, timelineDurationMs);
      if (nextDuration !== durationMs) { durationMs = nextDuration; rebuildCache(); }
      drawFrame();
    },
    dispose() {
      canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp); canvas.removeEventListener('pointercancel', onUp);
      ro?.disconnect(); window.removeEventListener('resize', onResize);
      primaryRun = ghostRun = null; durationMs = 0; hasCache = false; activePointerId = null; offscreen.width = offscreen.height = 0;
    },
  };
}
