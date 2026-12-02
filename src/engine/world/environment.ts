/**
 * Environment simulation: temperature, fire, ice and destruction for every
 * object in the world. This is the single damage pipeline for objects —
 * collisions, powers and fire all go through `damage()`, which decides
 * whether something cracks, breaks, burns away or survives, based on its
 * material.
 */
import Matter from 'matter-js';
import type { Item, StrokeItem, StrokePoint, Vec } from '../types';
import type { PhysicsWorld, Prop } from '../physics';
import type { Particles } from '../particles';
import type { EventBus } from '../events';
import { MATERIALS } from './materials';
import { clamp, dist, shapePoints } from '../geom';

const { Body } = Matter;

export type DamageCause = 'impact' | 'fire' | 'energy' | 'heat' | 'strength' | 'shatter' | 'eaten';
export type Blame = 'character' | 'user' | 'world';

export interface EnvHost {
  physics: PhysicsWorld;
  particles: Particles;
  bus: EventBus;
  now(): number;
  /** called when a prop's look changes so its drawing must be rendered by the sim */
  onVisualChange(): void;
  /** called after a prop has been removed from physics because it was destroyed */
  onDestroyed(p: Prop): void;
  /** heat felt by the character this frame (0..1+) */
  characterBox(): { x: number; y: number; w: number; h: number } | null;
  onHeatExposure(intensity: number, dt: number, source: Prop): void;
}

/** cause → per-material multiplier */
function causeFactor(p: Prop, cause: DamageCause) {
  const M = MATERIALS[p.material];
  switch (cause) {
    case 'fire':
      return M.flammability > 0 ? 1 : 0;
    case 'heat':
      return p.material === 'ice' ? 2.5 : p.material === 'food' ? 0.6 : 0;
    case 'energy':
      return (p.material === 'rubber' ? 0.35 : p.material === 'metal' ? 0.5 : 1) * (p.frozen > 0 ? 2.5 : 1) * (p.material === 'glass' || p.material === 'ice' ? 2 : 1);
    case 'impact':
    case 'strength':
    case 'shatter':
      return M.brittleness * (p.frozen > 0 ? 2.5 : 1);
    case 'eaten':
      return 10;
  }
}

export class Environment {
  private acc = 0;

  constructor(private h: EnvHost) {}

  private blame(p: Prop, by: Blame) {
    p.lastCause = { by, t: this.h.now() };
  }

  private kindOf(p: Prop) {
    return p.kind === 'decor' ? 'doodle' : p.kind;
  }

  // ---------------------------------------------------------------- heat & fire
  /** Add heat to an object (fire projectile, flames nearby, hot metal…). */
  heat(p: Prop, amount: number, by: Blame) {
    if (p.removed) return;
    const M = MATERIALS[p.material];
    this.blame(p, by);
    if (p.frozen > 0) {
      p.frozen = Math.max(0, p.frozen - amount * 14);
      this.steam(p);
      if (p.frozen <= 0) this.thaw(p);
      return;
    }
    p.temperature = clamp(p.temperature + amount * (1 - M.heatResistance), 0, 1.5);
    if (p.material === 'ice') this.damage(p, amount * 6, 'heat', by);
    if (M.flammability > 0 && p.burning <= 0 && p.temperature >= M.ignition) this.ignite(p, by);
    if (p.material === 'metal' && p.temperature > 0.3) this.h.onVisualChange();
  }

  ignite(p: Prop, by: Blame) {
    if (p.burning > 0 || p.removed || MATERIALS[p.material].flammability <= 0) return;
    p.burning = 0.001;
    p.temperature = Math.max(p.temperature, MATERIALS[p.material].ignition);
    this.blame(p, by);
    this.h.onVisualChange();
    const c = this.h.physics.center(p);
    this.h.particles.emit(c.x, c.y, { kind: 'glow', count: 14, color: ['#f97316', '#facc15'], speed: 120, life: 0.5, size: 10 });
    if (p.kind !== 'debris') this.h.bus.emit({ type: 'object.ignited', obj: p.key, kind: this.kindOf(p), material: p.material, byCharacter: by === 'character' });
  }

  extinguish(p: Prop) {
    if (p.burning <= 0) return;
    p.burning = 0;
    p.temperature = Math.min(p.temperature, 0.2);
    this.steam(p);
    this.h.bus.emit({ type: 'object.extinguished', obj: p.key });
  }

  // ---------------------------------------------------------------- ice
  freeze(p: Prop, seconds: number, by: Blame) {
    if (p.removed) return;
    this.blame(p, by);
    if (p.burning > 0) {
      this.extinguish(p);
      return;
    }
    if (p.material === 'ice') return;
    p.temperature = 0;
    const wasFrozen = p.frozen > 0;
    p.frozen = Math.max(p.frozen, seconds);
    if (!p.isStatic && p.bodies[0] && !p.bodies[0].isStatic) Body.setStatic(p.bodies[0], true);
    for (const b of p.bodies) b.friction = 0.02; // slippery
    this.h.onVisualChange();
    if (!wasFrozen) this.h.bus.emit({ type: 'object.frozen', obj: p.key, byCharacter: by === 'character' });
  }

  thaw(p: Prop) {
    p.frozen = 0;
    const M = MATERIALS[p.material];
    for (const b of p.bodies) b.friction = M.friction;
    if (!p.isStatic && p.bodies[0]?.isStatic) Body.setStatic(p.bodies[0], false);
    this.h.onVisualChange();
    this.h.bus.emit({ type: 'object.thawed', obj: p.key });
  }

  /** Build a temporary platform of ice (used by the ice power). */
  icePlatform(x: number, y: number, w: number): Prop {
    const pts: StrokePoint[] = [];
    for (let i = 0; i <= 10; i++) pts.push({ x: x - w / 2 + (w * i) / 10, y: y + Math.sin(i * 1.7) * 1.5, p: 0.5 });
    const item: StrokeItem = { id: `ice${Math.random().toString(36).slice(2, 7)}`, kind: 'stroke', tool: 'pencil', color: '#38bdf8', size: 3, opacity: 1, points: pts };
    const p = this.h.physics.createTransient([item], { kind: 'platform', material: 'ice', shape: 'rect', isStatic: true, life: 22, bbox: { x: x - w / 2, y: y - 7, w, h: 14 } });
    this.h.particles.emit(x, y, { kind: 'shard', count: 18, color: ['#bae6fd', '#e0f2fe'], speed: 140, life: 0.6, size: 8, jitter: w });
    this.h.onVisualChange();
    return p;
  }

  // ---------------------------------------------------------------- damage
  /**
   * The one place objects take damage. Returns the damage actually applied.
   */
  damage(p: Prop, amount: number, cause: DamageCause, by: Blame): number {
    if (p.removed || amount <= 0 || p.kind === 'decor') return 0;
    const eff = amount * causeFactor(p, cause);
    if (eff <= 0.01) return 0;
    this.blame(p, by);
    p.durability -= eff;
    const before = p.cracks;
    p.cracks = clamp(1 - p.durability / p.maxDurability, 0, 1);
    if (p.cracks > 0.05 && before <= 0.05) this.h.onVisualChange();
    if (eff > p.maxDurability * 0.08 && p.kind !== 'debris') this.h.bus.emit({ type: 'object.damaged', obj: p.key, kind: this.kindOf(p), amount: eff, cause });
    // metal dents but is never destroyed by ordinary means
    if (p.material === 'metal') {
      p.durability = Math.max(p.maxDurability * 0.15, p.durability);
      return eff;
    }
    if (p.durability <= 0) this.destroy(p, p.frozen > 0 && cause !== 'fire' ? 'shatter' : cause, by);
    return eff;
  }

  /** Impact between bodies: damage only above the material's threshold. */
  impact(p: Prop, speed: number, otherMass: number, by: Blame) {
    if (p.isStatic && p.frozen <= 0 && p.kind !== 'platform') return;
    const M = MATERIALS[p.material];
    const thr = p.frozen > 0 ? M.impactThreshold * 0.45 : M.impactThreshold;
    if (speed <= thr) return;
    const massF = clamp(Math.sqrt(Math.max(0.5, otherMass)) / 3, 0.3, 3);
    this.damage(p, Math.pow(speed - thr, 1.3) * massF, 'impact', by);
  }

  destroy(p: Prop, cause: DamageCause, by: Blame) {
    if (p.removed) return;
    const M = MATERIALS[p.material];
    const c = this.h.physics.center(p);
    const v = p.bodies[0] ? { x: p.bodies[0].velocity.x, y: p.bodies[0].velocity.y } : { x: 0, y: 0 };
    const P = this.h.particles;
    const mode = cause === 'shatter' ? 'shatter' : cause === 'eaten' ? 'eaten' : cause === 'fire' && M.flammability > 0 ? 'ash' : M.destruction;
    this.h.physics.removeProp(p);
    switch (mode) {
      case 'ash':
        P.emit(c.x, c.y, { kind: 'smoke', count: 22, color: ['#57534e', '#78716c'], speed: 70, life: 1.8, size: 20, gravity: -40, jitter: p.bbox.w * 0.6 });
        P.emit(c.x, c.y + p.bbox.h * 0.3, { kind: 'glow', count: 26, color: ['#a8a29e', '#57534e', '#f97316'], speed: 90, life: 1.4, size: 5, gravity: 140, jitter: p.bbox.w });
        if (p.material === 'wood') this.fragments(p, 4, v, '#3f2a1a', 0.5);
        break;
      case 'shatter':
        P.emit(c.x, c.y, { kind: 'shard', count: 30, color: [M.debris, '#e0f2fe', '#ffffff'], speed: 320, life: 0.9, size: 12, gravity: 600, jitter: p.bbox.w * 0.5 });
        this.fragments(p, 6, v, p.frozen > 0 ? '#38bdf8' : undefined, 0.6);
        break;
      case 'melt':
        P.emit(c.x, c.y, { kind: 'glow', count: 26, color: ['#7dd3fc', '#bae6fd'], speed: 80, life: 1, size: 6, gravity: 400, jitter: p.bbox.w });
        break;
      case 'pop':
        P.ring(c.x, c.y, '#f472b6', Math.max(p.bbox.w, 40), 0.4);
        this.fragments(p, 3, v, undefined, 0.5);
        break;
      case 'eaten':
        P.emit(c.x, c.y, { kind: 'glow', count: 10, color: ['#84cc16', '#facc15'], speed: 90, life: 0.5, size: 5, gravity: 300 });
        break;
      case 'crumble':
        P.emit(c.x, c.y, { kind: 'smoke', count: 14, color: '#a8a29e', speed: 80, life: 1, size: 16, jitter: p.bbox.w * 0.5 });
        this.fragments(p, 6, v, undefined, 0.7);
        break;
      default:
        P.emit(c.x, c.y, { kind: 'spark', count: 16, color: [M.debris, '#a16207'], speed: 260, life: 0.5 });
        this.fragments(p, 5, v, p.char > 0.3 ? '#3f2a1a' : undefined, 0.8);
    }
    this.h.onDestroyed(p);
    if (p.kind !== 'debris') this.h.bus.emit({ type: 'object.destroyed', obj: p.key, kind: this.kindOf(p), material: p.material, cause, byCharacter: by === 'character', byUser: by === 'user', x: c.x, y: c.y });
  }

  /**
   * Break the object's *own strokes* into pieces: each piece keeps the
   * hand-drawn lines that fell inside one cell of a grid over the object.
   */
  private fragments(p: Prop, maxPieces: number, v: Vec, tint: string | undefined, sizeMul: number) {
    if (p.transient) return;
    const b = p.bodies[0];
    const angle = b && !p.isStatic ? b.angle : 0;
    const centre = this.h.physics.center(p);
    // world-space polylines of the drawing (account for rotation)
    const cos = Math.cos(angle),
      sin = Math.sin(angle);
    const toWorld = (q: Vec): Vec => {
      if (p.isStatic) return q;
      const dx = q.x - p.origin.x,
        dy = q.y - p.origin.y;
      return { x: centre.x + dx * cos - dy * sin, y: centre.y + dx * sin + dy * cos };
    };
    const lines: { pts: Vec[]; it: Item }[] = [];
    for (const it of p.items) {
      const raw = it.kind === 'stroke' ? it.points : it.kind === 'shape' ? shapePoints(it) : [];
      if (raw.length < 2) continue;
      // densify so cells catch pieces of long straight edges
      const pts: Vec[] = [];
      for (let i = 1; i < raw.length; i++) {
        const a = raw[i - 1],
          c = raw[i];
        const n = Math.max(1, Math.ceil(dist(a, c) / 4));
        for (let k = 0; k < n; k++) pts.push(toWorld({ x: a.x + ((c.x - a.x) * k) / n, y: a.y + ((c.y - a.y) * k) / n }));
      }
      pts.push(toWorld(raw[raw.length - 1]));
      lines.push({ pts, it });
    }
    if (!lines.length) return;
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (const l of lines)
      for (const q of l.pts) {
        x0 = Math.min(x0, q.x);
        y0 = Math.min(y0, q.y);
        x1 = Math.max(x1, q.x);
        y1 = Math.max(y1, q.y);
      }
    const cols = maxPieces >= 6 ? 3 : 2,
      rows = maxPieces >= 4 ? 2 : 1;
    const cw = (x1 - x0) / cols || 1,
      ch = (y1 - y0) / rows || 1;
    let made = 0;
    for (let cx = 0; cx < cols; cx++) {
      for (let cy = 0; cy < rows; cy++) {
        if (made >= maxPieces || this.h.physics.props.filter((q) => q.kind === 'debris').length > 40) return;
        const bx0 = x0 + cx * cw,
          by0 = y0 + cy * ch;
        const inCell = (q: Vec) => q.x >= bx0 && q.x <= bx0 + cw && q.y >= by0 && q.y <= by0 + ch;
        const pieces: StrokeItem[] = [];
        for (const l of lines) {
          let run: StrokePoint[] = [];
          const size = l.it.kind === 'text' ? 2 : l.it.size;
          const flush = () => {
            if (run.length >= 2) pieces.push({ id: 'd', kind: 'stroke', tool: 'pencil', color: tint ?? l.it.color, size, opacity: l.it.opacity, points: run });
            run = [];
          };
          for (const q of l.pts) (inCell(q) ? run.push({ x: q.x, y: q.y, p: 0.5 }) : flush());
          flush();
        }
        if (!pieces.length) continue;
        const w = Math.max(6, cw * sizeMul),
          hh = Math.max(6, ch * sizeMul);
        const frag = this.h.physics.createTransient(pieces, {
          kind: 'debris',
          material: p.material,
          shape: 'rect',
          isStatic: false,
          life: 7 + Math.random() * 3,
          collideChar: false,
          bbox: { x: bx0 + (cw - w) / 2, y: by0 + (ch - hh) / 2, w, h: hh },
        });
        frag.char = p.char;
        const fb = frag.bodies[0];
        const out = { x: bx0 + cw / 2 - (x0 + x1) / 2, y: by0 + ch / 2 - (y0 + y1) / 2 };
        const d = Math.hypot(out.x, out.y) || 1;
        Body.setVelocity(fb, { x: v.x * 0.6 + (out.x / d) * (2 + Math.random() * 3), y: v.y * 0.6 + (out.y / d) * 2 - 3 - Math.random() * 2 });
        Body.setAngularVelocity(fb, (Math.random() - 0.5) * 0.3);
        made++;
      }
    }
    if (made) this.h.onVisualChange();
  }

  private steam(p: Prop) {
    const c = this.h.physics.center(p);
    this.h.particles.emit(c.x, c.y, { kind: 'smoke', count: 12, color: '#e2e8f0', speed: 60, life: 1.2, size: 18, gravity: -60, jitter: p.bbox.w * 0.5 });
  }

  // ---------------------------------------------------------------- update
  update(dt: number) {
    const ph = this.h.physics;
    const P = this.h.particles;
    const props = ph.props;
    const charBox = this.h.characterBox();

    for (const p of props.slice()) {
      if (p.removed) continue;
      const M = MATERIALS[p.material];
      // transient lifetime (debris, ice platforms)
      if (p.transient) {
        p.transient.life -= dt * (p.material === 'ice' ? 1 + p.temperature * 4 : 1);
        if (p.transient.life <= 0) {
          ph.removeProp(p);
          this.h.onVisualChange();
          continue;
        }
      }
      // frozen countdown
      if (p.frozen > 0) {
        p.frozen -= dt;
        if (Math.random() < dt * 1.5) {
          const bb = ph.aabb(p);
          P.emit(bb.x + Math.random() * bb.w, bb.y + Math.random() * bb.h, { kind: 'shard', count: 1, color: '#bae6fd', speed: 10, life: 0.6, size: 6 });
        }
        if (p.frozen <= 0) this.thaw(p);
      }
      // burning: consumes durability, chars, emits flames, heats neighbours
      if (p.burning > 0) {
        p.burning += dt;
        p.temperature = Math.max(p.temperature, M.ignition + 0.2);
        p.char = clamp(p.char + dt * M.burnRate * 1.3, 0, 1);
        const bb = ph.aabb(p);
        const flames = Math.min(3, 1 + bb.w / 60);
        if (Math.random() < dt * 30) P.emit(bb.x + Math.random() * bb.w, bb.y + bb.h * (0.2 + Math.random() * 0.7), { kind: 'glow', count: Math.ceil(flames), color: ['#fb923c', '#f97316', '#facc15', '#ef4444'], speed: 60, angle: -Math.PI / 2, spread: 0.6, life: 0.7, size: 10, gravity: -140 });
        if (Math.random() < dt * 5) P.emit(bb.x + Math.random() * bb.w, bb.y, { kind: 'smoke', count: 1, color: '#57534e', speed: 30, life: 1.8, size: 16, gravity: -60 });
        const by = p.lastCause?.by ?? 'world';
        this.damage(p, M.burnRate * p.maxDurability * dt, 'fire', by);
        if (p.removed) continue;
      } else if (p.temperature > 0) {
        p.temperature = Math.max(0, p.temperature - dt * (p.material === 'metal' ? 0.05 : 0.12));
      }
    }

    // heat spread and hazards — every 0.2 s is plenty
    this.acc += dt;
    if (this.acc < 0.2) return;
    const step = this.acc;
    this.acc = 0;
    const hot = props.filter((p) => !p.removed && (p.burning > 0 || (p.material === 'metal' && p.temperature > 0.45)));
    for (const src of hot) {
      const a = ph.aabb(src);
      const power = src.burning > 0 ? 0.5 : (src.temperature - 0.4) * 0.6;
      for (const q of props) {
        if (q === src || q.removed || q.kind === 'decor' || q.kind === 'debris') continue;
        const b = ph.aabb(q);
        const gap = Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w), Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h));
        if (gap > 36) continue;
        // only flammable neighbours really pick up enough heat to catch
        this.heat(q, power * step * (1 - gap / 40) * (0.4 + MATERIALS[q.material].flammability), src.lastCause?.by ?? 'world');
      }
      if (charBox) {
        const gap = Math.max(0, Math.max(a.x, charBox.x) - Math.min(a.x + a.w, charBox.x + charBox.w), Math.max(a.y, charBox.y) - Math.min(a.y + a.h, charBox.y + charBox.h));
        if (gap < 22) this.h.onHeatExposure(power * (1 - gap / 22) * 1.6, step, src);
      }
    }
  }
}
