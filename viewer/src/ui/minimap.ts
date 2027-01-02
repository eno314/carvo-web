import { computeEnuViewport, findNearestTrackTimeMs, sampleGpsAtTime, type EnuPoint, type EnuViewport } from '../core/gps';
import type { GpsTrack, LoadedRun } from '../core/types';

export interface MinimapController {
  setRuns(primary: LoadedRun | null, ghost: LoadedRun | null): void;
  renderAtTime(currentTimeMs: number, primary: LoadedRun | null, ghost: LoadedRun | null): void;
  dispose(): void;
}

export interface MinimapOptions {
  readonly container: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  readonly noteEl?: HTMLElement | null;
  readonly onSeek: (timeMs: number) => void;
}

interface Projection {
  readonly cssW: number;
  readonly cssH: number;
  readonly scale: number;
  readonly offsetX: number;
  readonly offsetY: number;
}

const PAD_PX = 14;
const speedColor = (s: number | null): string =>
  s === null || !Number.isFinite(s) ? '#22d3ee' : s < 10 ? '#64748b' : s < 25 ? '#22d3ee' : s < 40 ? '#10b981' : '#f59e0b';

function buildProjection(vp: EnuViewport, cssW: number, cssH: number): Projection {
  const spanX = Math.max(vp.maxX - vp.minX, 1e-6), spanY = Math.max(vp.maxY - vp.minY, 1e-6);
  const scale = Math.min(Math.max(cssW - PAD_PX * 2, 1) / spanX, Math.max(cssH - PAD_PX * 2, 1) / spanY);
  return { cssW, cssH, scale, offsetX: (cssW - spanX * scale) * 0.5, offsetY: (cssH - spanY * scale) * 0.5 };
}

function sampleMarker(pts: readonly EnuPoint[], track: GpsTrack | null | undefined, timeMs: number) {
  if (pts.length === 0) return null;
  const t = Number.isFinite(timeMs) ? timeMs : 0;
  let x: number, y: number, seg = 0;
  if (pts.length === 1 || t <= pts[0].elapsedMs) { ({ x, y } = pts[0]); }
  else if (t >= pts[pts.length - 1].elapsedMs) { ({ x, y } = pts[pts.length - 1]); seg = pts.length - 2; }
  else {
    let lo = 0, hi = pts.length - 1;
    while (lo + 1 < hi) { const m = (lo + hi) >>> 1; if (pts[m].elapsedMs <= t) lo = m; else hi = m; }
    const p0 = pts[lo], p1 = pts[hi];
    const a = p1.elapsedMs > p0.elapsedMs ? (t - p0.elapsedMs) / (p1.elapsedMs - p0.elapsedMs) : 0;
    x = p0.x + (p1.x - p0.x) * a; y = p0.y + (p1.y - p0.y) * a; seg = lo;
  }
  let bearingDeg = track ? (sampleGpsAtTime(track, t)?.bearingDeg ?? null) : null;
  if (bearingDeg === null && pts.length >= 2) {
    const a = pts[Math.max(0, seg)], b = pts[Math.min(pts.length - 1, seg + 1)];
    const dx = b.x - a.x, dy = b.y - a.y;
    if (dx * dx + dy * dy > 1e-6) bearingDeg = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
  }
  return { x, y, bearingDeg };
}

function drawMarker(ctx: CanvasRenderingContext2D, px: number, py: number, deg: number | null, color: string, r: number): void {
  ctx.save();
  ctx.translate(px, py);
  ctx.fillStyle = color; ctx.strokeStyle = '#0b0e11'; ctx.lineWidth = 1.5;
  ctx.beginPath();
  if (deg !== null && Number.isFinite(deg)) {
    ctx.rotate((deg * Math.PI) / 180);
    ctx.moveTo(0, -(r + 3.5)); ctx.lineTo(r * 0.85, r * 0.9); ctx.lineTo(0, r * 0.35); ctx.lineTo(-r * 0.85, r * 0.9);
    ctx.closePath();
  } else { ctx.arc(0, 0, r, 0, Math.PI * 2); }
  ctx.fill(); ctx.stroke(); ctx.restore();
}

export function createMinimap(options: MinimapOptions): MinimapController {
  const { container, canvas, noteEl = null, onSeek } = options;
  const ctx = canvas.getContext('2d');
  const offscreen = document.createElement('canvas');
  const offCtx = offscreen.getContext('2d');
  let viewport: EnuViewport | null = null, proj: Projection | null = null;
  let lastPrimary: LoadedRun | null = null, lastGhost: LoadedRun | null = null;
  let lastTimeMs = 0, cssW = 0, cssH = 0, dpr = 1, activePointerId: number | null = null;

  const toX = (x: number): number => (proj ? proj.offsetX + (x - viewport!.minX) * proj.scale : 0);
  const toY = (y: number): number => (proj ? proj.cssH - proj.offsetY - (y - viewport!.minY) * proj.scale : 0);

  const rebuildCache = (): void => {
    if (!ctx || !offCtx || !viewport) return;
    const w = Math.round(canvas.clientWidth), h = Math.round(canvas.clientHeight);
    if (w <= 0 || h <= 0) return;
    cssW = w; cssH = h; dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = offscreen.width = Math.round(w * dpr);
    canvas.height = offscreen.height = Math.round(h * dpr);
    proj = buildProjection(viewport, cssW, cssH);

    offCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    offCtx.fillStyle = '#0d1117'; offCtx.fillRect(0, 0, cssW, cssH);
    offCtx.fillStyle = 'rgba(156, 163, 175, 0.7)'; offCtx.font = '600 10px sans-serif'; offCtx.textAlign = 'right';
    offCtx.fillText('N', cssW - 6, 12);

    const gPts = viewport.ghostPoints;
    if (gPts.length >= 2) {
      offCtx.save(); offCtx.strokeStyle = 'rgba(245, 158, 11, 0.55)'; offCtx.lineWidth = 2; offCtx.setLineDash([4, 3]);
      offCtx.beginPath(); offCtx.moveTo(toX(gPts[0].x), toY(gPts[0].y));
      for (let i = 1; i < gPts.length; i++) offCtx.lineTo(toX(gPts[i].x), toY(gPts[i].y));
      offCtx.stroke(); offCtx.restore();
    } else if (gPts.length === 1) {
      offCtx.fillStyle = 'rgba(245, 158, 11, 0.55)'; offCtx.beginPath(); offCtx.arc(toX(gPts[0].x), toY(gPts[0].y), 3, 0, Math.PI * 2); offCtx.fill();
    }

    const pPts = viewport.primaryPoints;
    if (pPts.length >= 2) {
      offCtx.lineWidth = 2.6; offCtx.lineCap = 'round';
      for (let i = 1; i < pPts.length; i++) {
        const a = pPts[i - 1], b = pPts[i];
        offCtx.strokeStyle = speedColor(a.speedKmh !== null && b.speedKmh !== null ? (a.speedKmh + b.speedKmh) * 0.5 : (b.speedKmh ?? a.speedKmh));
        offCtx.beginPath(); offCtx.moveTo(toX(a.x), toY(a.y)); offCtx.lineTo(toX(b.x), toY(b.y)); offCtx.stroke();
      }
    } else if (pPts.length === 1) {
      offCtx.fillStyle = speedColor(pPts[0].speedKmh); offCtx.beginPath(); offCtx.arc(toX(pPts[0].x), toY(pPts[0].y), 3.5, 0, Math.PI * 2); offCtx.fill();
    }

    const startPt = pPts[0] ?? gPts[0];
    if (startPt) { offCtx.fillStyle = '#f0f6fc'; offCtx.beginPath(); offCtx.arc(toX(startPt.x), toY(startPt.y), 2.5, 0, Math.PI * 2); offCtx.fill(); }
  };

  const drawFrame = (): void => {
    if (!ctx || !viewport) return;
    const w = Math.round(canvas.clientWidth), h = Math.round(canvas.clientHeight);
    if (w <= 0 || h <= 0) return;
    if (!proj || w !== cssW || h !== cssH || Math.min(window.devicePixelRatio || 1, 2) !== dpr) rebuildCache();
    if (!proj) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, cssW, cssH); ctx.drawImage(offscreen, 0, 0, cssW, cssH);
    const gm = viewport.ghostPoints.length > 0 ? sampleMarker(viewport.ghostPoints, lastGhost?.gpsTrack, lastTimeMs) : null;
    if (gm) drawMarker(ctx, toX(gm.x), toY(gm.y), gm.bearingDeg, '#f59e0b', 4.5);
    const pm = viewport.primaryPoints.length > 0 ? sampleMarker(viewport.primaryPoints, lastPrimary?.gpsTrack, lastTimeMs) : null;
    if (pm) drawMarker(ctx, toX(pm.x), toY(pm.y), pm.bearingDeg, '#22d3ee', 5.5);
  };

  const seekAt = (e: PointerEvent): void => {
    if (!viewport) return;
    if (!proj) rebuildCache();
    if (!proj) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const px = ((e.clientX - rect.left) / rect.width) * proj.cssW;
    const py = ((e.clientY - rect.top) / rect.height) * proj.cssH;
    const pts = viewport.primaryPoints.length > 0 ? viewport.primaryPoints : viewport.ghostPoints;
    const t = findNearestTrackTimeMs(pts, viewport.minX + (px - proj.offsetX) / proj.scale, viewport.minY + (proj.cssH - proj.offsetY - py) / proj.scale);
    if (t !== null) onSeek(t);
  };
  const onDown = (e: PointerEvent): void => {
    if ((e.pointerType === 'mouse' && e.button !== 0) || !viewport) return;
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
  const onResize = (): void => { if (viewport) { rebuildCache(); drawFrame(); } };

  canvas.addEventListener('pointerdown', onDown); canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp); canvas.addEventListener('pointercancel', onUp);
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
  ro?.observe(canvas); window.addEventListener('resize', onResize);
  container.hidden = true;

  return {
    setRuns(primary, ghost) {
      lastPrimary = primary; lastGhost = ghost; activePointerId = null; proj = null;
      viewport = computeEnuViewport(primary?.gpsTrack ?? null, ghost?.gpsTrack ?? null);
      if (!viewport) { container.hidden = true; offscreen.width = offscreen.height = 0; if (noteEl) { noteEl.textContent = ''; noteEl.hidden = true; } return; }
      container.hidden = false;
      if (noteEl) { noteEl.textContent = viewport.note ?? ''; noteEl.hidden = viewport.note === null; }
      rebuildCache(); drawFrame();
    },
    renderAtTime(currentTimeMs, primary, ghost) {
      lastTimeMs = Number.isFinite(currentTimeMs) ? currentTimeMs : 0; lastPrimary = primary; lastGhost = ghost; drawFrame();
    },
    dispose() {
      canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp); canvas.removeEventListener('pointercancel', onUp);
      ro?.disconnect(); window.removeEventListener('resize', onResize);
      viewport = proj = lastPrimary = lastGhost = null; activePointerId = null; offscreen.width = offscreen.height = 0;
    },
  };
}
