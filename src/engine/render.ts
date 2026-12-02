import type { Item, ShapeItem, StrokeItem, TextItem, Vec } from './types';
import { shapePoints } from './geom';

/** Draw a smooth polyline through points with quadratic midpoints. */
export function tracePath(ctx: CanvasRenderingContext2D, pts: Vec[]) {
  const n = pts.length;
  if (n === 0) return;
  ctx.moveTo(pts[0].x, pts[0].y);
  if (n === 1) {
    ctx.lineTo(pts[0].x + 0.01, pts[0].y);
    return;
  }
  if (n === 2) {
    ctx.lineTo(pts[1].x, pts[1].y);
    return;
  }
  for (let i = 1; i < n - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) / 2;
    const my = (pts[i].y + pts[i + 1].y) / 2;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
  }
  ctx.lineTo(pts[n - 1].x, pts[n - 1].y);
}

/**
 * Draw stroke points. If pressures vary noticeably (pen input), draw as
 * width-varying segments; otherwise a single smooth path (fast).
 */
export function drawStrokePoints(
  ctx: CanvasRenderingContext2D,
  pts: { x: number; y: number; p?: number }[],
  s: Pick<StrokeItem, 'color' | 'size' | 'opacity' | 'tool'>,
  alphaMul = 1,
  colorOverride?: string,
) {
  if (!pts.length) return;
  ctx.save();
  ctx.globalAlpha = s.opacity * alphaMul;
  ctx.strokeStyle = colorOverride ?? s.color;
  ctx.fillStyle = colorOverride ?? s.color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  let pmin = 1,
    pmax = 0;
  for (const p of pts) {
    const v = p.p ?? 0.5;
    if (v < pmin) pmin = v;
    if (v > pmax) pmax = v;
  }
  const variable = s.tool === 'brush' && pmax - pmin > 0.08;
  if (!variable) {
    const pr = s.tool === 'brush' ? 0.5 + (pmin + pmax) / 2 : 1;
    ctx.lineWidth = s.size * (s.tool === 'brush' ? pr : 1);
    ctx.beginPath();
    tracePath(ctx, pts);
    ctx.stroke();
  } else {
    // variable width: draw short overlapping segments
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1],
        b = pts[i];
      ctx.lineWidth = Math.max(0.6, s.size * (0.35 + ((a.p ?? 0.5) + (b.p ?? 0.5)) * 0.65));
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
  }
  ctx.restore();
}

export function drawShape(ctx: CanvasRenderingContext2D, s: ShapeItem, alphaMul = 1, colorOverride?: string) {
  ctx.save();
  ctx.globalAlpha = s.opacity * alphaMul;
  ctx.strokeStyle = colorOverride ?? s.color;
  ctx.fillStyle = colorOverride ?? s.color;
  ctx.lineWidth = s.size;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  if (s.shape === 'ellipse') {
    const cx = (s.x1 + s.x2) / 2,
      cy = (s.y1 + s.y2) / 2;
    ctx.ellipse(cx, cy, Math.abs(s.x2 - s.x1) / 2 + 0.01, Math.abs(s.y2 - s.y1) / 2 + 0.01, 0, 0, Math.PI * 2);
  } else {
    const pts = shapePoints(s);
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    if (s.shape !== 'line') ctx.closePath();
  }
  if (s.fill && s.shape !== 'line') {
    ctx.globalAlpha = s.opacity * alphaMul * 0.9;
    ctx.fill();
    ctx.globalAlpha = s.opacity * alphaMul;
  }
  ctx.stroke();
  // Hand-made marks for objects with physics roles (makes boxes look like crates)
  if (s.role === 'box' && !s.fill) {
    const x0 = Math.min(s.x1, s.x2),
      x1 = Math.max(s.x1, s.x2),
      y0 = Math.min(s.y1, s.y2),
      y1 = Math.max(s.y1, s.y2);
    ctx.lineWidth = Math.max(1, s.size * 0.6);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.moveTo(x1, y0);
    ctx.lineTo(x0, y1);
    ctx.stroke();
  }
  if (s.role === 'treat') {
    // a little leaf on top
    const cx = (s.x1 + s.x2) / 2,
      y0 = Math.min(s.y1, s.y2);
    ctx.lineWidth = Math.max(1.5, s.size * 0.7);
    ctx.beginPath();
    ctx.moveTo(cx, y0);
    ctx.lineTo(cx + 2, y0 - 8);
    ctx.moveTo(cx + 2, y0 - 6);
    ctx.quadraticCurveTo(cx + 12, y0 - 14, cx + 14, y0 - 5);
    ctx.quadraticCurveTo(cx + 8, y0 - 3, cx + 2, y0 - 6);
    ctx.stroke();
  }
  if (s.role === 'obstacle' && !s.fill) {
    // a few hatch lines
    const x0 = Math.min(s.x1, s.x2),
      x1 = Math.max(s.x1, s.x2),
      y1 = Math.max(s.y1, s.y2);
    ctx.lineWidth = Math.max(1, s.size * 0.5);
    ctx.beginPath();
    const w = x1 - x0;
    for (let i = 1; i < 4; i++) {
      const x = x0 + (w * i) / 4;
      ctx.moveTo(x, y1);
      ctx.lineTo(x + w * 0.08, y1 - (Math.abs(s.y2 - s.y1) * (i === 2 ? 0.6 : 0.35)));
    }
    ctx.stroke();
  }
  ctx.restore();
}

export function drawText(ctx: CanvasRenderingContext2D, t: TextItem, alphaMul = 1, colorOverride?: string) {
  ctx.save();
  ctx.globalAlpha = t.opacity * alphaMul;
  ctx.fillStyle = colorOverride ?? t.color;
  ctx.font = `${t.size}px Caveat, cursive`;
  ctx.textBaseline = 'top';
  const lines = t.text.split('\n');
  lines.forEach((l, i) => ctx.fillText(l, t.x, t.y + i * t.size * 1.15));
  ctx.restore();
}

export function drawItem(ctx: CanvasRenderingContext2D, it: Item, alphaMul = 1, colorOverride?: string) {
  if (it.kind === 'stroke') drawStrokePoints(ctx, it.points, it, alphaMul, colorOverride);
  else if (it.kind === 'shape') drawShape(ctx, it, alphaMul, colorOverride);
  else drawText(ctx, it, alphaMul, colorOverride);
}
