import type { Item, ShapeItem, StrokePoint, Vec } from './types';

export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const dist = (a: Vec, b: Vec) => Math.hypot(a.x - b.x, a.y - b.y);
export const dist2 = (a: Vec, b: Vec) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
export const angleOf = (a: Vec, b: Vec) => Math.atan2(b.y - a.y, b.x - a.x);
export const TAU = Math.PI * 2;

export function wrapAngle(a: number) {
  while (a > Math.PI) a -= TAU;
  while (a < -Math.PI) a += TAU;
  return a;
}

export function lerpAngle(a: number, b: number, t: number) {
  return a + wrapAngle(b - a) * t;
}

export function rotate(v: Vec, a: number): Vec {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return { x: v.x * c - v.y * s, y: v.x * s + v.y * c };
}

export function uid(prefix = '') {
  return prefix + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
}

export function hashString(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function seededRandom(seed: number) {
  let s = seed || 1;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function distToSegment(p: Vec, a: Vec, b: Vec) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
  t = clamp(t, 0, 1);
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function projectT(p: Vec, a: Vec, b: Vec) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  return l2 > 0 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
}

export function segIntersect(a: Vec, b: Vec, c: Vec, d: Vec): { t: number; u: number; p: Vec } | null {
  const r = { x: b.x - a.x, y: b.y - a.y };
  const s = { x: d.x - c.x, y: d.y - c.y };
  const den = r.x * s.y - r.y * s.x;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((c.x - a.x) * s.y - (c.y - a.y) * s.x) / den;
  const u = ((c.x - a.x) * r.y - (c.y - a.y) * r.x) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { t, u, p: { x: a.x + t * r.x, y: a.y + t * r.y } };
}

export function polyLength(pts: Vec[]) {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += dist(pts[i - 1], pts[i]);
  return l;
}

/** Ramer–Douglas–Peucker simplification. */
export function simplify<T extends Vec>(pts: T[], eps: number): T[] {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    let maxD = 0;
    let idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = distToSegment(pts[i], pts[s], pts[e]);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD > eps && idx > 0) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/** Resample a polyline to roughly even spacing. */
export function resample(pts: StrokePoint[], spacing: number): StrokePoint[] {
  if (pts.length < 2) return pts.slice();
  const out: StrokePoint[] = [pts[0]];
  let prev = pts[0];
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    let cur = pts[i];
    let d = dist(prev, cur);
    while (acc + d >= spacing && d > 0) {
      const t = (spacing - acc) / d;
      const np = { x: lerp(prev.x, cur.x, t), y: lerp(prev.y, cur.y, t), p: lerp(prev.p, cur.p, t) };
      out.push(np);
      prev = np;
      d = dist(prev, cur);
      acc = 0;
    }
    acc += d;
    prev = cur;
  }
  const last = pts[pts.length - 1];
  if (dist(out[out.length - 1], last) > 0.5) out.push(last);
  return out;
}

export interface BBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function bboxOfPoints(pts: Vec[], pad = 0): BBox {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const p of pts) {
    if (p.x < x0) x0 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.x > x1) x1 = p.x;
    if (p.y > y1) y1 = p.y;
  }
  if (!isFinite(x0)) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: x0 - pad, y: y0 - pad, w: x1 - x0 + pad * 2, h: y1 - y0 + pad * 2 };
}

export function shapePoints(s: ShapeItem): Vec[] {
  const x0 = Math.min(s.x1, s.x2),
    x1 = Math.max(s.x1, s.x2),
    y0 = Math.min(s.y1, s.y2),
    y1 = Math.max(s.y1, s.y2);
  switch (s.shape) {
    case 'line':
      return [
        { x: s.x1, y: s.y1 },
        { x: s.x2, y: s.y2 },
      ];
    case 'rect':
      return [
        { x: x0, y: y0 },
        { x: x1, y: y0 },
        { x: x1, y: y1 },
        { x: x0, y: y1 },
        { x: x0, y: y0 },
      ];
    case 'triangle':
      return [
        { x: (x0 + x1) / 2, y: y0 },
        { x: x1, y: y1 },
        { x: x0, y: y1 },
        { x: (x0 + x1) / 2, y: y0 },
      ];
    case 'ellipse': {
      const cx = (x0 + x1) / 2,
        cy = (y0 + y1) / 2,
        rx = (x1 - x0) / 2,
        ry = (y1 - y0) / 2;
      const out: Vec[] = [];
      for (let i = 0; i <= 32; i++) {
        const a = (i / 32) * TAU;
        out.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
      }
      return out;
    }
  }
}

let measureCtx: CanvasRenderingContext2D | null = null;
export function textBox(t: { x: number; y: number; text: string; size: number }): BBox {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
  const lines = t.text.split('\n');
  let w = 0;
  if (measureCtx) {
    measureCtx.font = `${t.size}px Caveat, cursive`;
    for (const l of lines) w = Math.max(w, measureCtx.measureText(l).width);
  } else w = t.text.length * t.size * 0.5;
  return { x: t.x, y: t.y, w, h: lines.length * t.size * 1.15 };
}

export function itemBBox(it: Item): BBox {
  switch (it.kind) {
    case 'stroke':
      return bboxOfPoints(it.points, it.size / 2);
    case 'shape':
      return bboxOfPoints(shapePoints(it), it.size / 2);
    case 'text':
      return textBox(it);
  }
}

export function unionBBox(a: BBox, b: BBox): BBox {
  const x = Math.min(a.x, b.x),
    y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

export function bboxOverlap(a: BBox, b: BBox, margin = 0) {
  return a.x - margin < b.x + b.w && a.x + a.w + margin > b.x && a.y - margin < b.y + b.h && a.y + a.h + margin > b.y;
}

/** Hit test: is point within `tol` of item. */
export function hitItem(it: Item, p: Vec, tol: number): boolean {
  if (it.kind === 'text') {
    const b = textBox(it);
    return p.x >= b.x - tol && p.x <= b.x + b.w + tol && p.y >= b.y - tol && p.y <= b.y + b.h + tol;
  }
  const pts = it.kind === 'stroke' ? it.points : shapePoints(it);
  const t = tol + it.size / 2;
  if (it.kind === 'shape' && it.fill && it.shape !== 'line') {
    const b = itemBBox(it);
    if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) return true;
  }
  if (pts.length === 1) return dist(p, pts[0]) <= t;
  for (let i = 1; i < pts.length; i++) if (distToSegment(p, pts[i - 1], pts[i]) <= t) return true;
  return false;
}

export function translateItem(it: Item, dx: number, dy: number): Item {
  switch (it.kind) {
    case 'stroke':
      return { ...it, points: it.points.map((p) => ({ x: p.x + dx, y: p.y + dy, p: p.p })) };
    case 'shape':
      return { ...it, x1: it.x1 + dx, y1: it.y1 + dy, x2: it.x2 + dx, y2: it.y2 + dy };
    case 'text':
      return { ...it, x: it.x + dx, y: it.y + dy };
  }
}

/** Polygon area via shoelace (absolute). */
export function polyArea(pts: Vec[]) {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += (pts[j].x + pts[i].x) * (pts[j].y - pts[i].y);
  return Math.abs(a / 2);
}

export function centroid(pts: Vec[]): Vec {
  let x = 0,
    y = 0;
  for (const p of pts) {
    x += p.x;
    y += p.y;
  }
  return { x: x / Math.max(1, pts.length), y: y / Math.max(1, pts.length) };
}
