/**
 * Perception (Layer 1): a compact snapshot of what matters around the
 * character, rebuilt a few times per second (not every frame).
 */
import type { Vec } from '../types';
import type { Simulation } from '../sim';
import type { Prop } from '../physics';
import type { Mind } from './mind';
import { clamp } from '../geom';

export interface ObjInfo {
  prop: Prop;
  key: string;
  kind: string;
  material: string;
  c: Vec;
  dist: number;
  dx: number;
  sameLevel: boolean;
  /** learned feeling about it (−1.5..1.5) */
  attitude: number;
  familiarity: number;
  hazard: number; // 0..1 burning / very hot
  movable: boolean;
}

export interface Threat {
  prop: Prop;
  /** seconds until closest approach */
  eta: number;
  from: Vec;
  severity: number;
}

export interface Percept {
  t: number;
  objects: ObjInfo[];
  threats: Threat[];
  hazardNear: number;
  cursor: { active: boolean; x: number; y: number; dist: number; speed: number; idle: number; approaching: boolean };
  favourite: ObjInfo | null;
  feared: ObjInfo | null;
  novel: ObjInfo | null;
}

const KIND = (k: string) => (k === 'decor' ? 'doodle' : k);

export function perceive(sim: Simulation, mind: Mind, prev: Percept | null): Percept {
  const c = sim.creature!;
  const me = c.center();
  const ph = sim.physics;
  const objects: ObjInfo[] = [];
  const threats: Threat[] = [];
  let hazardNear = 0;
  for (const p of ph.props) {
    if (p.removed || p.kind === 'decor' || p.kind === 'debris') continue;
    const pc = ph.center(p);
    const bb = ph.aabb(p);
    const d = Math.hypot(pc.x - me.x, pc.y - me.y);
    const kind = KIND(p.kind);
    const hazard = p.burning > 0 ? 1 : p.material === 'metal' && p.temperature > 0.45 ? clamp(p.temperature, 0, 1) : 0;
    const info: ObjInfo = {
      prop: p,
      key: p.key,
      kind,
      material: p.material,
      c: pc,
      dist: d,
      dx: pc.x - me.x,
      sameLevel: Math.abs(bb.y + bb.h - c.feetY()) < 40,
      attitude: mind.attitude(p.key, kind),
      familiarity: mind.familiarity(p.key, kind),
      hazard,
      movable: !p.isStatic && !!p.bodies[0] && p.frozen <= 0,
    };
    objects.push(info);
    if (hazard > 0 && d < 220) hazardNear = Math.max(hazardNear, hazard * (1 - d / 220));
    // incoming objects: predict closest approach over the next second
    const b = p.bodies[0];
    if (b && !b.isStatic && b.speed > 3 && !p.heldBy) {
      const vx = b.velocity.x * 60,
        vy = b.velocity.y * 60;
      const rx = me.x - pc.x,
        ry = me.y - pc.y;
      const vv = vx * vx + vy * vy;
      const tca = clamp((rx * vx + ry * vy) / Math.max(1, vv), 0, 1.2);
      const cx = pc.x + vx * tca - me.x,
        cy = pc.y + vy * tca - me.y;
      const miss = Math.hypot(cx, cy);
      const radius = c.h * 0.55 + Math.max(bb.w, bb.h) / 2;
      if (miss < radius && tca > 0.02 && tca < 0.9) threats.push({ prop: p, eta: tca, from: pc, severity: clamp((b.speed * Math.sqrt(b.mass)) / 40, 0, 1.5) });
    }
  }
  objects.sort((a, b) => a.dist - b.dist);
  const cur = sim.cursor;
  const cd = cur.active ? Math.hypot(cur.x - me.x, cur.y - me.y) : Infinity;
  const prevD = prev?.cursor.dist ?? cd;
  const favourite = objects.filter((o) => o.attitude > 0.25 && o.movable).sort((a, b) => b.attitude - a.attitude)[0] ?? null;
  const feared = objects.filter((o) => (o.attitude < -0.35 || o.hazard > 0.3) && o.dist < 260).sort((a, b) => a.attitude - b.attitude)[0] ?? null;
  const novel = objects.filter((o) => o.familiarity < 0.15 && o.prop.novelty > 0.2 && o.dist < 900).sort((a, b) => b.prop.novelty - a.prop.novelty)[0] ?? null;
  return {
    t: sim.time,
    objects,
    threats,
    hazardNear,
    cursor: { active: cur.active, x: cur.x, y: cur.y, dist: cd, speed: cur.speed, idle: sim.time - cur.lastMove, approaching: cd < prevD - 15 },
    favourite,
    feared,
    novel,
  };
}

/** danger level used by needs/emotions */
export function dangerOf(p: Percept) {
  return clamp(p.hazardNear + p.threats.reduce((s, t) => s + t.severity * 0.5, 0) + (p.feared ? 0.25 : 0), 0, 1);
}
