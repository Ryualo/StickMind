/**
 * Brain — decision-making (Layer 4) and execution (Layer 5).
 *
 *   Perception (mind/perception.ts)  what is around me?
 *   Internal state (mind/mind.ts)    how do I feel, what do I need, who is the user to me?
 *   Motivation (motives below)       what do I want right now?
 *   Decision (decide)                which concrete action serves that best?
 *   Execution (tick)                 drive animation / physics / powers
 *   Learning                         outcomes are emitted as `character.action`
 *                                    events and appraised by the Mind
 *
 * Traits rarely multiply action scores directly. They shape *motives*
 * (how quickly fun or company become needs, how scary an unfamiliar object
 * is), and emotions shape which actions serve a motive (an angry character
 * that wants space sulks; a scared one hides). The brain re-evaluates every
 * ~0.3 s and changes its mind when something important happens.
 */
import Matter from 'matter-js';
import type { Vec } from './types';
import type { Simulation } from './sim';
import type { Prop, PropKind } from './physics';
import type { AbilityPlan } from './abilities';
import type { AnimState } from './animation';
import type { SimEvent } from './events';
import type { Mind } from './mind/mind';
import { perceive, dangerOf, type ObjInfo, type Percept } from './mind/perception';
import { ABILITY_INFO } from './personality';
import { clamp, dist } from './geom';
import { objContext } from './memory';

export type ActionKind =
  | 'idle'
  | 'look'
  | 'wander'
  | 'explore'
  | 'investigate'
  | 'play'
  | 'climb'
  | 'chase'
  | 'wave'
  | 'sit'
  | 'sleep'
  | 'celebrate'
  | 'hop'
  | 'ability'
  | 'react'
  | 'flee'
  | 'sulk'
  | 'cower'
  | 'hide'
  | 'avoid'
  | 'walkAway'
  | 'approachUser'
  | 'invite'
  | 'retrieve'
  | 'watch'
  | 'eat'
  | 'carry'
  | 'pretendSleep'
  | 'peekaboo'
  | 'recover'
  | 'dodge'
  | 'laugh'
  | 'retaliate';

export type Goal = 'rest' | 'safety' | 'social' | 'space' | 'play' | 'novelty' | 'mastery' | 'food' | 'mischief' | 'reflex' | 'idle' | 'retrieve';

interface Action {
  kind: ActionKind;
  goal: Goal;
  label: string;
  t: number;
  max: number;
  phase: number;
  target?: Prop;
  point?: Vec;
  plan?: AbilityPlan;
  n: Record<string, number>;
  interruptible: boolean;
  score: number;
  anim?: AnimState;
}

const KIND_NAME: Record<PropKind, string> = {
  box: 'box',
  ball: 'ball',
  platform: 'platform',
  wall: 'wall',
  obstacle: 'obstacle',
  doodle: 'doodle',
  decor: 'doodle',
  debris: 'piece',
  treat: 'treat',
};

export function behaviourKey(a: { kind: ActionKind; target?: Prop; plan?: AbilityPlan }): string {
  switch (a.kind) {
    case 'wander':
    case 'explore':
      return 'do:explore';
    case 'investigate':
    case 'watch':
      return `interact:${a.target ? KIND_NAME[a.target.kind] : 'doodle'}`;
    case 'play':
    case 'carry':
      return a.target ? `obj:${a.target.key}` : 'do:push';
    case 'climb':
      return 'do:climb';
    case 'chase':
      return 'follow:cursor';
    case 'approachUser':
    case 'invite':
      return 'do:approach';
    case 'hop':
      return 'do:jump';
    case 'ability':
      return `ability:${a.plan?.id}`;
    default:
      return `do:${a.kind}`;
  }
}

/** word used in memories for "praised for …" */
const PRAISE_CTX: Partial<Record<ActionKind, string>> = {
  hop: 'jump',
  climb: 'climb',
  explore: 'explore',
  wander: 'explore',
  play: 'push',
  chase: 'follow',
  wave: 'wave',
  sit: 'sit',
  sleep: 'sleep',
  celebrate: 'celebrate',
  look: 'look',
  investigate: 'investigate',
  ability: 'ability',
  approachUser: 'approach',
  invite: 'invite',
  carry: 'carry',
};

const REFLEX: ActionKind[] = ['recover', 'dodge', 'react'];

export class Brain {
  current: Action | null = null;
  private think = 0.4;
  private reflexT = 0;
  percept: Percept | null = null;
  boredom = 0;
  private visited = new Float32Array(12);
  private recent: { kind: ActionKind; key: string; ctx: string; at: number }[] = [];
  private failures = new Map<string, { n: number; until: number }>();
  private lastWave = -30;
  private waveWanted = 0;
  private takenToy: { prop: Prop; at: number } | null = null;
  private giftFromUser = new Set<string>();
  private queued: Action | null = null;
  private lastLabel = 'looking around';
  private threatSeen = new Map<string, number>();

  constructor(
    private sim: Simulation,
    private mind: Mind,
  ) {
    this.visited.fill(30);
  }

  private get T() {
    return this.mind.traits;
  }
  private pref(key: string) {
    return this.sim.prefIndex().get(key) ?? 0;
  }
  private m(key: string) {
    return Math.exp(this.pref(key) * 0.9);
  }

  label(): string {
    if (this.current) this.lastLabel = this.current.label;
    return this.lastLabel;
  }

  /** the action the character did most recently (for praise / scolding) */
  recentAction(within: number): { key: string; ctx: string } | null {
    const cur = this.current && !REFLEX.includes(this.current.kind) ? { kind: this.current.kind, key: behaviourKey(this.current), ctx: PRAISE_CTX[this.current.kind] ?? this.current.kind, at: this.sim.time } : null;
    const last = [...this.recent].reverse().find((r) => !REFLEX.includes(r.kind) && this.sim.time - r.at < within);
    const pick = cur ?? last;
    return pick ? { key: pick.key, ctx: pick.ctx } : null;
  }

  /** is the character currently busy with this object? */
  isUsing(p: Prop) {
    const a = this.current;
    return !!a && a.target === p && ['play', 'carry', 'investigate', 'retrieve', 'eat'].includes(a.kind);
  }

  get goal(): Goal | null {
    return this.current?.goal ?? null;
  }

  // =========================================================================
  update(dt: number) {
    const sim = this.sim;
    const c = sim.creature!;
    for (let i = 0; i < this.visited.length; i++) this.visited[i] += dt;
    this.visited[clamp(Math.floor((c.center().x / 1600) * this.visited.length), 0, this.visited.length - 1)] = 0;
    this.waveWanted = Math.max(0, this.waveWanted - dt);

    // reflexes: threats are checked often, cheaply
    this.reflexT -= dt;
    if (this.reflexT <= 0) {
      this.reflexT = 0.1;
      this.percept = perceive(sim, this.mind, this.percept);
      this.mind.danger = dangerOf(this.percept);
      this.checkThreats();
    }

    const a = this.current;
    if (a) {
      a.t += dt;
      const r = a.t > a.max + 3 ? 'fail' : this.tick(a, dt); // hard safety cap: never stuck
      if (r !== 'run') this.end(a, r === 'done');
    } else this.boredom = Math.min(1, this.boredom + dt * 0.03);

    if (!this.current && this.queued) {
      const q = this.queued;
      this.queued = null;
      this.begin(q);
    }

    // activity level for the body model
    const k = this.current?.kind;
    const moving = Math.abs(c.vx);
    this.mind.activity = k === 'sleep' ? 0 : k === 'sit' || k === 'sulk' || k === 'recover' || k === 'cower' ? 0.15 : moving > 230 || k === 'ability' ? 1 : moving > 25 ? 0.5 : 0.25;
    this.mind.sleeping = k === 'sleep';
    this.mind.pretending = k === 'pretendSleep';
    if (moving > 230 && c.grounded) this.mind.body.exert(dt * 0.035);

    this.think -= dt;
    if (this.think <= 0) {
      this.think = 0.3;
      this.deliberate();
    }
  }

  /** Consider changing the current action (or start one). */
  private deliberate() {
    const best = this.decide();
    const cur = this.current;
    if (!cur) {
      if (best) this.begin(best);
      return;
    }
    if (!best || !cur.interruptible || best.kind === cur.kind) return;
    // commitment: an action in progress is worth more than a fresh idea
    const progress = clamp(cur.t / Math.max(1, cur.max), 0, 1);
    const holding = cur.score * (1.35 - progress * 0.6) + 0.12;
    if (best.score > holding) this.interrupt(best);
  }

  private begin(a: Action | null) {
    const c = this.sim.creature!;
    c.actionAnim = null;
    c.forceAnim = null;
    c.pushing = false;
    this.current = a;
    if (!a) return;
    this.recent.push({ kind: a.kind, key: behaviourKey(a), ctx: PRAISE_CTX[a.kind] ?? a.kind, at: this.sim.time });
    if (this.recent.length > 8) this.recent.shift();
    if (a.anim) c.actionAnim = a.anim;
    // what it did right after something notable happened (episodic follow-up)
    if (a.kind !== 'idle' && a.kind !== 'look') this.sim.annotate(a.label);
  }

  private end(a: Action, success: boolean) {
    const c = this.sim.creature!;
    c.actionAnim = null;
    c.forceAnim = null;
    c.pushing = false;
    if (c.carrying && a.kind !== 'ability') this.dropCarried();
    c.stop();
    if (a.kind === 'ability' && this.sim.abilities.active) this.sim.abilities.cancel();
    if (this.current === a) this.current = null;
    this.learn(a, success);
    this.think = Math.min(this.think, 0.12 + Math.random() * 0.35 * (this.T.calm + 0.3));
  }

  interrupt(a: Action) {
    if (this.current) this.end(this.current, false);
    this.begin(a);
  }

  private act(kind: ActionKind, goal: Goal, label: string, max: number, extra: Partial<Action> = {}): Action {
    // actions created as reactions carry real commitment; decide() overwrites this with the computed utility
    return { kind, goal, label, t: 0, max, phase: 0, n: {}, interruptible: true, score: 0.9, ...extra };
  }

  private blocked(key: string) {
    const f = this.failures.get(key);
    return !!f && f.until > this.sim.time;
  }

  // =========================================================================
  // Layer 6 hook: report outcomes; change strategy after repeated failure
  private learn(a: Action, success: boolean) {
    const sim = this.sim;
    const tk = a.target ? `${a.kind}:${a.target.key}` : a.kind;
    if (!REFLEX.includes(a.kind) && a.kind !== 'idle' && a.kind !== 'look') {
      if (success) this.failures.delete(tk);
      else if (a.t > 0.5 && ['play', 'climb', 'investigate', 'retrieve', 'carry', 'explore', 'approachUser', 'eat'].includes(a.kind)) {
        const f = this.failures.get(tk) ?? { n: 0, until: 0 };
        f.n++;
        // after two failures: give this up for a while and try something else
        if (f.n >= 2) f.until = sim.time + 25 + this.T.calm * 20;
        this.failures.set(tk, f);
      }
      if (success || a.t > 0.5)
        sim.bus.emit({ type: 'character.action', action: a.kind, success, obj: a.target?.key, objKind: a.target ? KIND_NAME[a.target.kind] : undefined });
    }
    if (success) this.boredom = Math.max(0, this.boredom - 0.3);
    switch (a.kind) {
      case 'explore':
        if (success) {
          sim.remember({ event: 'explored', context: 'world', behaviour: 'do:explore', valence: 0.4 });
          sim.growAbility('teleport', 0.012);
        }
        break;
      case 'investigate':
        if (success && a.target) {
          const kind = KIND_NAME[a.target.kind];
          sim.remember({ event: 'investigated', context: kind, behaviour: `interact:${kind}`, valence: 0.35 });
          if (a.target.interactions === 0) sim.bus.emit({ type: 'character.discovered_object', obj: a.target.key, kind, material: a.target.material });
          a.target.lastTouched = sim.time;
          a.target.interactions++;
          sim.growAbility('energyBlast', 0.008);
        }
        break;
      case 'chase':
        if (a.t > 1.5) {
          sim.remember({ event: 'chased_cursor', context: 'cursor', behaviour: 'follow:cursor', valence: 0.25 + this.T.playful * 0.5 });
          if ((a.n.ran ?? 0) > 1) sim.growAbility('superSpeed', 0.03);
        }
        break;
      case 'sleep':
        if (a.t > 4) sim.remember({ event: 'slept', context: 'nap', behaviour: 'do:sleep', valence: 0.3 });
        sim.growAbility('ice', 0.006);
        break;
      case 'play':
        if (success) sim.growAbility('fire', 0.006);
        break;
    }
  }

  // =========================================================================
  // Reactions to events (after the Mind has appraised them)
  onEvent(e: SimEvent) {
    const sim = this.sim;
    const c = sim.creature;
    if (!c) return;
    const M = this.mind;
    const E = M.emotions.v;
    const T = this.T;
    const cur = this.current;
    const cursorPt = { x: sim.cursor.x, y: sim.cursor.y };
    switch (e.type) {
      case 'character.hurt': {
        if (sim.abilities.busy && e.pain < 0.3) return;
        if (e.pain < 0.1 && !M.body.stunned) return;
        const dur = Math.max(M.body.stun, 0.4 + e.pain * 1.4);
        const anim: AnimState = M.body.stunned ? 'stunned' : e.area === 'head' ? 'hurtHead' : e.area === 'legs' ? 'hurtLeg' : 'hurtBody';
        this.interrupt(this.act('recover', 'reflex', M.body.stunned ? 'seeing stars' : 'ouch!', dur, { interruptible: false, anim }));
        if (e.obj) {
          const p = sim.physics.props.find((q) => q.key === e.obj);
          if (p) c.lookAt(sim.physics.center(p), dur + 0.5);
        }
        return;
      }
      case 'character.stunned':
        return;
      case 'user.cursor_near':
        if (this.sim.time - this.lastWave > 20 && M.willingness > 0.1) this.waveWanted = 4;
        if (cur?.kind !== 'sleep' && M.willingness > -0.2) c.lookAt(cursorPt, 1.5);
        return;
      case 'user.poked': {
        c.lookAt(cursorPt, 1.2);
        if (cur?.kind === 'pretendSleep') {
          this.interrupt(this.act('laugh', 'mischief', 'gotcha!', 1.4, { anim: 'laugh' }));
          this.queued = this.act('flee', 'mischief', 'running off giggling', 1.6, { point: this.awayFrom(cursorPt, 320) });
          return;
        }
        if (cur?.kind === 'sleep') {
          if (M.emotions.v.anger > 0.25 || this.pokeCount() >= 3) this.interrupt(this.act('react', 'reflex', 'grumpily awake', 0.8, { interruptible: false, anim: 'react' }));
          return; // a gentle poke doesn't wake it
        }
        if (cur && !cur.interruptible) return;
        // mischievous characters poke back when mildly irritated
        if (T.mischievous > 0.55 && E.anger > 0.2 && E.anger < 0.7 && M.willingness > -0.35 && Math.random() < 0.5) {
          this.interrupt(this.act('retaliate', 'mischief', 'poking back!', 2.5, { point: cursorPt }));
          return;
        }
        this.interrupt(this.act('react', 'reflex', E.anger > 0.5 ? 'hey, stop it!' : 'startled', 0.55, { interruptible: false, anim: 'react' }));
        return;
      }
      case 'user.praised': {
        if (cur?.kind === 'sleep' || (cur && !cur.interruptible)) return;
        if (E.anger > 0.6) return; // not in the mood
        if (Math.random() < 0.45 + T.playful * 0.4 + E.happiness * 0.2) this.interrupt(this.act('celebrate', 'social', 'beaming', 1.5, { anim: 'celebrate' }));
        else if (M.willingness > 0.2) this.interrupt(this.act('approachUser', 'social', 'coming over to you', 5, { score: 1 }));
        return;
      }
      case 'user.scolded': {
        if (cur && !cur.interruptible) return;
        if (E.anger > E.sadness) this.interrupt(this.act('sulk', 'space', 'sulking', 6, { anim: 'sulk', score: 0.8 }));
        else this.interrupt(this.act('sit', 'rest', 'feeling down', 5, { anim: 'sad', score: 0.7 }));
        return;
      }
      case 'user.petted': {
        if (cur && !cur.interruptible) return;
        if (cur?.kind === 'sleep') return;
        if (M.willingness < -0.1) {
          this.interrupt(this.act('walkAway', 'space', 'wriggling away', 2, { point: this.awayFrom(cursorPt, 180) }));
          return;
        }
        if (cur?.kind !== 'idle' || cur.anim !== 'pet') this.interrupt(this.act('idle', 'social', 'enjoying the pets', 1.2, { anim: 'pet', score: 0.6 }));
        else cur.max = cur.t + 1;
        return;
      }
      case 'user.tickled': {
        if (cur && !cur.interruptible) return;
        if (M.flags.laugh > 0) this.interrupt(this.act('laugh', 'social', 'giggling', 1.2, { anim: 'laugh' }));
        else this.interrupt(this.act('walkAway', 'space', 'not ticklish today', 2, { point: this.awayFrom(cursorPt, 200) }));
        return;
      }
      case 'user.called': {
        c.lookAt(cursorPt, 1);
        if (cur?.kind === 'sleep') {
          if (M.rel.trust > 0.55 && Math.random() < 0.6) this.interrupt(this.act('approachUser', 'social', 'sleepily coming over', 6, { score: 1 }));
          return; // stays asleep
        }
        if (cur && !cur.interruptible) return; // busy with a power
        const busy = cur && (cur.kind === 'play' || cur.kind === 'eat') && cur.score > 0.8 && T.playful > 0.5;
        if (busy && Math.random() < 0.7) return; // too absorbed — glances at you and carries on
        if (E.fear > 0.5) this.interrupt(this.act('hide', 'safety', 'hiding', 5));
        else if (M.willingness < -0.05 || E.anger > 0.45) this.interrupt(this.act('sulk', 'space', 'ignoring you', 4, { anim: 'sulk' }));
        else this.interrupt(this.act('approachUser', 'social', 'coming when called', 6, { score: 1.1 }));
        return;
      }
      case 'user.returned': {
        if (cur?.kind === 'sleep') return;
        if (M.willingness > 0.15) {
          this.interrupt(this.act('celebrate', 'social', 'happy to see you', 1.5, { anim: 'celebrate' }));
          this.queued = this.act('approachUser', 'social', 'saying hello', 5, { score: 1 });
        }
        return;
      }
      case 'user.released':
        this.interrupt(this.act('recover', 'reflex', 'shaking it off', 0.6, { interruptible: false, anim: 'land' }));
        return;
      case 'object.taken': {
        const p = sim.physics.props.find((q) => q.key === e.obj);
        if (p) this.takenToy = { prop: p, at: sim.time };
        if (cur && cur.target === p) this.end(cur, false);
        return;
      }
      case 'object.given': {
        const p = sim.physics.props.find((q) => q.key === e.obj);
        if (!p) return;
        this.giftFromUser.add(p.key);
        c.lookAt(sim.physics.center(p), 1.5);
        if (cur && !cur.interruptible) return;
        if (p.kind === 'treat' && E.fear < 0.5 && (E.anger < 0.5 || M.needs.v.hunger > 0.6)) this.interrupt(this.act('eat', 'food', 'eating your gift', 8, { target: p, score: 1 }));
        else if (M.attitude(p.key, KIND_NAME[p.kind]) > -0.3) this.interrupt(this.act('investigate', 'novelty', `checking out the ${KIND_NAME[p.kind]} you gave`, 8, { target: p, score: 0.9 }));
        return;
      }
      case 'object.drawn': {
        const p = sim.physics.props.find((q) => q.key === e.obj);
        if (p && cur?.kind !== 'sleep') c.lookAt(sim.physics.center(p), 2);
        return;
      }
      case 'object.ignited': {
        const p = sim.physics.props.find((q) => q.key === e.obj);
        if (!p || cur?.kind === 'sleep') return;
        c.lookAt(sim.physics.center(p), 2);
        // it set something alight: stay and watch what happens (from a distance that depends on how scared it is)
        if (e.byCharacter) {
          const watch = this.act('watch', 'novelty', 'watching it burn', 14, { target: p, score: 1.1 });
          if (cur && !cur.interruptible) this.queued = watch;
          else this.interrupt(watch);
        }
        return;
      }
      case 'object.destroyed': {
        if (cur?.kind === 'sleep') return;
        const pt = { x: e.x, y: e.y };
        c.lookAt(pt, 2);
        // things it caused itself are always noticed; other events only if nearby
        if (!e.byCharacter && dist(pt, c.center()) > 900) return;
        let react: Action | null = null;
        if (e.byCharacter) {
          if (M.flags.pride > 0) react = this.act('celebrate', 'mastery', 'whoa — it broke!', 1.5, { anim: 'celebrate' });
          else react = this.act('cower', 'safety', 'staring at what it did', 2.5, { anim: 'cower', point: pt });
        } else if (E.sadness > 0.35) react = this.act('sit', 'rest', 'sad about its toy', 6, { anim: 'sad' });
        if (!react) {
          if (cur?.kind === 'watch' || cur?.kind === 'idle' || cur?.kind === 'look') this.end(cur, true);
          return;
        }
        if (!cur || cur.interruptible) this.interrupt(react);
        else this.queued = react; // finish the power first, then react
        return;
      }
    }
  }

  private pokeCount() {
    return this.sim.bus.log.filter((l) => l.e.type === 'user.poked' && this.sim.time - l.t < 20).length;
  }

  private awayFrom(p: Vec, d: number): Vec {
    const me = this.sim.creature!.center();
    const dir = me.x >= p.x ? 1 : -1;
    let x = me.x + dir * d;
    if (x < 60 || x > 1540) x = me.x - dir * d; // cornered: go the other way
    return { x: clamp(x, 60, 1540), y: me.y };
  }

  // =========================================================================
  /** Reflexive responses to incoming objects (bypass deliberation). */
  private checkThreats() {
    const p = this.percept;
    const c = this.sim.creature!;
    if (!p || !p.threats.length || this.mind.body.stunned) return;
    const cur = this.current;
    if (cur?.kind === 'dodge' || cur?.kind === 'recover') return;
    const th = p.threats.sort((a, b) => a.eta - b.eta)[0];
    const seen = this.threatSeen.get(th.prop.id) ?? -10;
    if (this.sim.time - seen < 1.5) return;
    this.threatSeen.set(th.prop.id, this.sim.time);
    if (cur?.kind === 'sleep') return; // sleeping characters don't see it coming
    const E = this.mind.emotions.v;
    const T = this.T;
    c.lookAt(th.from, 1);
    if (this.sim.abilities.usable('shield') && th.severity > 0.3 && (T.brave > 0.5 || E.fear > 0.2)) {
      this.interrupt(this.act('ability', 'safety', 'shielding', 3, { plan: { id: 'shield', score: 2 }, interruptible: false }));
      return;
    }
    const caution = E.fear + T.shy * 0.5 - T.brave * 0.3 + this.mind.familiarity(th.prop.key, th.prop.kind) * 0.2;
    if (caution > 0.15 || th.severity > 0.6) {
      const dir = c.center().x >= th.from.x ? 1 : -1;
      this.interrupt(this.act('dodge', 'reflex', 'look out!', 0.8, { interruptible: false, n: { dir } }));
    }
  }

  // =========================================================================
  // Layer 3 + 4: motivation and decision
  private decide(): Action | null {
    const sim = this.sim;
    const c = sim.creature!;
    const M = this.mind;
    const E = M.emotions.v;
    const N = M.needs.v;
    const B = M.body;
    const R = M.rel;
    const T = this.T;
    const P = this.percept ?? perceive(sim, M, null);
    const me = c.center();
    const will = M.willingness;
    const cur = P.cursor;
    const cursorRecent = cur.active && cur.idle < 3;
    const cands: Action[] = [];
    const add = (a: Action, s: number) => {
      if (!(s > 0.01)) return;
      const repeats = this.recent.filter((r) => r.kind === a.kind && sim.time - r.at < 40).length;
      if (a.kind !== 'idle' && a.kind !== 'sleep') s *= Math.pow(0.75, repeats);
      a.score = s;
      cands.push(a);
    };
    const near = (o: ObjInfo) => clamp(1.3 - o.dist / 1100, 0.2, 1.3);

    // ---------- motives (0..~1.5)
    const mRest = N.rest * 1.1 + (1 - B.stamina) * 0.5 + B.pain * 0.6 + (B.health < 40 ? 0.5 : 0) + E.sadness * 0.2;
    const mSafety = N.safety * 1.2 + E.fear * 0.9;
    const mSocial = N.social * 0.9 + E.happiness * 0.15;
    const mSpace = cur.active ? Math.max(0, -will) * 1.1 + E.anger * 0.4 : 0;
    const mPlay = (N.fun * 0.85 + E.excitement * 0.3 + E.happiness * 0.15) * (1 - E.sadness * 0.5) * (1 - E.fear * 0.4);
    const mNovelty = (N.novelty * 0.7 + E.curiosity * 0.6) * (1 - E.fear * 0.5) * (1 - E.sadness * 0.3);
    const mMastery = N.mastery * 0.7 + E.excitement * 0.25;
    const mFood = N.hunger * 1.1;
    const mMischief = T.mischievous * (0.25 + E.excitement * 0.4) * (cur.active ? 1 : 0.4);
    const tired = B.collapsed || B.fatigue > 0.7;

    // ---------- rest
    add(this.act('idle', 'idle', 'chilling', 1.5 + Math.random() * 3 * (0.5 + T.calm)), (0.22 + T.calm * 0.3) * (1 - this.boredom * 0.5) + mRest * 0.2);
    add(this.act('look', 'novelty', 'looking around', 2 + Math.random()), 0.15 + E.curiosity * 0.25 + mSafety * 0.15);
    if (B.fatigue > 0.5 || B.collapsed) add(this.act('sleep', 'rest', B.collapsed ? 'collapsed, needs rest' : 'napping', 30, { anim: 'sleep' }), mRest * 1.2 * this.m('do:sleep'));
    add(this.act('sit', 'rest', E.sadness > 0.4 ? 'moping' : B.pain > 0.3 ? 'nursing its bruises' : 'sitting', 4 + Math.random() * 6, { anim: E.sadness > 0.4 ? 'sad' : 'sit' }), (mRest * 0.7 + T.calm * 0.1 + E.sadness * 0.4) * this.m('do:sit'));
    if (tired) return this.choose(cands); // too tired to do anything else

    // ---------- safety
    if (P.feared) {
      const f = P.feared;
      add(this.act('avoid', 'safety', f.hazard > 0.3 ? 'keeping away from the fire' : `keeping away from the ${f.kind}`, 4, { target: f.prop }), mSafety * 0.9 + (1 - f.dist / 260) * 0.5 * (1 - T.brave * 0.5));
    }
    if (E.fear > 0.45) {
      add(this.act('cower', 'safety', 'cowering', 3, { anim: 'cower' }), mSafety * 0.8);
      add(this.act('hide', 'safety', 'hiding', 6), mSafety * (0.6 + T.shy * 0.6));
    }

    // ---------- the user: space or company
    if (cur.active) {
      if (will < -0.1) {
        add(this.act('sulk', 'space', E.anger > E.fear ? 'sulking' : 'keeping its distance', 5, { anim: 'sulk' }), mSpace * (0.5 + E.anger) * this.m('do:sulk'));
        if (cur.dist < 260) add(this.act('walkAway', 'space', 'walking away from you', 3, { point: this.awayFrom(cur, 300) }), mSpace * (0.7 + E.fear * 0.6));
      } else {
        if (cur.dist > 120) add(this.act('approachUser', 'social', 'coming over to you', 6), mSocial * will * 1.3 * this.m('do:approach'));
        if (cursorRecent) add(this.act('chase', 'play', 'chasing the cursor', 3 + Math.random() * 4), (mPlay * 0.6 + mSocial * 0.3) * (0.5 + T.playful) * this.m('follow:cursor'));
        if (this.waveWanted > 0 || (cur.dist < 450 && sim.time - this.lastWave > 30))
          add(this.act('wave', 'social', 'waving at you', 1.8, { anim: 'wave' }), mSocial * (0.6 + T.playful * 0.4 - T.shy * 0.3) + (this.waveWanted > 0 ? 0.8 : 0));
        if (P.favourite && N.social > 0.35 && will > 0.25 && cur.dist > 150)
          add(this.act('invite', 'social', `bringing you its ${P.favourite.kind}`, 9, { target: P.favourite.prop }), (mSocial * 0.8 + mPlay * 0.4) * will);
        if (T.mischievous + T.playful > 1.05 && will > 0.05) add(this.act('peekaboo', 'mischief', 'playing hide and seek', 8), mMischief * 0.8 + mPlay * 0.2);
        if (T.mischievous > 0.5 && will > 0 && cur.dist < 600) add(this.act('pretendSleep', 'mischief', 'sleeping… or is it?', 12, { anim: 'sleep' }), mMischief * 0.6);
      }
    } else if (N.social > 0.6 && R.affection > 0.3) {
      // misses you: waits by where you usually are, sometimes waves into the void
      add(this.act('look', 'social', 'looking for you', 3), mSocial * 0.4);
    }

    // ---------- objects: play, curiosity, food, retrieval
    const taken = this.takenToy;
    if (taken && !taken.prop.removed && sim.time - taken.at < 25) {
      const fresh = clamp(1 - (sim.time - taken.at) / 10, 0, 1); // the loss is most pressing right after
      const want = E.frustration * 0.8 + fresh * 0.5 + Math.max(0, M.attitude(taken.prop.key, KIND_NAME[taken.prop.kind])) * 0.5 + T.energetic * 0.2 + T.mischievous * 0.2;
      add(this.act('retrieve', 'retrieve', `trying to get its ${KIND_NAME[taken.prop.kind]} back`, 10, { target: taken.prop }), want * (E.fear > 0.5 ? 0.3 : 1));
    }
    for (const o of P.objects) {
      const p = o.prop;
      if (p.heldBy) continue;
      // favourites are worth walking across the room for
      const nearF = o.attitude > 0.3 ? Math.max(near(o), 0.95) : near(o);
      const like = Math.exp(o.attitude * 1.4);
      const unfamiliar = 1 - o.familiarity;
      // shy characters are wary of new things; brave ones are drawn to them
      const wariness = clamp(unfamiliar * (T.shy * 0.6 - T.brave * 0.3 + E.fear * 0.8), 0, 0.9);
      if (p.kind === 'treat' && o.movable) {
        add(this.act('eat', 'food', this.giftFromUser.has(p.key) ? 'eating your gift' : 'going for a snack', 10, { target: p }), mFood * nearF * (1 - E.fear * 0.5) * this.m('kind:treat'));
        continue;
      }
      if (o.hazard > 0.3) {
        // fire: fascination or caution depends on who you are and what you've learned
        const fascination = E.curiosity * 0.6 + T.chaotic * 0.3 + this.pref('ability:fire') * 0.3 + this.pref('material:fire') * 0.3;
        if (o.dist < 900) add(this.act('watch', 'novelty', 'watching it burn', 5, { target: p }), mNovelty * clamp(fascination, 0, 1.2));
        continue;
      }
      if (this.blocked(`play:${p.key}`) && this.blocked(`investigate:${p.key}`)) continue;
      if (o.movable && !this.blocked(`investigate:${p.key}`))
        add(
          this.act('investigate', 'novelty', unfamiliar > 0.7 ? `inspecting the new ${o.kind}` : `checking on the ${o.kind}`, 9, { target: p }),
          mNovelty * (0.3 + unfamiliar * 1.1 + p.novelty) * nearF * (1 - wariness) * this.m(`interact:${o.kind}`),
        );
      if (o.movable && o.sameLevel && !this.blocked(`play:${p.key}`) && B.stamina > 0.2)
        add(
          this.act('play', 'play', o.kind === 'ball' ? 'playing with the ball' : `pushing the ${o.kind}`, 8, { target: p }),
          mPlay * (0.45 + T.playful * 0.35) * (o.kind === 'ball' ? 1.25 : 1) * like * nearF * (1 - wariness) * (o.attitude < -0.3 ? 0.2 : 1),
        );
      if (o.movable && sim.physics.mass(p) < 9 && (o.attitude > 0.2 || T.mischievous > 0.55) && !this.blocked(`carry:${p.key}`))
        add(
          this.act('carry', T.mischievous > 0.55 && cur.active && will < 0.4 ? 'mischief' : 'play', T.mischievous > 0.55 && cur.active && will < 0.4 ? `running off with the ${o.kind}` : `carrying the ${o.kind}`, 9, { target: p }),
          (mPlay * 0.4 + mMischief * 0.6) * like * nearF,
        );
      // retaliate against something that hurt it (brave & has a way to do it)
      if (o.attitude < -0.5 && T.brave > 0.55 && o.movable && o.dist < 500) {
        const plan = sim.abilities.plans().find((pl) => (pl.id === 'energyBlast' || pl.id === 'fire' || pl.id === 'superStrength') && pl.target === p);
        if (plan) add(this.act('ability', 'mastery', `getting back at the ${o.kind}`, 8, { plan, interruptible: false }), (E.anger + 0.3) * T.brave);
      }
      // climbing on top of things
      const bb = sim.physics.aabb(p);
      const rise = c.feetY() - bb.y;
      if (bb.w > c.w * 0.9 && rise > 30 && rise < c.jumpReach() && o.dist < 700 && !this.blocked(`climb:${p.key}`) && !(me.x > bb.x && me.x < bb.x + bb.w && c.feetY() <= bb.y + 4))
        add(this.act('climb', 'novelty', `climbing the ${o.kind}`, 6, { target: p }), (mNovelty * 0.4 + mPlay * 0.3) * (0.5 + T.brave * 0.6) * nearF * this.m('do:climb') * (B.stamina > 0.3 ? 1 : 0.2));
    }

    // ---------- explore
    if (B.stamina > 0.25) {
      let best = 0;
      for (let i = 1; i < this.visited.length; i++) if (this.visited[i] > this.visited[best]) best = i;
      const ex = ((best + 0.5) / this.visited.length) * 1600;
      if (Math.abs(ex - me.x) > 250) add(this.act('explore', 'novelty', 'exploring', 8, { point: { x: ex, y: me.y } }), (mNovelty * 0.6 + this.boredom * 0.4) * clamp(this.visited[best] / 30, 0.3, 1.5) * this.m('do:explore'));
      add(this.act('wander', 'idle', 'wandering', 6, { point: { x: clamp(me.x + (Math.random() - 0.5) * 600, 60, 1540), y: me.y } }), (0.2 + T.energetic * 0.2 + this.boredom * 0.4) * (1 - E.sadness * 0.4));
      if (E.excitement > 0.3 || E.happiness > 0.55) add(this.act('hop', 'play', 'bouncing with joy', 2.5), (E.excitement * 0.5 + E.happiness * 0.2) * this.m('do:jump'));
    }

    // ---------- powers: practise and experiment
    if (B.stamina > 0.2) {
      for (const plan of sim.abilities.plans()) {
        const learned = this.pref(`ability:${plan.id}`);
        // experimenting: less practised powers are more interesting
        const prof = sim.abilities.proficiency(plan.id);
        const exploreBonus = (1 - prof) * E.curiosity * 0.4;
        add(this.act('ability', 'mastery', `using ${ABILITY_INFO[plan.id].label}`, 8, { plan, interruptible: false }), plan.score * (mMastery * 0.7 + exploreBonus + T.brave * 0.1) * Math.exp(learned * 0.9) * (1 - E.fear * 0.4));
      }
    }

    return this.choose(cands);
  }

  private choose(cands: Action[]): Action | null {
    if (!cands.length) return null;
    const T = this.T;
    // occasionally do something unexpected — but only among things that make sense
    const top = cands.slice().sort((a, b) => b.score - a.score).slice(0, 6);
    if (Math.random() < T.chaotic * 0.06) return top[(Math.random() * top.length) | 0];
    const temp = clamp(0.16 + T.chaotic * 0.25 - T.calm * 0.08, 0.08, 0.45);
    const maxS = top[0].score;
    let total = 0;
    const w = top.map((c) => {
      const v = Math.exp((c.score - maxS) / temp);
      total += v;
      return v;
    });
    let r = Math.random() * total;
    for (let i = 0; i < top.length; i++) {
      r -= w[i];
      if (r <= 0) return top[i];
    }
    return top[0];
  }

  // =========================================================================
  // Layer 5: execution
  private navigate(x: number, speed: number, allowPush = false): 'ok' | 'blocked' | 'arrived' {
    const c = this.sim.creature!;
    const mob = this.mind.body.mobility * this.mind.posture.speed;
    const d = c.moveToward(x, speed * mob);
    if (d < 16) return 'arrived';
    if (!c.grounded) return 'ok';
    const dir = Math.sign(x - c.center().x);
    const probe = c.probeAhead(dir);
    if (probe.height === 0 || probe.height <= 14) return 'ok';
    if (allowPush && probe.prop && !probe.prop.isStatic) return 'ok';
    if (probe.height <= c.jumpReach() && this.mind.body.stamina > 0.05) {
      if (c.jump(probe.height + 28, dir * Math.max(120, Math.min(speed, 220)))) {
        this.mind.body.exert(0.03);
        this.sim.remember({ event: 'jumped_over', context: 'obstacle', behaviour: 'do:jump', valence: 0.3, weight: 0.3 });
      }
      return 'ok';
    }
    return 'blocked';
  }

  private dropCarried() {
    const c = this.sim.creature!;
    const p = c.carrying;
    if (!p) return;
    c.carrying = null;
    p.heldBy = false;
    if (p.bodies[0]) Matter.Body.setVelocity(p.bodies[0], { x: c.facing * 2, y: -1 });
  }

  private tick(a: Action, dt: number): 'run' | 'done' | 'fail' {
    const sim = this.sim;
    const c = sim.creature!;
    const M = this.mind;
    const T = this.T;
    const E = M.emotions.v;
    const walk = 95 + T.energetic * 70;
    const run = 250 + T.energetic * 90;
    const timeUp = a.t > a.max;
    if (timeUp) return ['idle', 'look', 'sit', 'sleep', 'chase', 'sulk', 'cower', 'watch', 'recover', 'react', 'laugh', 'pretendSleep', 'dodge', 'wave', 'celebrate', 'avoid', 'hide'].includes(a.kind) ? 'done' : 'fail';
    if (a.target && a.target.removed && a.kind !== 'watch') return 'fail';
    if (M.body.stunned && a.kind !== 'recover') {
      this.interrupt(this.act('recover', 'reflex', 'seeing stars', M.body.stun, { interruptible: false, anim: 'stunned' }));
      return 'run';
    }
    if (a.anim) c.actionAnim = a.anim;
    const cur = sim.cursor;
    const curPt = { x: cur.x, y: cur.y };

    switch (a.kind) {
      case 'idle':
      case 'react':
      case 'laugh':
      case 'recover': {
        c.stop();
        if (a.kind === 'react' || a.kind === 'recover' || a.kind === 'laugh') c.forceAnim = a.anim ?? 'react';
        if (a.kind === 'idle' && cur.active && sim.time - cur.lastMove < 1 && M.willingness > -0.2 && dist(cur, c.center()) < 500) c.lookAt(curPt, 0.5);
        if (a.kind === 'laugh' && Math.random() < dt * 3) sim.particles.emit(c.headPos().x + c.facing * 18, c.headPos().y - 10, { kind: 'note', count: 1, color: '#f472b6', speed: 40, life: 0.8, size: 16 });
        return 'run';
      }
      case 'look': {
        c.stop();
        c.actionAnim = 'look';
        if (a.phase === 0 && a.t > a.max * 0.5) {
          a.phase = 1;
          c.face(-c.facing);
        }
        return 'run';
      }
      case 'dodge': {
        if (a.phase === 0) {
          a.phase = 1;
          if (!c.jump(c.jumpReach() * 0.5, (a.n.dir ?? 1) * 220)) c.desiredVx = (a.n.dir ?? 1) * run;
        }
        return c.grounded && a.t > 0.3 ? 'done' : 'run';
      }
      case 'wander':
      case 'explore':
      case 'flee':
      case 'walkAway': {
        const sp = a.kind === 'wander' ? walk : a.kind === 'walkAway' ? walk * 1.2 : run;
        const r = this.navigate(a.point!.x, sp);
        if (a.kind === 'walkAway' && cur.active) c.lookAt(curPt, 0.3);
        if (r === 'arrived') return 'done';
        if (r === 'blocked') return 'fail';
        return 'run';
      }
      case 'sulk': {
        c.stop();
        c.actionAnim = 'sulk';
        // turn its back on you; move off if you come too close
        if (cur.active) {
          c.face(c.center().x - cur.x);
          if (dist(cur, c.center()) < 110 && a.n.moved === undefined) {
            a.n.moved = 1;
            this.queued = this.act('walkAway', 'space', 'moving away from you', 2, { point: this.awayFrom(curPt, 220) });
            return 'done';
          }
        }
        if (E.anger < 0.2 && M.rel.annoyance < 0.2 && a.t > 2) return 'done';
        return 'run';
      }
      case 'cower': {
        c.stop();
        c.actionAnim = 'cower';
        const look = a.point ?? (this.percept?.feared?.c ?? this.percept?.threats[0]?.from);
        if (look) c.lookAt(look, 0.4);
        if (E.fear < 0.25 && a.t > 1.5) return 'done';
        return 'run';
      }
      case 'hide': {
        // go behind the nearest solid object, on the side away from what scares it
        const scary = this.percept?.feared?.c ?? (cur.active ? curPt : null);
        if (a.phase === 0) {
          const covers = (this.percept?.objects ?? []).filter((o) => o.dist < 600 && o.prop.bbox.h > c.h * 0.35 && o.hazard === 0);
          const cover = covers[0];
          const sx = scary ? scary.x : c.center().x - c.facing * 100;
          a.n.x = cover ? cover.c.x + (cover.c.x >= sx ? 1 : -1) * (sim.physics.aabb(cover.prop).w / 2 + c.w) : this.awayFrom({ x: sx, y: 0 }, 350).x;
          a.phase = 1;
        }
        if (a.phase === 1) {
          const r = this.navigate(a.n.x, run);
          if (r === 'arrived' || r === 'blocked') a.phase = 2;
          return 'run';
        }
        c.stop();
        c.actionAnim = 'cower';
        if (scary) c.lookAt(scary, 0.4);
        if (E.fear < 0.25 && a.t > 2) return 'done';
        return 'run';
      }
      case 'avoid': {
        const t = a.target!;
        const tc = sim.physics.center(t);
        const d = Math.abs(tc.x - c.center().x);
        c.lookAt(tc, 0.4);
        if (d > 280) {
          c.stop();
          c.actionAnim = E.fear > 0.4 ? 'cower' : 'idle';
          return a.t > 2 ? 'done' : 'run';
        }
        const r = this.navigate(this.awayFrom(tc, 320).x, walk * 1.4);
        return r === 'blocked' ? 'fail' : 'run';
      }
      case 'approachUser': {
        if (!cur.active) return 'fail';
        const dx = cur.x - c.center().x;
        c.lookAt(curPt, 0.4);
        if (Math.abs(dx) < 70) {
          c.stop();
          c.face(dx);
          c.actionAnim = M.emotions.v.happiness > 0.45 ? 'beckon' : 'idle';
          if (a.n.at === undefined) a.n.at = a.t;
          return a.t - a.n.at > 1.6 ? 'done' : 'run';
        }
        const r = this.navigate(cur.x, Math.abs(dx) > 300 ? run : walk);
        return r === 'blocked' ? 'fail' : 'run';
      }
      case 'chase': {
        if (!cur.active || sim.time - cur.lastMove > 4) return 'done';
        const dx = cur.x - c.center().x;
        const sp = Math.abs(dx) > 260 ? run : walk;
        c.lookAt(curPt, 0.4);
        if (Math.abs(dx) < 50) {
          c.stop();
          c.face(dx);
          c.actionAnim = 'idle';
          const above = c.feetY() - cur.y;
          if (above > c.h * 0.9 && above < c.h + c.jumpReach() && Math.random() < dt * 1.5 && c.canJump()) c.jump(Math.min(c.jumpReach(), above - c.h * 0.6), 0);
        } else {
          const r = this.navigate(cur.x, sp);
          if (r === 'blocked') return 'fail';
          if (sp === run) a.n.ran = (a.n.ran ?? 0) + dt;
        }
        return 'run';
      }
      case 'retaliate': {
        // run up to the cursor and swat at it, then scamper off
        const dx = cur.x - c.center().x;
        if (a.phase === 0) {
          if (Math.abs(dx) < 70 || a.t > 1.6) {
            a.phase = 1;
            a.n.t0 = a.t;
          } else this.navigate(cur.x, run);
          return 'run';
        }
        c.stop();
        c.face(dx);
        c.forceAnim = 'throw';
        if (a.t - a.n.t0 > 0.45) {
          sim.particles.emit(c.rig.joints.handR.x, c.rig.joints.handR.y, { kind: 'spark', count: 6, color: '#fbbf24', speed: 160, life: 0.3 });
          this.queued = this.act('flee', 'mischief', 'running off giggling', 1.5, { point: this.awayFrom(curPt, 260) });
          return 'done';
        }
        return 'run';
      }
      case 'wave': {
        c.stop();
        c.actionAnim = 'wave';
        if (cur.active) {
          c.face(cur.x - c.center().x);
          c.lookAt(curPt, 0.4);
        }
        this.lastWave = sim.time;
        this.waveWanted = 0;
        return 'run';
      }
      case 'investigate':
      case 'watch': {
        const p = a.target!;
        if (p.removed) return a.kind === 'watch' ? 'done' : 'fail';
        const pc = sim.physics.center(p);
        const bb = sim.physics.aabb(p);
        const keep = a.kind === 'watch' ? 170 + M.emotions.v.fear * 120 : bb.w / 2 + c.w * 0.5 + 18;
        if (a.phase === 0) {
          const side = pc.x > c.center().x ? -1 : 1;
          const standX = pc.x + side * keep;
          const r = this.navigate(standX, a.t > 4 ? run : walk);
          c.lookAt(pc, 0.4);
          if (r === 'arrived' || Math.abs(c.center().x - standX) < 20) {
            a.phase = 1;
            a.n.t0 = a.t;
          } else if (r === 'blocked') return 'fail';
          return 'run';
        }
        c.stop();
        c.face(pc.x - c.center().x);
        c.lookAt(pc, 0.5);
        c.actionAnim = a.kind === 'watch' ? (M.emotions.v.fear > 0.35 ? 'cower' : 'look') : bb.y + bb.h * 0.5 > c.center().y ? 'crouch' : 'look';
        const el = a.t - a.n.t0;
        // a careful poke at something new… which may knock it over
        if (a.kind === 'investigate' && el > 1.3 && !a.n.poked && p.bodies[0] && !p.isStatic && T.curious + T.playful + T.mischievous > 1.1 && M.emotions.v.fear < 0.4) {
          a.n.poked = 1;
          Matter.Body.setVelocity(p.bodies[0], { x: p.bodies[0].velocity.x + c.facing * (1.5 + T.energetic * 2), y: p.bodies[0].velocity.y - 1 });
          p.lastCause = { by: 'character', t: sim.time };
        }
        if (el > (a.kind === 'watch' ? 4 : 2.2)) {
          p.novelty = 0;
          return 'done';
        }
        return 'run';
      }
      case 'play': {
        const p = a.target!;
        const b = p.bodies[0];
        if (!b || p.isStatic || p.heldBy || p.frozen > 0) return 'fail';
        const pc = sim.physics.center(p);
        const bb = sim.physics.aabb(p);
        if (a.phase === 0) {
          if (a.n.dir === undefined) {
            const spaceRight = 1600 - (bb.x + bb.w),
              spaceLeft = bb.x;
            a.n.dir = Math.abs(spaceRight - spaceLeft) < 300 ? (pc.x > c.center().x ? 1 : -1) : spaceRight > spaceLeft ? 1 : -1;
            if (a.n.toward !== undefined) a.n.dir = a.n.toward;
          }
          const standX = pc.x - a.n.dir * (bb.w / 2 + c.w / 2 + 2);
          const r = this.navigate(standX, walk);
          if (r === 'blocked') return 'fail';
          if (Math.abs(c.center().x - standX) < 16 || r === 'arrived') {
            a.phase = 1;
            a.n.t0 = a.t;
            a.n.x0 = pc.x;
          }
          return 'run';
        }
        const el = a.t - a.n.t0;
        c.face(a.n.dir);
        const strong = sim.abilities.affinity('superStrength') >= 0.5 ? 3 : 1;
        const m = sim.physics.mass(p);
        if (p.kind === 'ball') {
          if (!a.n.kicked) {
            c.desiredVx = a.n.dir * walk;
            if (Math.abs(c.center().x - pc.x) < bb.w / 2 + c.w / 2 + 8) {
              a.n.kicked = 1;
              const power = 6 + T.energetic * 6 + E.anger * 4;
              Matter.Body.setVelocity(b, { x: a.n.dir * power, y: -4 - T.playful * 4 });
              p.lastCause = { by: 'character', t: sim.time };
              sim.particles.emit(pc.x, pc.y, { kind: 'spark', count: 8, color: '#a78bfa', speed: 200, life: 0.35 });
              p.lastTouched = sim.time;
              p.interactions++;
              M.body.exert(0.04);
            }
          } else {
            c.stop();
            c.actionAnim = 'celebrate';
            if (a.t - a.n.t0 > 1.4) return 'done';
          }
          return el > 3 ? 'fail' : 'run';
        }
        c.pushing = true;
        M.body.exert(dt * 0.03);
        c.desiredVx = a.n.dir * clamp((70 * strong * 18) / Math.max(6, m), 25, 140);
        const moved = Math.abs(pc.x - a.n.x0);
        if (el > 1.6 && moved < 10) {
          // too heavy / blocked: change strategy
          sim.growAbility('superStrength', 0.04);
          if (sim.abilities.usable('superStrength')) {
            this.queued = this.act('ability', 'mastery', 'using Super Strength', 8, { plan: { id: 'superStrength', score: 1, target: p }, interruptible: false });
            return 'done';
          }
          return 'fail';
        }
        if (el > 1.8 + T.mischievous * 2 || moved > 260) {
          if (moved > 40) {
            sim.remember({ event: 'pushed', context: KIND_NAME[p.kind], behaviour: `interact:${KIND_NAME[p.kind]}`, valence: 0.5 });
            if (!sim.hasMemory('pushed')) sim.moment(`${sim.name()} learned to push objects.`, 'spark');
            if (m > 25) sim.growAbility('superStrength', 0.03);
            p.lastTouched = sim.time;
            p.lastCause = { by: 'character', t: sim.time };
            p.interactions++;
            return 'done';
          }
          return 'fail';
        }
        return 'run';
      }
      case 'invite': {
        // walk to the favourite toy and push/kick it toward the user
        if (!cur.active) return 'fail';
        if (a.phase === 0) {
          a.phase = 1;
          const toward = cur.x > sim.physics.center(a.target!).x ? 1 : -1;
          const play = this.act('play', 'social', a.label, 8, { target: a.target, n: { toward } });
          this.queued = this.act('wave', 'social', 'inviting you to play', 1.8, { anim: 'beckon' });
          this.current = { ...play, score: a.score };
          return 'run';
        }
        return 'done';
      }
      case 'carry': {
        const p = a.target!;
        if (!p.bodies[0] || p.isStatic || (p.heldBy && c.carrying !== p)) return 'fail';
        const pc = sim.physics.center(p);
        if (a.phase === 0) {
          const r = this.navigate(pc.x - Math.sign(pc.x - c.center().x) * (c.w * 0.4), walk);
          if (r === 'blocked') return 'fail';
          if (Math.abs(pc.x - c.center().x) < c.w + sim.physics.aabb(p).w / 2 + 6) {
            c.carrying = p;
            p.heldBy = true;
            p.lastTouched = sim.time;
            a.phase = 1;
            const steal = a.goal === 'mischief';
            const tx = steal && cur.active ? this.awayFrom(curPt, 420).x : cur.active && M.willingness > 0.3 ? cur.x : clamp(c.center().x + (Math.random() - 0.5) * 700, 80, 1520);
            a.n.tx = tx;
          }
          return 'run';
        }
        c.forceAnim = Math.abs(c.vx) > 25 ? null : 'lift';
        c.actionAnim = 'lift';
        const r = this.navigate(a.n.tx, a.goal === 'mischief' ? run : walk);
        if (r === 'arrived' || r === 'blocked' || a.t > a.max - 0.5) {
          this.dropCarried();
          p.lastCause = { by: 'character', t: sim.time };
          return 'done';
        }
        return 'run';
      }
      case 'retrieve': {
        const p = a.target!;
        const pc = sim.physics.center(p);
        c.lookAt(pc, 0.4);
        if (p.heldBy && c.carrying !== p) {
          // you have it: follow you, jump at it
          const dx = pc.x - c.center().x;
          if (Math.abs(dx) > 40) this.navigate(pc.x, run);
          else {
            c.stop();
            if (c.canJump() && Math.random() < dt * 2) c.jump(Math.min(c.jumpReach(), Math.max(30, c.feetY() - pc.y)), 0);
          }
          return 'run';
        }
        // it's free again: go and play with it
        this.takenToy = null;
        this.queued = this.act('play', 'play', `getting its ${KIND_NAME[p.kind]} back`, 8, { target: p });
        return 'done';
      }
      case 'eat': {
        const p = a.target!;
        if (p.heldBy) return 'fail';
        const pc = sim.physics.center(p);
        if (a.phase === 0) {
          const r = this.navigate(pc.x - Math.sign(pc.x - c.center().x) * (c.w * 0.5 + 6), walk * 1.2);
          if (r === 'blocked') return 'fail';
          if (Math.abs(pc.x - c.center().x) < c.w + 20 && Math.abs(pc.y - c.center().y) < c.h) {
            a.phase = 1;
            a.n.t0 = a.t;
          }
          return 'run';
        }
        c.stop();
        c.face(pc.x - c.center().x);
        c.actionAnim = 'eat';
        if (Math.random() < dt * 6) sim.particles.emit(pc.x, pc.y, { kind: 'glow', count: 1, color: '#84cc16', speed: 60, life: 0.4, size: 4, gravity: 300 });
        if (a.t - a.n.t0 > 1.4) {
          const gift = this.giftFromUser.has(p.key);
          sim.env.damage(p, 999, 'eaten', 'character');
          sim.bus.emit({ type: 'character.ate', obj: p.key, byUser: gift });
          return 'done';
        }
        return 'run';
      }
      case 'pretendSleep': {
        c.stop();
        c.actionAnim = 'sleep';
        if (Math.random() < dt * 0.8) sim.particles.emit(c.headPos().x + 6, c.headPos().y - 14, { kind: 'z', count: 1, color: '#8b5cf6', speed: 26, angle: -Math.PI / 2 - 0.4, spread: 0.3, life: 1.6, size: 20, drag: 0.2 });
        // if you come close without poking: BOO!
        if (cur.active && dist(cur, c.center()) < 90 && a.t > 2) {
          this.queued = this.act('laugh', 'mischief', 'boo!', 1.4, { anim: 'laugh' });
          M.flags.laugh = 1.4;
          return 'done';
        }
        return 'run';
      }
      case 'peekaboo': {
        const sx = cur.active ? cur.x : c.center().x;
        if (a.phase === 0) {
          const covers = (this.percept?.objects ?? []).filter((o) => o.prop.bbox.h > c.h * 0.3 && o.dist < 700 && o.hazard === 0);
          const cover = covers[0];
          a.n.x = cover ? cover.c.x + (cover.c.x >= sx ? 1 : -1) * (sim.physics.aabb(cover.prop).w / 2 + c.w) : this.awayFrom({ x: sx, y: 0 }, 380).x;
          a.phase = 1;
        }
        if (a.phase === 1) {
          const r = this.navigate(a.n.x, run);
          if (r !== 'ok') {
            a.phase = 2;
            a.n.t0 = a.t;
            a.n.wait = 1.5 + Math.random() * 2.5;
          }
          return 'run';
        }
        if (a.phase === 2) {
          c.stop();
          c.actionAnim = 'cower';
          if (a.t - a.n.t0 > a.n.wait) {
            a.phase = 3;
            a.n.t0 = a.t;
            M.flags.laugh = 1.2;
            c.jump(c.jumpReach() * 0.5, 0);
          }
          return 'run';
        }
        c.actionAnim = 'celebrate';
        if (cur.active) c.face(cur.x - c.center().x);
        return a.t - a.n.t0 > 1.2 ? 'done' : 'run';
      }
      case 'climb': {
        const p = a.target!;
        const bb = sim.physics.aabb(p);
        if (a.phase === 0) {
          const fromLeft = c.center().x < bb.x + bb.w / 2;
          const edge = fromLeft ? bb.x : bb.x + bb.w;
          const startX = edge + (fromLeft ? -1 : 1) * (c.w * 0.6 + 26);
          const r = this.navigate(startX, walk);
          if (r === 'blocked') return 'fail';
          if (Math.abs(c.center().x - startX) < 18 || r === 'arrived') {
            const rise = c.feetY() - bb.y;
            if (rise > c.jumpReach()) return 'fail';
            c.face(fromLeft ? 1 : -1);
            if (c.jump(rise + 34, (fromLeft ? 1 : -1) * clamp(bb.w * 0.9, 120, 230))) {
              M.body.exert(0.04);
              a.phase = 1;
              a.n.t0 = a.t;
            }
          }
          return 'run';
        }
        if (a.t - a.n.t0 > 0.3 && c.grounded) {
          c.stop();
          const onTop = c.feetY() <= bb.y + 10 && c.center().x > bb.x - 6 && c.center().x < bb.x + bb.w + 6;
          if (onTop) {
            sim.remember({ event: 'climbed', context: KIND_NAME[p.kind], behaviour: 'do:climb', valence: 0.5 });
            p.lastTouched = sim.time;
            M.flags.pride = 1.5;
            return 'done';
          }
          return 'fail';
        }
        return 'run';
      }
      case 'sit': {
        c.stop();
        c.actionAnim = a.anim ?? 'sit';
        if (a.anim !== 'sad' && Math.random() < dt * 0.15 && T.calm > 0.5) sim.particles.emit(c.headPos().x + 14, c.headPos().y - 20, { kind: 'note', count: 1, color: '#a78bfa', speed: 30, life: 1.4, size: 22, gravity: -20 });
        if (M.body.fatigue > 0.75 && a.t > 3) {
          this.queued = this.act('sleep', 'rest', 'dozing off', 30, { anim: 'sleep' });
          return 'done';
        }
        return 'run';
      }
      case 'sleep': {
        c.stop();
        c.actionAnim = 'sleep';
        a.n.z = (a.n.z ?? 0) + dt;
        if (a.n.z > 1.3) {
          a.n.z = 0;
          const h = c.headPos();
          sim.particles.emit(h.x + 6, h.y - 14, { kind: 'z', count: 1, color: '#8b5cf6', speed: 26, angle: -Math.PI / 2 - 0.4, spread: 0.3, life: 1.8, size: 20 + Math.random() * 8, drag: 0.2 });
        }
        if (M.body.fatigue < 0.08 && M.body.health > 60 && a.t > 4) return 'done';
        return 'run';
      }
      case 'celebrate': {
        c.stop();
        c.actionAnim = 'celebrate';
        if ((a.phase === 0 && a.t > 0.1) || (a.phase === 1 && a.t > 0.85)) {
          a.phase++;
          if (M.body.stamina > 0.1) c.jump(c.jumpReach() * 0.35, 0);
          const h = c.headPos();
          sim.particles.emit(h.x, h.y - 10, { kind: Math.random() < 0.5 ? 'heart' : 'glow', count: 4, color: ['#f472b6', '#a78bfa', '#c084fc'], speed: 90, life: 1, size: 16, gravity: -30 });
        }
        return 'run';
      }
      case 'hop': {
        if (c.grounded && (a.n.next ?? 0) <= a.t) {
          a.n.count = (a.n.count ?? 0) + 1;
          if (a.n.count > 3 || M.body.stamina < 0.1) return 'done';
          c.jump(c.jumpReach() * (0.35 + Math.random() * 0.4), c.facing * (Math.random() < 0.5 ? 0 : 90));
          M.body.exert(0.03);
          a.n.next = a.t + 0.55;
        }
        return 'run';
      }
      case 'ability': {
        if (a.phase === 0) {
          if (!sim.abilities.start(a.plan!)) return 'fail';
          a.phase = 1;
        }
        return sim.abilities.tick(dt) ? 'run' : 'done';
      }
    }
    return 'done';
  }

  /** force an action (used on awakening) */
  start(kind: ActionKind, label: string, max: number, anim?: AnimState) {
    this.interrupt(this.act(kind, 'idle', label, max, { anim }));
  }

  /** for tests / inspector */
  failuresFor(key: string) {
    return this.failures.get(key)?.n ?? 0;
  }
}

export { objContext };
