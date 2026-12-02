/**
 * Superpowers. Every power has: activation, visual feedback, a physical
 * effect on the shared Matter world, environmental consequences through the
 * Environment pipeline (heat, freezing, damage, destruction), interactions
 * with other powers, a stamina cost and a cooldown. Proficiency grows with
 * use and scales strength, range and reliability.
 *
 * Interactions (all emerge from the shared environment):
 *   fire → frozen object   thaws it (steam)        ice → burning object  puts it out
 *   blast → frozen object  shatters it              gravity + blast      floating objects fly far
 *   gravity release        objects fall & break     shield               absorbs impacts & heat
 *   ice platform + fire    melts away               speed                momentum collisions
 */
import Matter from 'matter-js';
import type { AbilityId, Vec } from './types';
import type { Simulation } from './sim';
import type { Prop } from './physics';
import { ABILITY_INFO } from './personality';
import { MATERIALS } from './world/materials';
import { clamp, dist } from './geom';

const { Body, Query, Bounds } = Matter;

export const COOLDOWN: Record<AbilityId, number> = {
  flight: 10,
  teleport: 9,
  energyBlast: 4.5,
  superSpeed: 9,
  superStrength: 7,
  shield: 8,
  fire: 6,
  ice: 6,
  gravity: 12,
  invisibility: 14,
};

/** stamina needed to start each power */
export const COST: Record<AbilityId, number> = {
  flight: 0.15,
  teleport: 0.2,
  energyBlast: 0.12,
  superSpeed: 0.18,
  superStrength: 0.18,
  shield: 0.1,
  fire: 0.12,
  ice: 0.12,
  gravity: 0.25,
  invisibility: 0.1,
};

interface Projectile {
  kind: 'energy' | 'ice' | 'fire';
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  power: number;
  ox: number;
  oy: number;
}

export interface AbilityPlan {
  id: AbilityId;
  score: number;
  target?: Prop;
  point?: Vec;
  mode?: 'build';
}

interface Active {
  id: AbilityId;
  t: number;
  phase: number;
  target?: Prop;
  point?: Vec;
  mode?: 'build';
  fired: boolean;
  power: number;
}

export class AbilitySystem {
  cooldown = {} as Record<AbilityId, number>;
  active: Active | null = null;
  projectiles: Projectile[] = [];
  shieldT = 0;
  shieldEnergy = 0;
  floatT = 0;
  floatCenter: Vec = { x: 0, y: 0 };
  invisT = 0;
  speedT = 0;

  constructor(private sim: Simulation) {
    for (const id of Object.keys(COOLDOWN) as AbilityId[]) this.cooldown[id] = 2 + Math.random() * 4;
  }

  affinity(id: AbilityId) {
    return this.sim.profile()?.abilities.find((a) => a.id === id)?.affinity ?? 0;
  }
  proficiency(id: AbilityId) {
    return this.sim.profile()?.abilities.find((a) => a.id === id)?.proficiency ?? 0;
  }
  private power(id: AbilityId) {
    return 0.7 + this.proficiency(id) * 0.6;
  }
  private stamina() {
    return this.sim.mind?.body.stamina ?? 1;
  }

  usable(id: AbilityId) {
    return this.affinity(id) >= 0.5 && this.cooldown[id] <= 0 && !this.active && this.stamina() >= COST[id];
  }

  get busy() {
    return !!this.active;
  }

  get protection() {
    return this.shieldT > 0 ? 0.85 : 0;
  }

  /** Context-aware usefulness of each usable power right now. */
  plans(): AbilityPlan[] {
    const c = this.sim.creature;
    if (!c) return [];
    const out: AbilityPlan[] = [];
    const me = c.center();
    const ph = this.sim.physics;
    const dyn = ph.props.filter((p) => !p.isStatic && p.bodies.length && !p.heldBy && p.kind !== 'debris' && p.kind !== 'decor');
    const nearest = (minD: number, maxD: number, dyMax = 260, filter: (p: Prop) => boolean = () => true) => {
      let best: Prop | undefined;
      let bd = Infinity;
      for (const p of dyn) {
        if (!filter(p)) continue;
        const pc = ph.center(p);
        const d = Math.abs(pc.x - me.x);
        if (d < minD || d > maxD || Math.abs(pc.y - me.y) > dyMax) continue;
        if (d < bd) (bd = d), (best = p);
      }
      return best;
    };
    const cursor = this.sim.cursor;
    const cursorNear = cursor.active && dist(cursor, me) < 260;
    const reach = c.jumpReach();
    for (const id of Object.keys(COOLDOWN) as AbilityId[]) {
      if (!this.usable(id)) continue;
      let plan: AbilityPlan | null = null;
      switch (id) {
        case 'energyBlast': {
          // learned caution: keep a safe distance after hurting itself
          const minD = 110 + Math.max(0, -(this.sim.prefIndex().get('ability:energyBlast') ?? 0)) * 60;
          const t = nearest(minD, 700);
          if (t) plan = { id, score: t.frozen > 0 ? 1.2 : 0.8, target: t };
          break;
        }
        case 'fire': {
          const t = nearest(80, 480, 260, (p) => p.burning <= 0);
          if (t) plan = { id, score: t.frozen > 0 ? 1.3 : MATERIALS[t.material].flammability > 0 ? 0.8 : 0.35, target: t };
          break;
        }
        case 'ice': {
          const burning = ph.props.find((p) => p.burning > 0 && dist(ph.center(p), me) < 600);
          if (burning) {
            plan = { id, score: 1.6, target: burning };
            break;
          }
          // an ice step to reach a spot too high to jump to
          const high = this.sim.highSpots().find((s) => me.y - s.y > reach + 10 && me.y - s.y < reach * 2 && Math.abs(s.x - me.x) < 500);
          if (high && !this.sim.abilities.usable('flight')) {
            plan = { id, score: 1, point: { x: (me.x + high.x) / 2, y: c.feetY() - reach * 0.75 }, mode: 'build' };
            break;
          }
          const t = nearest(90, 600, 400);
          if (t) plan = { id, score: t.bodies[0].speed > 3 ? 1.1 : 0.5, target: t };
          break;
        }
        case 'superStrength': {
          const t = nearest(0, 420, 120);
          if (t) plan = { id, score: 0.8, target: t };
          // fragile static obstacles can be smashed
          const wall = ph.props.find((p) => p.isStatic && (p.kind === 'wall' || p.kind === 'obstacle') && MATERIALS[p.material].brittleness >= 0.8 && Math.abs(ph.center(p).x - me.x) < 260);
          if (wall && (!plan || Math.random() < 0.5)) plan = { id, score: 0.7, target: wall };
          break;
        }
        case 'superSpeed': {
          const far = cursor.active ? Math.abs(cursor.x - me.x) : 0;
          plan = { id, score: far > 450 ? 1.2 : 0.35, point: cursor.active && far > 450 ? { x: cursor.x, y: cursor.y } : undefined };
          break;
        }
        case 'flight': {
          const high = this.sim.highSpots().find((s) => me.y - s.y > reach + 10 && Math.abs(s.x - me.x) < 900);
          plan = high ? { id, score: 1.1, point: high } : { id, score: 0.25, point: { x: clamp(me.x + (Math.random() - 0.5) * 700, 80, 1520), y: 200 + Math.random() * 200 } };
          break;
        }
        case 'teleport': {
          const high = this.sim.highSpots().find((s) => me.y - s.y > reach);
          const pt = high ?? { x: clamp(me.x + (Math.random() < 0.5 ? -1 : 1) * (400 + Math.random() * 400), 80, 1520), y: me.y };
          plan = { id, score: high ? 0.9 : 0.35, point: pt };
          break;
        }
        case 'shield': {
          let threat = 0;
          for (const p of dyn) if (dist(p.bodies[0].position, me) < 300 && p.bodies[0].speed > 4) threat += 1;
          const heat = (this.sim.brain?.percept?.hazardNear ?? 0) > 0.3 ? 1 : 0;
          plan = { id, score: threat ? 1.6 : heat ? 1 : cursorNear && cursor.speed > 1200 ? 1.1 : 0.15 };
          break;
        }
        case 'gravity': {
          const n = dyn.filter((p) => dist(ph.center(p), me) < 480).length;
          if (n >= 1) plan = { id, score: 0.4 + n * 0.25 };
          break;
        }
        case 'invisibility':
          plan = { id, score: cursorNear ? 0.9 : 0.2 };
          break;
      }
      if (plan) {
        plan.score *= 0.6 + this.affinity(id) * 0.8;
        out.push(plan);
      }
    }
    return out;
  }

  start(plan: AbilityPlan) {
    if (!this.usable(plan.id)) return false;
    this.sim.mind?.body.exert(COST[plan.id]);
    this.active = { id: plan.id, t: 0, phase: 0, target: plan.target, point: plan.point, mode: plan.mode, fired: false, power: this.power(plan.id) };
    return true;
  }

  cancel() {
    const c = this.sim.creature;
    if (this.active && c) {
      c.forceAnim = null;
      c.flying = false;
      c.floatUp = 0;
      if (c.carrying) {
        c.carrying.heldBy = false;
        c.carrying = null;
      }
    }
    this.active = null;
  }

  private finish(success = true, reason = '') {
    const a = this.active!;
    this.cooldown[a.id] = COOLDOWN[a.id] * (0.85 + Math.random() * 0.3) * (success ? 1 : 0.5);
    const c = this.sim.creature;
    if (c) {
      c.forceAnim = null;
      c.actionAnim = null;
    }
    this.active = null;
    if (success) this.sim.onAbilityUsed(a.id, a.target?.key);
    else this.sim.bus.emit({ type: 'character.ability_failed', ability: a.id, reason });
    // practice makes better, whether it worked or not
    this.sim.practise(a.id, success ? 0.04 : 0.02);
  }

  private hand(): Vec {
    return this.sim.creature!.rig.joints.handR;
  }

  /** Runs the active ability. Returns true while still running. */
  tick(dt: number): boolean {
    const a = this.active;
    const c = this.sim.creature;
    if (!a || !c) return false;
    a.t += dt;
    const P = this.sim.particles;
    const env = this.sim.env;
    const hue = ABILITY_INFO[a.id].hue;
    const targetC = a.target && !a.target.removed ? this.sim.physics.center(a.target) : null;
    if (targetC) c.face(targetC.x - c.center().x);
    c.stop();

    switch (a.id) {
      case 'energyBlast':
      case 'fire':
      case 'ice': {
        if (a.id === 'ice' && a.mode === 'build') {
          c.forceAnim = 'cast';
          if (a.t > 0.4 && !a.fired) {
            a.fired = true;
            const pt = a.point!;
            env.icePlatform(pt.x, pt.y, 90 + this.proficiency('ice') * 60);
            this.sim.bus.emit({ type: 'object.frozen', obj: 'ice-platform', byCharacter: true });
          }
          if (a.t > 0.8) this.finish();
          return true;
        }
        c.forceAnim = 'cast';
        const charge = a.id === 'fire' ? 0.3 : 0.45;
        const h = this.hand();
        if (a.t < charge) {
          P.emit(h.x, h.y, { kind: 'glow', count: 2, color: hue, speed: 40, life: 0.3, size: 7, jitter: 26 });
          c.glow = Math.max(c.glow, 0.4);
          return true;
        }
        if (!a.fired) {
          a.fired = true;
          if (!targetC) {
            this.finish(false, 'target gone');
            return false;
          }
          const dx = targetC.x - h.x,
            dy = targetC.y - h.y;
          const d = Math.hypot(dx, dy) || 1;
          // less practised powers are less accurate
          const spread = (1 - this.proficiency(a.id)) * 0.12 * (Math.random() - 0.5);
          const ang = Math.atan2(dy, dx) + spread;
          const sp = a.id === 'fire' ? 560 : a.id === 'ice' ? 760 : 900;
          this.projectiles.push({ kind: a.id === 'fire' ? 'fire' : a.id === 'ice' ? 'ice' : 'energy', x: h.x, y: h.y, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, life: 1.6, power: a.power, ox: h.x, oy: h.y });
          P.ring(h.x, h.y, hue, 26, 0.35);
          void d;
        }
        if (a.id === 'fire' && a.t < charge + 0.55 && targetC) {
          const ang = Math.atan2(targetC.y - h.y, targetC.x - h.x);
          P.emit(h.x, h.y, { kind: 'glow', count: 4, color: ['#fb923c', '#f97316', '#facc15', '#ef4444'], speed: 420, angle: ang, spread: 0.35, life: 0.45, size: 9, drag: 1 });
          // the flame stream itself heats what's right in front of the hand
          for (const p of this.sim.physics.props) {
            if (p.removed || p.kind === 'decor' || p.kind === 'debris') continue;
            const bb = this.sim.physics.aabb(p);
            const fx = h.x + Math.cos(ang) * 60,
              fy = h.y + Math.sin(ang) * 60;
            if (fx > bb.x - 30 && fx < bb.x + bb.w + 30 && fy > bb.y - 30 && fy < bb.y + bb.h + 30) env.heat(p, dt * 1.2 * a.power, 'character');
          }
        }
        if (a.t > charge + (a.id === 'fire' ? 0.6 : 0.35)) this.finish();
        return true;
      }
      case 'superStrength': {
        const t = a.target;
        if (!t || t.removed) {
          this.finish(false, 'target gone');
          return false;
        }
        const tc = this.sim.physics.center(t);
        const bb = this.sim.physics.aabb(t);
        if (a.phase === 0) {
          const side = tc.x > c.center().x ? -1 : 1;
          const reach = c.moveToward(tc.x + side * (bb.w / 2 + c.w * 0.6), 260, 18);
          if (reach < 20 || a.t > 4) {
            a.phase = t.isStatic ? 3 : 1;
            a.t = 0;
          }
          return true;
        }
        if (a.phase === 3) {
          // smash a fragile static obstacle
          c.forceAnim = 'throw';
          if (a.t > 0.25 && !a.fired) {
            a.fired = true;
            env.damage(t, 26 * a.power, 'strength', 'character');
            P.emit(tc.x, tc.y, { kind: 'spark', count: 16, color: [hue, '#ffffff'], speed: 300, life: 0.4 });
            P.ring(tc.x, tc.y, hue, 60, 0.4);
          }
          if (a.t > 0.6) this.finish();
          return true;
        }
        const capacity = 22 + this.proficiency('superStrength') * 60;
        const mass = this.sim.physics.mass(t);
        if (a.phase === 1) {
          c.stop();
          c.forceAnim = 'lift';
          if (mass > capacity) {
            // straining against something too heavy
            if (Math.random() < dt * 10) P.emit(c.headPos().x, c.headPos().y - 10, { kind: 'glow', count: 1, color: '#94a3b8', speed: 40, life: 0.4, size: 5 });
            if (a.t > 1.1) {
              this.finish(false, 'too heavy');
              return false;
            }
            return true;
          }
          if (a.t > 0.25 && !c.carrying) {
            c.carrying = t;
            t.heldBy = true;
            P.emit(tc.x, tc.y, { kind: 'glow', count: 14, color: hue, speed: 120, life: 0.5, size: 8 });
          }
          if (a.t > 1.1) {
            a.phase = 2;
            a.t = 0;
          }
          return true;
        }
        c.forceAnim = 'throw';
        if (a.t > 0.18 && c.carrying) {
          const b = c.carrying.bodies[0];
          c.carrying.heldBy = false;
          c.carrying.lastCause = { by: 'character', t: this.sim.time };
          c.carrying = null;
          Body.setVelocity(b, { x: c.facing * 13 * a.power, y: -10 });
          Body.setAngularVelocity(b, c.facing * 0.25);
          P.emit(b.position.x, b.position.y, { kind: 'spark', count: 12, color: hue, speed: 300, life: 0.4 });
        }
        if (a.t > 0.5) this.finish();
        return true;
      }
      case 'superSpeed': {
        this.speedT = 2.6;
        c.speedMul = 2.6 + this.proficiency('superSpeed') * 1.2;
        const goal = a.point ?? { x: clamp(c.center().x + c.facing * 700, 60, 1540), y: 0 };
        c.forceAnim = null;
        const d = c.moveToward(goal.x, 320, 30);
        c.face(goal.x - c.center().x);
        this.sim.mind?.body.exert(dt * 0.06);
        if (Math.random() < 0.6) P.emit(c.center().x, c.feetY() - 4, { kind: 'smoke', count: 1, color: '#94a3b8', speed: 30, life: 0.5, size: 12 });
        if (d < 40 || a.t > 2.6) {
          c.speedMul = 1;
          this.finish();
        }
        return true;
      }
      case 'flight': {
        const goal = a.point!;
        if (a.phase === 0) {
          c.flying = true;
          c.flyTarget = { x: goal.x, y: goal.y - c.h * 0.6 };
          a.phase = 1;
          P.ring(c.center().x, c.feetY(), hue, 50, 0.5);
        }
        // flying is tiring; running out of stamina means dropping out of the sky
        const body = this.sim.mind?.body;
        body?.exert(dt * 0.14 * (1.3 - this.proficiency('flight') * 0.5));
        P.emit(c.center().x, c.feetY(), { kind: 'glow', count: 2, color: [hue, '#e9d5ff'], speed: 60, angle: Math.PI / 2, spread: 0.8, life: 0.5, size: 7 });
        const arrived = dist(c.center(), c.flyTarget!) < 24;
        if (body && body.stamina <= 0.01) {
          c.flying = false;
          c.flyTarget = null;
          this.finish(false, 'exhausted mid-air');
          return false;
        }
        if (arrived || a.t > 5) {
          c.flying = false;
          c.flyTarget = null;
          this.finish(arrived);
          return false;
        }
        return true;
      }
      case 'teleport': {
        if (a.phase === 0) {
          c.forceAnim = 'crouch';
          if (a.t > 0.25) {
            const dest = this.findTeleportSpot(a.point!);
            if (!dest) {
              // nowhere safe to land — fizzles
              P.emit(c.center().x, c.center().y, { kind: 'smoke', count: 8, color: '#a78bfa', speed: 50, life: 0.6, size: 12 });
              this.finish(false, 'no space');
              return false;
            }
            a.point = dest;
            a.phase = 1;
            a.t = 0;
            c.targetAlpha = 0;
            c.alpha = 0.3;
            const cc = c.center();
            P.emit(cc.x, cc.y, { kind: 'glow', count: 26, color: [hue, '#f5f3ff'], speed: 220, life: 0.5, size: 8, jitter: c.h * 0.6 });
            P.ring(cc.x, cc.y, hue, c.h * 0.8, 0.45);
          }
          return true;
        }
        if (a.phase === 1 && a.t > 0.18) {
          Body.setPosition(c.body, { x: a.point!.x, y: a.point!.y });
          Body.setVelocity(c.body, { x: 0, y: 0 });
          c.targetAlpha = 1;
          const cc = c.center();
          P.emit(cc.x, cc.y, { kind: 'glow', count: 26, color: [hue, '#f5f3ff'], speed: 160, life: 0.6, size: 8 });
          P.ring(cc.x, cc.y, hue, c.h * 0.7, 0.5);
          a.phase = 2;
          a.t = 0;
        }
        if (a.phase === 2) {
          c.forceAnim = 'land';
          if (a.t > 0.3) this.finish();
        }
        return true;
      }
      case 'shield': {
        c.forceAnim = 'shield';
        if (a.t < 0.05) {
          this.shieldT = 3.2 + this.proficiency('shield') * 2;
          this.shieldEnergy = 0.8 + this.proficiency('shield') * 0.8;
        }
        if (a.t > 1.2) {
          c.forceAnim = null;
          this.finish();
        }
        return true;
      }
      case 'gravity': {
        c.forceAnim = 'float';
        if (a.t < 0.05) {
          this.floatT = 3.6;
          this.floatCenter = c.center();
          P.ring(c.center().x, c.center().y, hue, 240, 0.9);
        }
        c.floatUp = a.t < 3.2 ? 1 : 0;
        if (a.t > 3.6) {
          c.floatUp = 0;
          c.forceAnim = null;
          this.finish();
        }
        return true;
      }
      case 'invisibility': {
        if (a.t < 0.05) {
          this.invisT = 5 + this.proficiency('invisibility') * 3;
          const cc = c.center();
          P.emit(cc.x, cc.y, { kind: 'glow', count: 18, color: ['#e2e8f0', '#c4b5fd'], speed: 90, life: 0.7, size: 9, jitter: c.h * 0.5 });
        }
        this.finish();
        return false;
      }
    }
    return false;
  }

  /** Find a free spot for the body near `p` (never inside objects or walls). */
  private findTeleportSpot(p: Vec): Vec | null {
    const c = this.sim.creature!;
    const bodies = this.sim.physics.solidBodies();
    const offsets = [
      [0, 0],
      [0, -40],
      [50, -20],
      [-50, -20],
      [0, -100],
      [100, 0],
      [-100, 0],
    ];
    for (const [ox, oy] of offsets) {
      const x = clamp(p.x + ox, 60, 1540);
      const y = p.y + oy - c.h / 2 - 8;
      const box = { min: { x: x - c.w / 2, y: y - c.h / 2 }, max: { x: x + c.w / 2, y: y + c.h / 2 } };
      if (box.min.y < 20) continue;
      const hits = Query.region(bodies, box).filter((b) => Bounds.overlaps(b.bounds, box) && b !== c.body);
      // precise check: any of the box corners/centre inside a body?
      const pts = [
        { x, y },
        { x: box.min.x + 2, y: box.min.y + 2 },
        { x: box.max.x - 2, y: box.min.y + 2 },
        { x: box.min.x + 2, y: box.max.y - 2 },
        { x: box.max.x - 2, y: box.max.y - 2 },
      ];
      if (!hits.length || !pts.some((q) => Query.point(hits, q).length)) return { x, y };
    }
    return null;
  }

  /** Always-on effects: projectiles, shield, gravity field, invisibility. */
  update(dt: number) {
    for (const id of Object.keys(this.cooldown) as AbilityId[]) this.cooldown[id] = Math.max(0, this.cooldown[id] - dt);
    const c = this.sim.creature;
    const P = this.sim.particles;
    const phys = this.sim.physics;
    const env = this.sim.env;

    for (const pr of this.projectiles) {
      pr.life -= dt;
      pr.x += pr.vx * dt;
      pr.y += pr.vy * dt;
      const col = pr.kind === 'fire' ? '#fb923c' : pr.kind === 'ice' ? '#7dd3fc' : '#d946ef';
      P.emit(pr.x, pr.y, { kind: 'glow', count: 1, color: col, speed: 20, life: 0.3, size: pr.kind === 'energy' ? 10 : 8 });
      const hitBody = phys.solidAt({ x: pr.x, y: pr.y }, c?.body);
      if (!hitBody && pr.life > 0) continue;
      pr.life = 0;
      const prop = hitBody ? phys.propOfBody(hitBody) : undefined;
      P.emit(pr.x, pr.y, { kind: pr.kind === 'ice' ? 'shard' : 'spark', count: 16, color: [col, '#ffffff'], speed: 260, life: 0.5, size: 10 });
      P.ring(pr.x, pr.y, col, 46, 0.4);
      if (pr.kind === 'energy') this.explode(pr, prop);
      else if (pr.kind === 'fire') {
        if (prop) env.heat(prop, 1.15 * pr.power, 'character'); // a direct hit reliably lights flammable things
        // splash heat to anything touching the impact point
        for (const q of phys.props) {
          if (q === prop || q.removed || q.kind === 'decor' || q.kind === 'debris') continue;
          if (dist(phys.center(q), { x: pr.x, y: pr.y }) < 70) env.heat(q, 0.3 * pr.power, 'character');
        }
        if (prop && MATERIALS[prop.material].flammability === 0 && prop.material !== 'ice' && prop.frozen <= 0) P.emit(pr.x, pr.y, { kind: 'smoke', count: 6, color: '#a8a29e', speed: 40, life: 0.8, size: 12 }); // fizzles on stone/metal
      } else if (prop) env.freeze(prop, 5 + this.proficiency('ice') * 4, 'character');
      if (prop) this.sim.onPropAffected(prop);
    }
    this.projectiles = this.projectiles.filter((p) => p.life > 0);

    // shield bubble deflects objects and spends energy doing so
    if (this.shieldT > 0 && c) {
      this.shieldT -= dt;
      const cc = c.center();
      const r = c.h * 0.7;
      for (const p of phys.props) {
        if (p.isStatic || !p.bodies[0] || p.heldBy) continue;
        const b = p.bodies[0];
        const dx = b.position.x - cc.x,
          dy = b.position.y - cc.y;
        const d = Math.hypot(dx, dy);
        const ab = phys.aabb(p);
        if (d < r + Math.max(ab.w, ab.h) / 2 && d > 1) {
          const sp = b.speed;
          Body.setVelocity(b, { x: (dx / d) * Math.max(5, sp * 0.8), y: (dy / d) * Math.max(5, sp * 0.8) - 2 });
          this.shieldEnergy -= 0.05 + sp * 0.02 * Math.sqrt(b.mass);
          P.emit(cc.x + (dx / d) * r, cc.y + (dy / d) * r, { kind: 'spark', count: 6, color: '#93c5fd', speed: 180, life: 0.35 });
        }
      }
      if (this.shieldEnergy <= 0) {
        this.shieldT = 0;
        P.ring(cc.x, cc.y, '#93c5fd', r * 1.3, 0.4);
        P.emit(cc.x, cc.y, { kind: 'shard', count: 20, color: ['#93c5fd', '#dbeafe'], speed: 220, life: 0.6, size: 8, jitter: r });
      }
    }

    // gravity field: a region where gravity is reversed; release → everything drops
    if (this.floatT > 0 && c) {
      this.floatT -= dt;
      const fc = this.floatCenter;
      for (const p of phys.props) {
        if (p.isStatic || !p.bodies[0] || p.heldBy || p.kind === 'debris') continue;
        const b = p.bodies[0];
        if (dist(b.position, fc) > 520) continue;
        if (this.floatT > 0.4) {
          const targetY = fc.y - 220 - (b.id % 3) * 60;
          Body.setVelocity(b, { x: b.velocity.x * 0.97 + Math.sin(this.sim.time * 2 + b.id) * 0.06, y: b.velocity.y * 0.9 + (targetY - b.position.y) * 0.006 - 0.6 });
          Body.setAngularVelocity(b, b.angularVelocity * 0.98 + 0.002);
          p.lastCause = { by: 'character', t: this.sim.time };
          if (Math.random() < 0.15) P.emit(b.position.x, b.bounds.max.y, { kind: 'glow', count: 1, color: '#818cf8', speed: 25, life: 0.6, size: 7 });
        }
      }
    }

    if (c) {
      if (this.invisT > 0) this.invisT -= dt;
      c.targetAlpha = this.invisT > 0 ? 0.08 : this.active?.id === 'teleport' && this.active.phase === 1 ? 0 : 1;
      if (this.speedT > 0) {
        this.speedT -= dt;
        if (this.speedT <= 0) c.speedMul = 1;
      }
    }
  }

  get invisible() {
    return this.invisT > 0;
  }

  /** energy blast impact: radial impulse + damage; can hurt the caster if too close */
  private explode(pr: Projectile, hit: Prop | undefined) {
    const phys = this.sim.physics;
    const env = this.sim.env;
    const R = 70 * pr.power;
    const at = { x: pr.x, y: pr.y };
    if (hit) env.damage(hit, 9 * pr.power, 'energy', 'character');
    for (const p of phys.props.slice()) {
      if (p.removed || p.kind === 'decor') continue;
      const b = p.bodies[0];
      if (!b || b.isStatic) continue;
      const d = dist(b.position, at);
      if (d > R + 30) continue;
      const k = 1 - d / (R + 30);
      const dx = (b.position.x - at.x) / (d || 1),
        dy = (b.position.y - at.y) / (d || 1);
      const dir = Math.hypot(pr.vx, pr.vy) || 1;
      Body.setVelocity(b, { x: b.velocity.x + (dx * 6 + (pr.vx / dir) * 6) * k * pr.power, y: b.velocity.y + (dy * 6 - 5) * k * pr.power });
      Body.setAngularVelocity(b, (Math.random() - 0.5) * 0.4);
      p.lastCause = { by: 'character', t: this.sim.time };
      if (p !== hit) env.damage(p, 4 * k * pr.power, 'energy', 'character');
    }
    // too close to yourself? you feel it
    const c = this.sim.creature;
    if (c) {
      const d = dist(c.center(), at);
      if (d < R + c.w) {
        const k = 1 - d / (R + c.w);
        Body.setVelocity(c.body, { x: c.body.velocity.x + Math.sign(c.center().x - at.x) * 6 * k, y: c.body.velocity.y - 4 * k });
        this.sim.hurtCharacter({ speed: 9 + 10 * k, mass: 6, area: 'torso', source: 'blast', self: true });
      }
    }
  }

  render(ctx: CanvasRenderingContext2D) {
    const c = this.sim.creature;
    if (this.shieldT > 0 && c) {
      const cc = c.center();
      const r = c.h * 0.7;
      const a = Math.min(1, this.shieldT * 2) * clamp(0.4 + this.shieldEnergy * 0.6, 0.3, 1);
      const g = ctx.createRadialGradient(cc.x, cc.y, r * 0.6, cc.x, cc.y, r);
      g.addColorStop(0, 'rgba(147,197,253,0)');
      g.addColorStop(0.85, `rgba(147,197,253,${0.18 * a})`);
      g.addColorStop(1, `rgba(96,165,250,${0.5 * a})`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cc.x, cc.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(96,165,250,${0.7 * a})`;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    if (this.floatT > 0 && c) {
      const cc = this.floatCenter;
      ctx.save();
      ctx.globalAlpha = Math.min(1, this.floatT) * 0.25;
      ctx.strokeStyle = '#818cf8';
      ctx.setLineDash([6, 10]);
      ctx.lineDashOffset = -this.sim.time * 40;
      ctx.lineWidth = 2;
      for (const r of [180, 300, 420]) {
        ctx.beginPath();
        ctx.arc(cc.x, cc.y, r, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
    for (const pr of this.projectiles) {
      const col = pr.kind === 'fire' ? '#f97316' : pr.kind === 'ice' ? '#38bdf8' : '#c026d3';
      ctx.fillStyle = col;
      ctx.globalAlpha = 0.9;
      ctx.beginPath();
      ctx.arc(pr.x, pr.y, pr.kind === 'energy' ? 7 : 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.arc(pr.x, pr.y, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }
}
