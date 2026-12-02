/**
 * Headless test harness: runs the real simulation (Matter physics, mind,
 * brain, environment) in Node with a seeded RNG so runs are deterministic.
 */
import 'fake-indexeddb/auto';

// ---- minimal browser shims -------------------------------------------------
const g = globalThis as unknown as Record<string, unknown>;
if (!g.window) g.window = globalThis;
if (!g.localStorage) {
  const mem = new Map<string, string>();
  g.localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
}
if (!g.document) g.document = { createElement: () => ({ getContext: () => null }), hidden: false };
if (!g.navigator) g.navigator = {};

/** Deterministic Math.random (mulberry32). */
export function seed(n: number) {
  let s = (n + Number(process.env.SEED_OFFSET ?? 0) * 7919) >>> 0;
  Math.random = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
seed(1);

import type { CharacterProfile, Item, ShapeItem, StrokeItem, Traits } from '../src/engine/types';
import { recognize } from '../src/engine/recognition';
import { buildRig } from '../src/engine/rig';
import { interpretName } from '../src/engine/personality';
import { Simulation } from '../src/engine/sim';
import { useCharacter } from '../src/store/character';
import type { SimEvent } from '../src/engine/events';
import type { Prop } from '../src/engine/physics';

export function stroke(id: string, pts: [number, number][]): StrokeItem {
  const out: { x: number; y: number; p: number }[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i],
      [bx, by] = pts[i + 1];
    const n = Math.max(2, Math.ceil(Math.hypot(bx - ax, by - ay) / 3));
    for (let k = 0; k < n; k++) out.push({ x: ax + ((bx - ax) * k) / n, y: ay + ((by - ay) * k) / n, p: 0.5 });
  }
  out.push({ x: pts[pts.length - 1][0], y: pts[pts.length - 1][1], p: 0.5 });
  return { id, kind: 'stroke', tool: 'brush', color: '#15131c', size: 5, opacity: 1, points: out };
}

export function circle(id: string, cx: number, cy: number, r: number) {
  const p: [number, number][] = [];
  for (let i = 0; i <= 40; i++) p.push([cx + Math.cos((i / 40) * Math.PI * 2 - 1.2) * r, cy + Math.sin((i / 40) * Math.PI * 2 - 1.2) * r]);
  return stroke(id, p);
}

/** a stickman standing on the floor at x */
export function stickman(x: number, prefix = 's'): Item[] {
  return [
    circle(`${prefix}head`, x, 650, 26),
    stroke(`${prefix}torso`, [
      [x, 677],
      [x, 760],
    ]),
    stroke(`${prefix}arms`, [
      [x - 45, 720],
      [x, 700],
      [x + 45, 720],
    ]),
    stroke(`${prefix}legs`, [
      [x - 35, 868],
      [x, 760],
      [x + 35, 868],
    ]),
  ];
}

export function box(id: string, x: number, y: number, w = 70, h = 70, extra: Partial<ShapeItem> = {}): ShapeItem {
  return { id, kind: 'shape', shape: 'rect', x1: x - w / 2, y1: y - h / 2, x2: x + w / 2, y2: y + h / 2, size: 4, fill: false, color: '#15131c', opacity: 1, role: 'box', ...extra };
}

export function ball(id: string, x: number, y: number, r = 26, extra: Partial<ShapeItem> = {}): ShapeItem {
  return { id, kind: 'shape', shape: 'ellipse', x1: x - r, y1: y - r, x2: x + r, y2: y + r, size: 4, fill: false, color: '#15131c', opacity: 1, role: 'ball', ...extra };
}

export interface World {
  sim: Simulation;
  events: SimEvent[];
  step(seconds: number, dt?: number): void;
  prop(key: string): Prop | undefined;
  count(type: SimEvent['type']): number;
}

/** Create a world with a living character named `name` and some scenery. */
export function makeWorld(name: string, scenery: Item[] = [], opts: { x?: number; traits?: Partial<Traits>; abilities?: Partial<Record<string, number>> } = {}): World {
  const x = opts.x ?? 400;
  const body = stickman(x, `${name}-`);
  const rec = recognize(body)!;
  const np = interpretName(name);
  const traits = { ...np.traits, ...(opts.traits ?? {}) };
  const profile: CharacterProfile = {
    id: `c-${name}`,
    name,
    createdAt: Date.now(),
    lastSeen: Date.now(),
    traits,
    abilities: np.abilities.map((a) => (opts.abilities && a.id in opts.abilities ? { ...a, affinity: opts.abilities[a.id]!, discovered: true } : { ...a, affinity: Math.min(a.affinity, 0.45) })),
    strokes: body,
    sourceItemIds: body.map((i) => i.id),
    skeleton: rec.skeleton,
    headItemId: rec.headPolyId,
    stats: { awakenings: 1, distance: 0, jumps: 0, praise: 0 },
  };
  useCharacter.getState().setProfile(profile, [], [], []);
  const sim = new Simulation();
  const rig = buildRig(rec.skeleton, body, rec.headPolyId);
  sim.spawn(rig, rec.skeleton.joints.hip, false);
  sim.rebuildWorld([...body, ...scenery]);
  const events: SimEvent[] = [];
  sim.bus.on('*', (e) => events.push(e));
  return {
    sim,
    events,
    step(seconds, dt = 1 / 60) {
      const n = Math.round(seconds / dt);
      for (let i = 0; i < n; i++) sim.update(dt);
    },
    prop: (key) => sim.physics.props.find((p) => p.key === key),
    count: (type) => events.filter((e) => e.type === type).length,
  };
}

/** keep the user's cursor "present" near a point so the character can see it */
export function cursorAt(w: World, x: number, y: number) {
  w.sim.setCursor({ x, y }, w.sim.time);
}
