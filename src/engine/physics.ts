/**
 * Physics world (Matter.js). Every drawing that isn't the character becomes
 * part of the environment while keeping its hand-drawn look:
 *   closed shapes  → dynamic boxes / balls
 *   long thin lines → static platforms, walls and terrain the character can walk on
 *   small doodles touching terrain → decoration
 */
import Matter from 'matter-js';
import type { Item, Material, PropRole, Vec } from './types';
import { inferMaterial, MATERIALS } from './world/materials';
import { bboxOfPoints, clamp, dist, itemBBox, polyArea, polyLength, shapePoints, simplify, unionBBox, type BBox } from './geom';
import { clusterItems } from './recognition';
import { drawItem } from './render';

const { Engine, Bodies, Body, Composite, Query } = Matter;

export const SCENE_W = 1600;
export const SCENE_H = 900;
export const FLOOR_Y = 870;

export const CAT = { CHAR: 0x0002, PROP: 0x0004, TERRAIN: 0x0008, PLATFORM: 0x0010, WORLD: 0x0020 };

/**
 * One-way platforms: Matter re-activates every pair each step, so we filter
 * character↔platform contacts right before position solving. A platform is
 * only solid when the character is falling onto it from above.
 */
export const oneWay: { body: Matter.Body | null } = { body: null };
const origPreSolve = Matter.Resolver.preSolvePosition;
Matter.Resolver.preSolvePosition = function (pairs: Matter.Pair[]) {
  const cb = oneWay.body;
  if (cb) {
    for (const pair of pairs) {
      if (!pair.isActive) continue;
      const a = pair.bodyA.parent ?? pair.bodyA,
        b = pair.bodyB.parent ?? pair.bodyB;
      const other = a === cb ? b : b === cb ? a : null;
      if (!other || !(other.collisionFilter.category! & CAT.PLATFORM)) continue;
      const top = other.bounds.min.y + (other.bounds.max.y - other.bounds.min.y) * 0.55 + 6;
      if (cb.velocity.y < -0.05 || cb.bounds.max.y > top) pair.isActive = false;
    }
  }
  origPreSolve(pairs);
};

export type PropKind = PropRole | 'doodle' | 'decor' | 'debris';

export interface Prop {
  id: string;
  /** stable identity across reloads (first doc item id) — used by memory */
  key: string;
  kind: PropKind;
  itemIds: string[];
  items: Item[];
  bodies: Matter.Body[];
  isStatic: boolean;
  origin: Vec;
  bbox: BBox;
  // simulation state
  novelty: number; // 1 = brand new, decays
  lastTouched: number;
  interactions: number;
  // ---- material & environment state (owned by world/environment.ts)
  material: Material;
  durability: number;
  maxDurability: number;
  temperature: number; // 0 = ambient, 1 = very hot
  burning: number; // >0 while on fire (seconds burnt so far + 0.001)
  char: number; // 0..1 how scorched it looks
  frozen: number; // seconds remaining frozen
  cracks: number; // 0..1 visible cracks
  floating: number;
  heldBy: boolean;
  /** last thing that damaged / affected it, for blame in memory */
  lastCause?: { by: 'character' | 'user' | 'world'; t: number };
  /** objects that only exist in the simulation (debris, ice platforms) */
  transient?: { life: number; maxLife: number };
  removed?: boolean;
}

let propSeq = 1;

function polyOf(it: Item): Vec[] {
  if (it.kind === 'stroke') return it.points;
  if (it.kind === 'shape') return shapePoints(it);
  return [];
}

function closedInfo(pts: Vec[]) {
  if (pts.length < 4) return null;
  const len = polyLength(pts);
  if (len < 30) return null;
  if (dist(pts[0], pts[pts.length - 1]) > Math.max(16, len * 0.18)) return null;
  const area = polyArea(pts);
  const b = bboxOfPoints(pts);
  return { circ: (4 * Math.PI * area) / (len * len), fill: area / Math.max(1, b.w * b.h) };
}

export function classifyItems(items: Item[]): { kind: PropKind; shape: 'rect' | 'circle' | 'chain' | 'none'; isStatic: boolean } {
  const solid = items.filter((i) => i.kind !== 'text');
  if (!solid.length) return { kind: 'decor', shape: 'none', isStatic: true };
  const roleItem = solid.find((i) => i.kind === 'shape' && i.role) as Extract<Item, { kind: 'shape' }> | undefined;
  if (roleItem?.role) {
    const r = roleItem.role;
    if (r === 'ball') return { kind: 'ball', shape: 'circle', isStatic: false };
    if (r === 'box') return { kind: 'box', shape: 'rect', isStatic: false };
    if (r === 'treat') return { kind: 'treat', shape: 'circle', isStatic: false };
    return { kind: r, shape: 'rect', isStatic: true };
  }
  const b = solid.map(itemBBox).reduce(unionBBox);
  const big = Math.max(b.w, b.h);
  const thin = Math.min(b.w, b.h) < Math.max(18, big * 0.16);
  if (solid.length === 1 && solid[0].kind === 'shape') {
    const s = solid[0];
    if (s.shape === 'line') return { kind: Math.abs(s.x2 - s.x1) >= Math.abs(s.y2 - s.y1) ? 'platform' : 'wall', shape: 'chain', isStatic: true };
    if (thin) return { kind: b.w >= b.h ? 'platform' : 'wall', shape: 'rect', isStatic: true };
    if (s.shape === 'ellipse') return { kind: 'ball', shape: 'circle', isStatic: big > 600 };
    if (s.shape === 'triangle') return { kind: 'obstacle', shape: 'rect', isStatic: true };
    return { kind: 'box', shape: 'rect', isStatic: b.w > 700 || b.h > 500 };
  }
  if (thin) return { kind: b.w >= b.h ? 'platform' : 'wall', shape: 'chain', isStatic: true };
  // any closed loop?
  let bestCirc = 0;
  let bestFill = 0;
  for (const it of solid) {
    const ci = closedInfo(polyOf(it));
    if (ci && ci.circ > bestCirc) {
      bestCirc = ci.circ;
      bestFill = ci.fill;
    }
  }
  if (bestCirc > 0.8 && bestFill < 0.82) return { kind: 'ball', shape: 'circle', isStatic: big > 600 };
  if (bestCirc > 0.45) return { kind: bestFill > 0.68 ? 'box' : 'doodle', shape: 'rect', isStatic: b.w > 700 || b.h > 500 };
  // open scribble: becomes terrain if long, otherwise a light doodle
  if (big > 220) return { kind: b.w >= b.h ? 'platform' : 'wall', shape: 'chain', isStatic: true };
  return { kind: 'doodle', shape: 'rect', isStatic: false };
}

export class PhysicsWorld {
  engine: Matter.Engine;
  props: Prop[] = [];
  bounds: Matter.Body[] = [];
  private byBody = new Map<number, Prop>();

  constructor() {
    this.engine = Engine.create({ gravity: { x: 0, y: 1.7, scale: 0.001 }, enableSleeping: false });
    this.engine.positionIterations = 8;
    this.engine.velocityIterations = 6;
    const opts = { isStatic: true, friction: 0.8, collisionFilter: { category: CAT.WORLD, mask: 0xffff }, label: 'bounds' };
    this.bounds = [
      Bodies.rectangle(SCENE_W / 2, FLOOR_Y + 100, SCENE_W * 3, 200, opts),
      Bodies.rectangle(-60, SCENE_H / 2 - 600, 120, SCENE_H + 1600, opts),
      Bodies.rectangle(SCENE_W + 60, SCENE_H / 2 - 600, 120, SCENE_H + 1600, opts),
    ];
    Composite.add(this.engine.world, this.bounds);
  }

  propOfBody(b: Matter.Body): Prop | undefined {
    return this.byBody.get(b.id) ?? (b.parent ? this.byBody.get(b.parent.id) : undefined);
  }

  clearProps() {
    for (const p of this.props) Composite.remove(this.engine.world, p.bodies);
    this.props = [];
    this.byBody.clear();
  }

  /** Build props from the scene's items (excluding the character). */
  build(items: Item[]) {
    this.clearProps();
    const clusters = clusterItems(items.filter((i) => i.kind !== 'text'), 6);
    const made: Prop[] = [];
    for (const c of clusters) {
      const p = this.createProp(c, 0);
      if (p) made.push(p);
    }
    // small open scribbles resting on terrain are decoration (grass, motion lines…)
    for (const p of made) {
      if (p.kind !== 'doodle') continue;
      const big = Math.max(p.bbox.w, p.bbox.h);
      const onTerrain = made.some((q) => q !== p && q.isStatic && q.kind !== 'decor' && bboxNear(p.bbox, q.bbox, 8));
      if (big < 90 && onTerrain) this.toDecor(p);
    }
    return made;
  }

  private toDecor(p: Prop) {
    Composite.remove(this.engine.world, p.bodies);
    for (const b of p.bodies) this.byBody.delete(b.id);
    p.bodies = [];
    p.kind = 'decor';
    p.isStatic = true;
  }

  createProp(items: Item[], novelty = 1): Prop | null {
    const solid = items.filter((i) => i.kind !== 'text');
    if (!solid.length) return null;
    const cls = classifyItems(solid);
    const bbox = solid.map(itemBBox).reduce(unionBBox);
    const cx = bbox.x + bbox.w / 2,
      cy = bbox.y + bbox.h / 2;
    const material = inferMaterial(solid, cls.kind);
    const M = MATERIALS[material];
    const maxDurability = M.durability * Math.pow(Math.max(1, (bbox.w * bbox.h) / 1000), 0.6);
    const prop: Prop = {
      id: `prop${propSeq++}`,
      key: items[0]?.id ?? `prop${propSeq}`,
      kind: cls.kind,
      itemIds: items.map((i) => i.id),
      items,
      bodies: [],
      isStatic: cls.isStatic,
      origin: { x: cx, y: cy },
      bbox,
      novelty,
      lastTouched: 0,
      interactions: 0,
      material,
      durability: maxDurability,
      maxDurability,
      temperature: 0,
      burning: 0,
      char: 0,
      frozen: 0,
      cracks: 0,
      floating: 0,
      heldBy: false,
    };
    const common = {
      friction: M.friction,
      frictionStatic: Math.min(1, M.friction + 0.2),
      restitution: cls.kind === 'ball' ? Math.max(0.45, M.restitution) : M.restitution,
      label: prop.id,
    };
    if (cls.shape === 'chain') {
      // static segments along the stroke so the character can walk on the line
      for (const it of solid) {
        const pts = simplify(polyOf(it), 4);
        const thick = clamp(((it as { size?: number }).size ?? 4) + 6, 8, 18);
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1],
            b = pts[i];
          const l = dist(a, b);
          if (l < 2) continue;
          const seg = Bodies.rectangle((a.x + b.x) / 2, (a.y + b.y) / 2, l + thick * 0.6, thick, {
            ...common,
            isStatic: true,
            angle: Math.atan2(b.y - a.y, b.x - a.x),
            chamfer: { radius: thick * 0.45 },
            collisionFilter: { category: cls.kind === 'platform' ? CAT.PLATFORM : CAT.TERRAIN, mask: 0xffff },
          });
          prop.bodies.push(seg);
        }
      }
    } else if (cls.shape === 'circle') {
      const r = Math.max(8, (bbox.w + bbox.h) / 4 - 2);
      prop.bodies.push(
        Bodies.circle(cx, cy, r, {
          ...common,
          isStatic: cls.isStatic,
          density: M.density * 0.7,
          frictionAir: 0.004,
          collisionFilter: { category: CAT.PROP, mask: 0xffff },
        }),
      );
    } else if (cls.shape === 'rect') {
      const w = Math.max(10, bbox.w - 2),
        h = Math.max(10, bbox.h - 2);
      const isPlat = cls.kind === 'platform';
      prop.bodies.push(
        Bodies.rectangle(cx, cy, w, h, {
          ...common,
          isStatic: cls.isStatic,
          density: M.density,
          frictionAir: 0.01,
          chamfer: { radius: Math.min(4, w / 4, h / 4) },
          collisionFilter: { category: isPlat ? CAT.PLATFORM : cls.isStatic ? CAT.TERRAIN : CAT.PROP, mask: 0xffff },
        }),
      );
    }
    if (prop.bodies.length) Composite.add(this.engine.world, prop.bodies);
    for (const b of prop.bodies) this.byBody.set(b.id, prop);
    this.props.push(prop);
    return prop;
  }

  /**
   * Simulation-only objects that are not part of the drawing document:
   * debris fragments and ice platforms. They fade out after `life` seconds.
   */
  createTransient(items: Item[], o: { kind: PropKind; material: Material; shape: 'rect' | 'circle'; isStatic: boolean; life: number; collideChar?: boolean; bbox?: BBox }): Prop {
    const bbox = o.bbox ?? items.map(itemBBox).reduce(unionBBox);
    const cx = bbox.x + bbox.w / 2,
      cy = bbox.y + bbox.h / 2;
    const M = MATERIALS[o.material];
    const maxDurability = M.durability * Math.pow(Math.max(1, (bbox.w * bbox.h) / 1000), 0.6);
    const prop: Prop = {
      id: `prop${propSeq++}`,
      key: `transient${propSeq}`,
      kind: o.kind,
      itemIds: [],
      items,
      bodies: [],
      isStatic: o.isStatic,
      origin: { x: cx, y: cy },
      bbox,
      novelty: 0,
      lastTouched: 0,
      interactions: 0,
      material: o.material,
      durability: maxDurability,
      maxDurability,
      temperature: 0,
      burning: 0,
      char: 0,
      frozen: 0,
      cracks: 0,
      floating: 0,
      heldBy: false,
      transient: { life: o.life, maxLife: o.life },
    };
    const mask = o.collideChar === false ? 0xffff & ~CAT.CHAR : 0xffff;
    const opts = {
      isStatic: o.isStatic,
      friction: M.friction,
      restitution: M.restitution,
      density: M.density,
      label: prop.id,
      collisionFilter: { category: o.kind === 'platform' ? CAT.PLATFORM : o.isStatic ? CAT.TERRAIN : CAT.PROP, mask },
    };
    const w = Math.max(4, bbox.w),
      h = Math.max(4, bbox.h);
    prop.bodies.push(o.shape === 'circle' ? Bodies.circle(cx, cy, Math.max(3, (w + h) / 4), opts) : Bodies.rectangle(cx, cy, w, h, opts));
    Composite.add(this.engine.world, prop.bodies);
    for (const b of prop.bodies) this.byBody.set(b.id, prop);
    this.props.push(prop);
    return prop;
  }

  removeProp(p: Prop) {
    Composite.remove(this.engine.world, p.bodies);
    for (const b of p.bodies) this.byBody.delete(b.id);
    p.removed = true;
    this.props = this.props.filter((q) => q !== p);
  }

  /** Current centre of a prop. */
  center(p: Prop): Vec {
    if (!p.isStatic && p.bodies[0]) return { x: p.bodies[0].position.x, y: p.bodies[0].position.y };
    return { x: p.bbox.x + p.bbox.w / 2, y: p.bbox.y + p.bbox.h / 2 };
  }

  /** Current axis-aligned bounds of a prop. */
  aabb(p: Prop): BBox {
    if (!p.bodies.length) return p.bbox;
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (const b of p.bodies) {
      x0 = Math.min(x0, b.bounds.min.x);
      y0 = Math.min(y0, b.bounds.min.y);
      x1 = Math.max(x1, b.bounds.max.x);
      y1 = Math.max(y1, b.bounds.max.y);
    }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  mass(p: Prop) {
    return p.bodies.reduce((s, b) => s + b.mass, 0);
  }

  private solidCache: Matter.Body[] | null = null;
  private solidCount = -1;
  solidBodies(exclude?: Matter.Body): Matter.Body[] {
    const n = this.props.reduce((s, p) => s + p.bodies.length, 0);
    if (!this.solidCache || n !== this.solidCount) {
      const out: Matter.Body[] = [...this.bounds];
      for (const p of this.props) for (const b of p.bodies) out.push(b);
      this.solidCache = out;
      this.solidCount = n;
    }
    return exclude ? this.solidCache.filter((b) => b !== exclude) : this.solidCache;
  }

  /** Is there something solid at this point? */
  solidAt(pt: Vec, exclude?: Matter.Body): Matter.Body | null {
    // the character body is never part of the cached list, so `exclude` rarely matters
    const list = this.solidBodies();
    for (const b of list) {
      if (b === exclude) continue;
      if (Matter.Bounds.contains(b.bounds, pt) && Matter.Vertices.contains(b.vertices, pt)) return b;
    }
    return null;
  }

  propAt(pt: Vec, pad = 6): Prop | null {
    for (let i = this.props.length - 1; i >= 0; i--) {
      const p = this.props[i];
      if (p.kind === 'decor') continue;
      const bb = this.aabb(p);
      if (pt.x >= bb.x - pad && pt.x <= bb.x + bb.w + pad && pt.y >= bb.y - pad && pt.y <= bb.y + bb.h + pad) {
        if (!p.bodies.length || Query.point(p.bodies, pt).length || p.bodies.some((b) => Matter.Bounds.contains(b.bounds, pt)) || pad > 0) return p;
      }
    }
    return null;
  }

  step(ms: number) {
    Engine.update(this.engine, ms);
    // keep runaway bodies inside the scene
    for (const p of this.props) {
      for (const b of p.bodies) {
        if (b.isStatic) continue;
        if (b.position.y > SCENE_H + 400 || b.position.x < -300 || b.position.x > SCENE_W + 300) {
          Body.setPosition(b, { x: clamp(b.position.x, 60, SCENE_W - 60), y: 100 });
          Body.setVelocity(b, { x: 0, y: 0 });
        }
      }
    }
  }

  /** Draw a prop with its material state (scorch, heat glow, frost, cracks, fading debris). */
  renderProp(ctx: CanvasRenderingContext2D, p: Prop) {
    const dyn = !p.isStatic && p.bodies[0];
    const fade = p.transient ? clamp(p.transient.life / 1.2, 0, 1) : 1;
    ctx.save();
    if (dyn) {
      const b = p.bodies[0];
      ctx.translate(b.position.x, b.position.y);
      ctx.rotate(b.angle);
      ctx.translate(-p.origin.x, -p.origin.y);
    }
    for (const it of p.items) drawItem(ctx, it, fade);
    if (p.char > 0.02) for (const it of p.items) drawItem(ctx, it, fade * Math.min(0.9, p.char), '#2b1a0e');
    if (p.temperature > 0.3 && p.material === 'metal') for (const it of p.items) drawItem(ctx, it, fade * Math.min(0.85, (p.temperature - 0.3) * 1.6), '#ef4444');
    const bb = p.bbox;
    if (p.frozen > 0 || p.material === 'ice') {
      ctx.globalAlpha = fade * (p.material === 'ice' ? 0.35 : 0.28);
      ctx.fillStyle = '#7dd3fc';
      ctx.fillRect(bb.x, bb.y, bb.w, bb.h);
      ctx.globalAlpha = fade * 0.7;
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.strokeRect(bb.x - 2, bb.y - 2, bb.w + 4, bb.h + 4);
    }
    if (p.cracks > 0.05) {
      // deterministic hand-drawn crack lines seeded by the prop key
      let seed = 0;
      for (const ch of p.key) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
      const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
      ctx.globalAlpha = fade * Math.min(1, p.cracks * 1.4);
      ctx.strokeStyle = p.frozen > 0 || p.material === 'glass' || p.material === 'ice' ? '#0ea5e9' : '#1c1917';
      ctx.lineWidth = 1.4;
      const n = 1 + Math.floor(p.cracks * 4);
      for (let k = 0; k < n; k++) {
        let x = bb.x + bb.w * (0.2 + rnd() * 0.6),
          y = bb.y + bb.h * (0.15 + rnd() * 0.3);
        ctx.beginPath();
        ctx.moveTo(x, y);
        for (let s = 0; s < 4; s++) {
          x += (rnd() - 0.5) * bb.w * 0.3;
          y += bb.h * (0.08 + rnd() * 0.15);
          ctx.lineTo(x, Math.min(y, bb.y + bb.h));
        }
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  /** Does this static prop need to be drawn by the simulation (because its look changes)? */
  isVisual(p: Prop) {
    return !!p.transient || p.char > 0.02 || p.cracks > 0.05 || p.frozen > 0 || p.burning > 0 || (p.material === 'metal' && p.temperature > 0.3) || p.material === 'ice';
  }
}

function bboxNear(a: BBox, b: BBox, m: number) {
  return a.x - m < b.x + b.w && a.x + a.w + m > b.x && a.y - m < b.y + b.h && a.y + a.h + m > b.y;
}
