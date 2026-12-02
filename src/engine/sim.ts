/**
 * Simulation orchestrator. Owns the shared world (Matter physics, particles,
 * environment), the character's body (Creature), mind (Mind) and brain
 * (Brain), and the event bus that connects them.
 *
 * Event flow (each consequence has exactly one owner):
 *   physics collision ─► impact evaluation ─► PhysicalCondition (character)
 *                                            └► Environment.damage (objects)
 *   user input ───────► user.* event
 *   environment ──────► object.* events
 *   every event ──────► Mind.appraise  (feelings, relationship, memory)
 *                  └──► Brain.onEvent  (what to do about it)
 */
import Matter from 'matter-js';
import type { AbilityId, CharacterProfile, Experience, Item, Vec } from './types';
import { PhysicsWorld, SCENE_W, type Prop } from './physics';
import { Particles } from './particles';
import { Creature } from './creature';
import { Brain } from './behaviour';
import { AbilitySystem } from './abilities';
import type { Rig } from './rig';
import { drawRig } from './rig';
import { ABILITY_INFO } from './personality';
import type { MemoryInput } from './memory';
import { EventBus, type SimEvent } from './events';
import { Environment, type Blame } from './world/environment';
import { Mind } from './mind/mind';
import type { BodyArea } from './mind/condition';
import { EXPRESSION_LABEL } from './mind/expression';
import { useCharacter } from '../store/character';
import { useUI } from '../store/ui';
import { clamp, dist } from './geom';

const { Body, Events } = Matter;
const STEP_MS = 1000 / 60;

export interface Cursor extends Vec {
  active: boolean;
  lastMove: number;
  speed: number;
  lastActive: number;
}

export interface HurtInput {
  speed: number;
  mass: number;
  area: BodyArea;
  source: string;
  obj?: string;
  objKind?: string;
  byUser?: boolean;
  self?: boolean;
}

interface Grab {
  kind: 'char' | 'prop';
  prop?: Prop;
  off: Vec;
  pt: Vec;
  vel: Vec;
  last: Vec;
  t: number;
  rough: number;
  still: number;
  dragTick: number;
  heldTick: number;
}

export class Simulation {
  physics = new PhysicsWorld();
  particles = new Particles();
  bus = new EventBus();
  env: Environment;
  creature: Creature | null = null;
  mind: Mind | null = null;
  brain: Brain | null = null;
  abilities: AbilitySystem;
  time = 0;
  cursor: Cursor = { x: 0, y: 0, active: false, lastMove: -10, speed: 0, lastActive: -10 };
  awaken = 0;
  accent = '#8b5cf6';
  /** doc items that the simulation draws itself (character, moving/changed props, destroyed items) */
  hidden = new Set<string>();
  destroyedItems = new Set<string>();
  onHiddenChange?: () => void;
  /** items that are gone for good (eaten treats) — engine removes them from the drawing */
  onConsumed?: (itemIds: string[]) => void;
  private acc = 0;
  private statusT = 0;
  private saveT = 0;
  private heatHurtT = 0;
  private heatPain = 0;
  private spawnPos: Vec = { x: 0, y: 0 };
  private grab: Grab | null = null;
  private hitCooldown = new Map<number, number>();
  private emotionMoment = new Map<string, number>();

  constructor() {
    this.abilities = new AbilitySystem(this);
    this.bus.now = () => this.time;
    this.env = new Environment({
      physics: this.physics,
      particles: this.particles,
      bus: this.bus,
      now: () => this.time,
      onVisualChange: () => this.refreshHidden(),
      onDestroyed: (p) => {
        for (const id of p.itemIds) this.destroyedItems.add(id);
        if (p.material === 'food') this.onConsumed?.(p.itemIds);
        if (this.creature?.carrying === p) this.creature.carrying = null;
        if (this.grab?.prop === p) this.grab = null;
        this.refreshHidden();
      },
      characterBox: () => {
        const c = this.creature;
        if (!c) return null;
        const b = c.body.bounds;
        return { x: b.min.x, y: b.min.y, w: b.max.x - b.min.x, h: b.max.y - b.min.y };
      },
      onHeatExposure: (k, dt) => this.heatExposure(k, dt),
    });
    Events.on(this.physics.engine, 'collisionStart', (e) => this.onCollisions(e.pairs));
    this.bus.on('*', (e) => this.dispatch(e));
  }

  /** Every event: mind first (how it feels), then brain (what to do), then UI notes. */
  private dispatch(e: SimEvent) {
    if (!this.creature || this.awaken > 0) {
      if (e.type === 'object.destroyed' || e.type === 'object.ignited') this.uiNote(e);
      return;
    }
    this.mind?.appraise(e);
    this.brain?.onEvent(e);
    this.uiNote(e);
  }

  private uiNote(e: SimEvent) {
    const name = this.name();
    switch (e.type) {
      case 'object.destroyed':
        if (e.byCharacter) this.moment(`${name} ${e.cause === 'fire' ? 'burned' : 'broke'} a ${e.material} ${e.kind}.`, 'bolt');
        break;
      case 'object.ignited':
        if (e.byCharacter) this.moment(`${name} set a ${e.material} ${e.kind} on fire.`, 'bolt');
        break;
      case 'character.emotion': {
        if (!e.rising) break;
        const last = this.emotionMoment.get(e.emotion) ?? -999;
        if (this.time - last < 45) break;
        this.emotionMoment.set(e.emotion, this.time);
        const text: Record<string, string> = {
          anger: `${name} got annoyed.`,
          fear: `${name} got scared.`,
          sadness: `${name} is feeling down.`,
          happiness: `${name} is in a great mood.`,
          frustration: `${name} got frustrated.`,
          excitement: `${name} is really excited.`,
        };
        if (text[e.emotion]) this.moment(text[e.emotion], e.emotion === 'happiness' || e.emotion === 'excitement' ? 'heart' : 'alert');
        break;
      }
    }
  }

  // ---- store bridges --------------------------------------------------------
  profile(): CharacterProfile | null {
    return useCharacter.getState().profile;
  }
  prefIndex() {
    return useCharacter.getState().prefIndex;
  }
  memories() {
    return useCharacter.getState().memories;
  }
  memoryCount(event: string, context: string) {
    return Math.round(useCharacter.getState().memories.find((m) => m.event === event && m.context === context)?.count ?? 0);
  }
  name() {
    return this.profile()?.name ?? 'It';
  }
  remember(i: MemoryInput) {
    useCharacter.getState().remember(i);
  }
  episode(x: Omit<Experience, 'id' | 'characterId' | 't'>) {
    useCharacter.getState().addEpisode(x);
  }
  annotate(label: string) {
    useCharacter.getState().annotateLastEpisode(label);
  }
  moment(text: string, icon = 'spark') {
    useCharacter.getState().addMoment(text, icon);
  }
  hasMemory(event: string) {
    return useCharacter.getState().memories.some((m) => m.event === event);
  }

  growAbility(id: AbilityId, amount: number) {
    const st = useCharacter.getState();
    const p = st.profile;
    if (!p) return;
    const a = p.abilities.find((x) => x.id === id);
    if (!a || a.affinity >= 1) return;
    const before = a.affinity;
    const after = clamp(before + amount, 0, 1);
    st.patchProfile((pp) => ({ ...pp, abilities: pp.abilities.map((x) => (x.id === id ? { ...x, affinity: after } : x)) }));
    if (before < 0.5 && after >= 0.5) {
      useUI.getState().toast(`Something new is stirring inside ${p.name}…`, 'magic');
      this.moment(`${p.name} feels a new power awakening.`, 'bolt');
    }
  }

  practise(id: AbilityId, amount: number) {
    useCharacter.getState().patchProfile((pp) => ({
      ...pp,
      abilities: pp.abilities.map((x) => (x.id === id ? { ...x, proficiency: clamp((x.proficiency ?? 0) + amount * (1 - (x.proficiency ?? 0)), 0, 1) } : x)),
    }));
  }

  onAbilityUsed(id: AbilityId, target?: string) {
    const st = useCharacter.getState();
    const p = st.profile;
    if (!p) return;
    const a = p.abilities.find((x) => x.id === id);
    if (a && !a.discovered) {
      st.discoverAbility(id);
      this.remember({ event: 'discovered', context: id, behaviour: `ability:${id}`, valence: 0.8, weight: 2 });
      this.moment(`${p.name} discovered ${ABILITY_INFO[id].label}!`, 'bolt');
      useUI.getState().toast(`✦ ${p.name} discovered ${ABILITY_INFO[id].label}!`, 'magic');
    } else {
      this.remember({ event: 'used_ability', context: id, behaviour: `ability:${id}`, valence: 0.3, weight: 0.5 });
    }
    st.patchProfile((pp) => ({ ...pp, abilities: pp.abilities.map((x) => (x.id === id ? { ...x, uses: x.uses + 1, affinity: Math.min(1, x.affinity + 0.01) } : x)) }));
    this.bus.emit({ type: 'character.used_ability', ability: id, target });
  }

  onPropAffected(prop: Prop) {
    prop.lastTouched = this.time;
  }

  highSpots(): Vec[] {
    const out: Vec[] = [];
    for (const p of this.physics.props) {
      if (p.kind === 'decor' || p.kind === 'debris' || p.heldBy) continue;
      const bb = this.physics.aabb(p);
      if (bb.w < 40) continue;
      out.push({ x: bb.x + bb.w / 2, y: bb.y });
    }
    return out.sort((a, b) => a.y - b.y);
  }

  // ---- impacts ---------------------------------------------------------------
  private onCollisions(pairs: Matter.Pair[]) {
    const c = this.creature;
    for (const pair of pairs) {
      const A = pair.bodyA.parent ?? pair.bodyA,
        B = pair.bodyB.parent ?? pair.bodyB;
      const n = pair.collision.normal;
      const rv = Math.abs((A.velocity.x - B.velocity.x) * n.x + (A.velocity.y - B.velocity.y) * n.y);
      if (c && (A === c.body || B === c.body)) {
        if (this.awaken > 0 || this.grab?.kind === 'char') continue;
        const other = A === c.body ? B : A;
        const prop = this.physics.propOfBody(other);
        const cool = this.hitCooldown.get(other.id) ?? -1;
        if (this.time - cool < 0.4) continue;
        this.hitCooldown.set(other.id, this.time);
        // where on the body did it land?
        const sup = pair.collision.supports?.[0] ?? other.position;
        const top = c.body.bounds.min.y;
        const rel = (sup.y - top) / c.h;
        const area: BodyArea = rel < 0.3 ? 'head' : rel < 0.62 ? 'torso' : 'legs';
        if (prop && !prop.isStatic && !prop.heldBy && prop.kind !== 'debris') {
          // something moving hit the character
          if (other.speed > 2.5 && rv > 4) {
            const byUser = prop.lastCause?.by === 'user' && this.time - prop.lastCause.t < 3;
            this.hurtCharacter({ speed: rv, mass: other.mass, area, source: 'impact', obj: prop.key, objKind: prop.kind, byUser });
          }
          // dashing into things sends them flying (and can break them)
          if (c.speedMul > 1.5 && Math.abs(c.body.velocity.x) > 4) {
            Body.setVelocity(other, { x: other.velocity.x + c.body.velocity.x * 0.8, y: other.velocity.y - 3 });
            prop.lastCause = { by: 'character', t: this.time };
            this.env.impact(prop, Math.abs(c.body.velocity.x) * 1.2, c.body.mass, 'character');
          }
        } else if (c.speedMul > 1.5 && Math.abs(c.body.velocity.x) > 7 && rv > 7) {
          // ran into a wall at super speed
          this.hurtCharacter({ speed: rv * 0.8, mass: 20, area: 'torso', source: 'wall', self: true });
          if (prop) this.env.impact(prop, rv, c.body.mass, 'character');
        }
        continue;
      }
      // object ↔ object / object ↔ world
      const pa = this.physics.propOfBody(A),
        pb = this.physics.propOfBody(B);
      if (rv < 3.5) continue;
      for (const [p, other] of [
        [pa, B],
        [pb, A],
      ] as const) {
        if (!p || p.heldBy) continue;
        const blame: Blame = p.lastCause && this.time - p.lastCause.t < 4 ? p.lastCause.by : 'world';
        this.env.impact(p, rv, other.isStatic ? 30 : other.mass, blame);
      }
    }
  }

  /** The single entry point for physical harm to the character. */
  hurtCharacter(i: HurtInput) {
    const m = this.mind;
    const c = this.creature;
    if (!m || !c) return;
    let protection = 0;
    if (this.abilities.shieldT > 0 && !i.self) {
      protection = this.abilities.protection;
      this.abilities.shieldEnergy -= 0.1 + i.speed * 0.02;
    }
    const r = m.body.impact({ speed: i.speed, mass: i.mass, area: i.area, protection });
    if (r.pain <= 0) return;
    const h = c.headPos();
    this.particles.emit(h.x, h.y - 6, { kind: 'spark', count: 6 + Math.round(r.pain * 10), color: ['#f472b6', '#fbbf24'], speed: 160, life: 0.4 });
    this.bus.emit({ type: 'character.hurt', pain: r.pain, damage: r.damage, area: i.area, source: i.source, obj: i.obj, objKind: i.objKind, byUser: i.byUser, self: i.self });
    if (r.stun > 0) this.bus.emit({ type: 'character.stunned', duration: r.stun });
  }

  private heatExposure(k: number, dt: number) {
    const m = this.mind;
    if (!m || !this.creature) return;
    const r = m.body.exposure(k, dt, this.abilities.shieldT > 0 ? 0.9 : 0);
    this.heatPain += r.pain;
    if (this.time - this.heatHurtT > 1 && this.heatPain > 0.04) {
      this.heatHurtT = this.time;
      this.bus.emit({ type: 'character.hurt', pain: Math.min(0.5, this.heatPain), damage: r.damage, area: 'torso', source: 'heat' });
      this.heatPain = 0;
    }
  }

  // ---- world ---------------------------------------------------------------
  rebuildWorld(items: Item[]) {
    const charIds = new Set(this.creature ? (this.profile()?.sourceItemIds ?? []) : []);
    this.abilities.projectiles = [];
    this.destroyedItems.clear();
    this.physics.build(items.filter((i) => !charIds.has(i.id)));
    this.refreshHidden();
  }

  refreshHidden() {
    const h = new Set<string>(this.destroyedItems);
    if (this.creature) for (const id of this.profile()?.sourceItemIds ?? []) h.add(id);
    for (const p of this.physics.props) if (!p.isStatic || this.physics.isVisual(p)) for (const id of p.itemIds) h.add(id);
    const changed = h.size !== this.hidden.size || [...h].some((id) => !this.hidden.has(id));
    this.hidden = h;
    if (changed) this.onHiddenChange?.();
  }

  addDrawn(items: Item[]) {
    const p = this.physics.createProp(items, 1);
    if (!p) return;
    this.refreshHidden();
    if (p.kind !== 'decor') {
      const c = this.physics.center(p);
      this.particles.emit(c.x, c.y, { kind: 'glow', count: 10, color: ['#a78bfa', '#e9d5ff'], speed: 60, life: 0.6, size: 7, jitter: Math.min(120, p.bbox.w) });
      this.bus.emit({ type: 'object.drawn', obj: p.key, kind: p.kind, material: p.material });
    }
  }

  removeItems(ids: Set<string>) {
    const gone = this.physics.props.filter((p) => p.itemIds.some((id) => ids.has(id)));
    for (const p of gone) {
      const c = this.physics.center(p);
      this.particles.emit(c.x, c.y, { kind: 'smoke', count: 8, color: '#a8a29e', speed: 60, life: 0.6, size: 14, jitter: 30 });
      this.physics.removeProp(p);
    }
    this.refreshHidden();
  }

  /** Spawn an object from the Play dock. */
  spawnRole(items: Item[]) {
    const p = this.physics.createProp(items, 1);
    if (!p) return;
    p.lastCause = { by: 'user', t: this.time };
    this.refreshHidden();
    this.bus.emit({ type: 'object.drawn', obj: p.key, kind: p.kind, material: p.material });
  }

  // ---- character -------------------------------------------------------------
  spawn(rig: Rig, hip: Vec, awaken = true) {
    this.despawn();
    const prof = this.profile();
    this.creature = new Creature(rig, this.physics, hip);
    this.creature.onLand = (vy) => {
      const m = this.mind;
      if (!m) return;
      const r = m.body.fall(vy);
      if (r.pain > 0) {
        this.particles.emit(this.creature!.center().x, this.creature!.feetY(), { kind: 'smoke', count: 6, color: '#94a3b8', speed: 80, life: 0.6, size: 12 });
        this.bus.emit({ type: 'character.hurt', pain: r.pain, damage: r.damage, area: 'legs', source: 'fall' });
        if (r.stun > 0) this.bus.emit({ type: 'character.stunned', duration: r.stun });
      }
    };
    this.creature.onSlip = () => {
      this.bus.emit({ type: 'character.slipped' });
      this.hurtCharacter({ speed: 7, mass: 10, area: 'legs', source: 'slip', self: true });
    };
    if (prof) {
      this.mind = new Mind(this, prof.traits);
      const away = (Date.now() - prof.lastSeen) / 1000;
      if (away > 60) this.mind.elapse(away);
      this.brain = new Brain(this, this.mind);
    }
    this.spawnPos = { x: this.creature.body.position.x, y: this.creature.body.position.y };
    this.awaken = awaken ? 2.4 : 0;
    if (awaken) {
      this.creature.glow = 1.6;
      this.creature.anim.set('idle');
    } else this.brain?.start('look', 'waking up', 2);
    this.refreshHidden();
  }

  despawn() {
    if (this.creature) {
      this.saveInnerState();
      this.creature.destroy();
    }
    this.creature = null;
    this.brain = null;
    this.mind = null;
    this.grab = null;
    this.abilities = new AbilitySystem(this);
    this.refreshHidden();
  }

  /** persist emotions / relationship / body / needs into the profile */
  saveInnerState() {
    const m = this.mind;
    if (!m) return;
    useCharacter.getState().patchProfile((p) => ({
      ...p,
      emotions: m.emotions.snapshot(),
      relationship: m.rel.snapshot(),
      body: m.body.snapshot(),
      needs: m.needs.snapshot(),
      lastSeen: Date.now(),
    }));
  }

  // ---- user input ------------------------------------------------------------
  setCursor(pt: Vec | null, now: number) {
    const c = this.cursor;
    if (!pt) {
      c.active = false;
      return;
    }
    const dt = Math.max(0.001, now - c.lastMove);
    const sp = dist(c, pt) / dt;
    c.speed = c.speed * 0.6 + Math.min(sp, 6000) * 0.4;
    const away = now - c.lastActive;
    if (!c.active && away > 3 && this.creature && this.awaken <= 0) {
      if (away > 45) this.bus.emit({ type: 'user.returned', away });
      else this.brain?.onEvent({ type: 'user.cursor_near' });
    }
    c.x = pt.x;
    c.y = pt.y;
    c.active = true;
    c.lastMove = now;
    c.lastActive = now;
  }

  /** the tab was hidden for a while */
  userReturned(seconds: number) {
    if (!this.creature || seconds < 30) return;
    this.mind?.elapse(seconds);
    this.bus.emit({ type: 'user.returned', away: seconds });
  }

  penAt(pt: Vec) {
    const c = this.creature;
    if (c && dist(pt, c.center()) < 700 && this.brain?.current?.kind !== 'sleep') c.lookAt(pt, 0.6);
  }

  hitCharacter(pt: Vec) {
    const c = this.creature;
    if (!c || this.abilities.invisible) return false; // can't touch what you can't see
    const b = c.body.bounds;
    return pt.x > b.min.x - 12 && pt.x < b.max.x + 12 && pt.y > b.min.y - 12 && pt.y < b.max.y + 12;
  }

  private sparkAtHead(color: string) {
    const c = this.creature;
    if (!c) return;
    const h = c.headPos();
    this.particles.emit(h.x, h.y - 10, { kind: 'spark', count: 8, color, speed: 200, life: 0.35 });
  }

  tap() {
    this.bus.emit({ type: 'user.tapped' });
  }

  poke(strength = 1) {
    this.sparkAtHead('#fbbf24');
    if (this.creature) Body.setVelocity(this.creature.body, { x: this.creature.body.velocity.x + (Math.random() - 0.5) * 2, y: this.creature.body.velocity.y - 1.5 * strength });
    this.bus.emit({ type: 'user.poked', strength });
  }

  praise() {
    const c = this.creature;
    if (!c) return;
    const h = c.headPos();
    this.particles.emit(h.x, h.y - c.rig.headRadius - 6, { kind: 'heart', count: 5, color: ['#f472b6', '#e879f9', '#c084fc'], speed: 90, angle: -Math.PI / 2, spread: 1.4, life: 1.1, size: 20, gravity: -40 });
    useCharacter.getState().patchProfile((p) => ({ ...p, stats: { ...p.stats, praise: p.stats.praise + 1 } }));
    this.bus.emit({ type: 'user.praised' });
  }

  scold() {
    if (!this.creature) return;
    this.sparkAtHead('#94a3b8');
    this.bus.emit({ type: 'user.scolded' });
  }

  call() {
    if (!this.creature) return;
    this.bus.emit({ type: 'user.called' });
  }

  pet() {
    const c = this.creature;
    if (!c) return;
    const h = c.headPos();
    if (Math.random() < 0.5) this.particles.emit(h.x, h.y - c.rig.headRadius, { kind: 'heart', count: 1, color: '#f9a8d4', speed: 40, angle: -Math.PI / 2, life: 0.9, size: 14, gravity: -30 });
    this.bus.emit({ type: 'user.petted' });
  }

  tickle() {
    this.bus.emit({ type: 'user.tickled' });
  }

  /** Start dragging character/prop. */
  grabAt(pt: Vec): 'char' | 'prop' | null {
    const base = { pt, vel: { x: 0, y: 0 }, last: pt, t: 0, rough: 0, still: 0, dragTick: 0, heldTick: 0 };
    if (this.creature && this.hitCharacter(pt)) {
      const p = this.creature.body.position;
      this.grab = { kind: 'char', off: { x: p.x - pt.x, y: p.y - pt.y }, ...base };
      this.creature.heldByUser = true;
      this.bus.emit({ type: 'user.grabbed' });
      return 'char';
    }
    const prop = this.physics.propAt(pt, 4);
    if (prop && !prop.isStatic && prop.bodies[0] && prop.kind !== 'debris') {
      // taking something out of the character's hands / away from its game
      const c = this.creature;
      const using = (c?.carrying === prop || this.brain?.isUsing(prop)) ?? false;
      if (c?.carrying === prop) c.carrying = null;
      prop.heldBy = true;
      const p = prop.bodies[0].position;
      this.grab = { kind: 'prop', prop, off: { x: p.x - pt.x, y: p.y - pt.y }, ...base };
      prop.lastTouched = this.time;
      prop.lastCause = { by: 'user', t: this.time };
      if (prop.frozen > 0) this.env.thaw(prop);
      if (using) this.bus.emit({ type: 'object.taken', obj: prop.key, kind: prop.kind });
      return 'prop';
    }
    return null;
  }

  dragTo(pt: Vec) {
    const g = this.grab;
    if (!g) return;
    g.vel = { x: (pt.x - g.last.x) * 0.6 + g.vel.x * 0.4, y: (pt.y - g.last.y) * 0.6 + g.vel.y * 0.4 };
    // roughness: fast shaking and sudden direction changes
    const sp = Math.hypot(g.vel.x, g.vel.y);
    g.rough = g.rough * 0.9 + clamp(sp / 30, 0, 1) * 0.1;
    g.last = g.pt;
    g.pt = pt;
  }

  release() {
    const g = this.grab;
    this.grab = null;
    if (!g) return;
    // a pointer that had stopped before letting go places the thing; a moving one throws it
    const still = this.time - this.cursor.lastMove > 0.08;
    const vx = still ? 0 : clamp(g.vel.x * 0.7, -16, 16),
      vy = still ? 0 : clamp(g.vel.y * 0.7, -16, 16);
    const speed = Math.hypot(vx, vy);
    if (g.kind === 'char' && this.creature) {
      Body.setVelocity(this.creature.body, { x: vx, y: vy });
      this.creature.heldByUser = false;
      this.creature.forceAnim = null;
      this.bus.emit({ type: 'user.released', thrown: speed > 7, speed });
    } else if (g.prop) {
      g.prop.heldBy = false;
      if (g.prop.bodies[0]) Body.setVelocity(g.prop.bodies[0], { x: vx, y: vy });
      g.prop.lastCause = { by: 'user', t: this.time };
      // dropped right next to the character → a gift
      const c = this.creature;
      if (c && !g.prop.removed && dist(this.physics.center(g.prop), c.center()) < c.h * 0.9 && speed < 8)
        this.bus.emit({ type: 'object.given', obj: g.prop.key, kind: g.prop.kind, material: g.prop.material });
    }
  }

  get grabbing() {
    return this.grab?.kind ?? null;
  }

  // ---- loop ----------------------------------------------------------------
  update(dt: number) {
    dt = Math.min(dt, 0.05);
    this.time += dt;
    const c = this.creature;
    const g = this.grab;
    this.acc += dt * 1000;
    let steps = 0;
    while (this.acc >= STEP_MS && steps < 4) {
      if (c) {
        if (this.awaken > 0) {
          Body.setPosition(c.body, this.spawnPos);
          Body.setVelocity(c.body, { x: 0, y: 0 });
        } else if (g?.kind === 'char') {
          Body.setPosition(c.body, { x: g.pt.x + g.off.x, y: g.pt.y + g.off.y });
          Body.setVelocity(c.body, { x: 0, y: 0 });
        } else c.preStep();
      }
      if (g?.kind === 'prop' && g.prop?.bodies[0]) {
        const b = g.prop.bodies[0];
        const tx = g.pt.x + g.off.x,
          ty = g.pt.y + g.off.y;
        Body.setVelocity(b, { x: clamp((tx - b.position.x) * 0.35, -30, 30), y: clamp((ty - b.position.y) * 0.35, -30, 30) });
        Body.setAngularVelocity(b, b.angularVelocity * 0.8);
      }
      this.physics.step(STEP_MS);
      this.acc -= STEP_MS;
      steps++;
    }
    if (steps === 4) this.acc = 0;

    if (c) {
      if (this.awaken > 0) this.updateAwakening(dt);
      else if (g?.kind === 'char') this.updateCarried(dt, g);
      else {
        if (c.forceAnim === 'struggle' || c.forceAnim === 'carried') c.forceAnim = null;
        this.brain?.update(dt);
      }
      const m = this.mind;
      if (m) {
        m.update(dt);
        c.mood = m.posture;
        c.faceParams = m.face;
        c.energy = 1 - m.body.fatigue;
        c.showFace = useUI.getState().showFace;
      }
      c.update(dt);
    }
    this.env.update(dt);
    this.abilities.update(dt);
    this.particles.update(dt);
    for (const p of this.physics.props) p.novelty = Math.max(0, p.novelty - dt * 0.01);
    for (const [k, t] of this.hitCooldown) if (this.time - t > 2) this.hitCooldown.delete(k);

    this.statusT -= dt;
    if (this.statusT <= 0 && c) {
      this.statusT = 0.4;
      this.pushStatus();
    }
    this.saveT += dt;
    if (this.saveT > 6 && c && this.awaken <= 0) {
      this.saveT = 0;
      this.saveInnerState();
    }
  }

  private updateAwakening(dt: number) {
    const c = this.creature!;
    const prev = this.awaken;
    this.awaken -= dt;
    const k = 1 - this.awaken / 2.4;
    c.glow = Math.max(c.glow, 1.2 - k * 0.6);
    if (Math.random() < 0.9) {
      const si = (Math.random() * c.rig.strokes.length) | 0;
      const o = c.rig.out[si];
      if (o && o.x.length) {
        const i = (Math.random() * o.x.length) | 0;
        this.particles.emit(o.x[i], o.y[i], { kind: 'glow', count: 1, color: ['#a78bfa', '#c4b5fd', '#f0abfc'], speed: 40, angle: -Math.PI / 2, spread: 1, life: 0.9, size: 7, gravity: -30 });
      }
    }
    if (prev > 1.2 && this.awaken <= 1.2) this.particles.ring(c.center().x, c.center().y, '#a78bfa', c.h * 1.1, 0.9);
    if (this.awaken <= 0) {
      this.particles.ring(c.center().x, c.center().y, '#c084fc', c.h * 1.6, 0.8);
      this.particles.emit(c.center().x, c.center().y, { kind: 'glow', count: 30, color: ['#a78bfa', '#f0abfc', '#ffffff'], speed: 260, life: 0.9, size: 9 });
      c.glow = 1;
      if (this.mind) this.mind.flags.surprise = 1.5;
      this.brain?.start('look', 'waking up', 2.4);
    }
    c.forceAnim = this.awaken > 0.5 ? 'idle' : null;
  }

  /** Being carried: struggle or enjoy it, maybe wriggle free. */
  private updateCarried(dt: number, g: Grab) {
    const c = this.creature!;
    const m = this.mind;
    g.t += dt;
    const sp = Math.hypot(g.vel.x, g.vel.y);
    if (sp < 1) g.still += dt;
    else g.still = 0;
    g.dragTick += dt;
    if (g.dragTick > 0.5 && sp >= 1) {
      g.dragTick = 0;
      this.bus.emit({ type: 'user.dragged', roughness: clamp(g.rough * 2, 0, 1) });
    }
    if (g.still > 1.2) {
      g.heldTick += dt;
      if (g.heldTick > 1) {
        g.heldTick = 0;
        this.bus.emit({ type: 'user.held', seconds: g.still });
      }
    }
    if (!m) return;
    const likes = m.willingness + m.traits.playful * 0.3 - g.rough * 0.6 > 0.2;
    c.forceAnim = likes ? 'carried' : 'struggle';
    // an unhappy character wriggles free
    if (!likes && m.emotions.v.anger + m.emotions.v.fear > 0.7 && g.t > 1.5 && Math.random() < dt * 0.6) {
      this.grab = null;
      c.heldByUser = false;
      Body.setVelocity(c.body, { x: (Math.random() - 0.5) * 6, y: -3 });
      this.particles.emit(c.center().x, c.center().y, { kind: 'spark', count: 10, color: '#fbbf24', speed: 200, life: 0.4 });
      this.bus.emit({ type: 'user.released', thrown: false, speed: 0 });
      this.brain?.onEvent({ type: 'user.poked', strength: 0 }); // reacts like being let go of roughly
    }
    if (g.t < 0.05) this.creature!.lookAt({ x: this.cursor.x, y: this.cursor.y }, 1);
  }

  private pushStatus() {
    const c = this.creature!;
    const m = this.mind;
    const label = this.awaken > 0 ? 'waking up…' : this.grab?.kind === 'char' ? (c.forceAnim === 'carried' ? 'enjoying the ride' : 'squirming!') : (this.brain?.label() ?? '');
    const cds: Partial<Record<AbilityId, number>> = {};
    for (const [k, v] of Object.entries(this.abilities.cooldown)) if (v > 0) cds[k as AbilityId] = Math.round(v * 10) / 10;
    useCharacter.getState().setStatus({
      activity: label,
      energy: m ? 1 - m.body.fatigue : c.energy,
      mood: m ? EXPRESSION_LABEL[m.expression.id] : 'Calm',
      moodId: m?.expression.id ?? 'neutral',
      health: m?.body.health ?? 100,
      pain: m?.body.pain ?? 0,
      stamina: m?.body.stamina ?? 1,
      emotions: m?.emotions.snapshot(),
      relationship: m?.rel.snapshot(),
      needs: m?.needs.snapshot(),
      goal: this.brain?.goal ?? undefined,
      cooldowns: cds,
    });
  }

  render(ctx: CanvasRenderingContext2D) {
    const ph = this.physics;
    for (const p of ph.props) if (!p.isStatic || ph.isVisual(p)) ph.renderProp(ctx, p);
    if (this.creature) this.creature.render(ctx, this.accent);
    this.abilities.render(ctx);
    this.particles.render(ctx);
  }

  /** Render the creature centred in a small preview canvas. */
  renderPreview(ctx: CanvasRenderingContext2D, w: number, h: number) {
    const c = this.creature;
    if (!c) return;
    const r = c.rig;
    const s = Math.min((h * 0.78) / r.height, (w * 0.6) / Math.max(r.width * 2.4, 1));
    ctx.save();
    ctx.translate(w / 2, h * 0.9);
    ctx.scale(s, s);
    ctx.translate(-c.body.position.x, -c.feetY());
    drawRig(ctx, r, Math.max(0.35, c.alpha), '#ece8ff');
    ctx.restore();
  }
}

export const SCENE_WIDTH = SCENE_W;
