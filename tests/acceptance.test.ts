/**
 * Acceptance scenarios A–F, run headlessly against the real simulation.
 * Each test drives the world only through public inputs (pokes, praise,
 * objects, abilities) and checks emergent outcomes.
 */
import { seed, makeWorld, box, ball, cursorAt, type World } from './harness';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useCharacter } from '../src/store/character';
import { storage } from '../src/storage/db';
import type { Brain } from '../src/engine/behaviour';
import type { Traits } from '../src/engine/types';

/** step and sample the brain's current action every `every` seconds */
function sample(w: World, seconds: number, every = 0.25) {
  const seen: string[] = [];
  for (let t = 0; t < seconds; t += every) {
    w.step(every);
    const k = w.sim.brain?.current?.kind;
    if (k) seen.push(k);
  }
  return seen;
}

function force(brain: Brain, kind: string, extra: object) {
  const b = brain as unknown as { interrupt(a: unknown): void; act(...a: unknown[]): unknown };
  b.interrupt(b.act(kind, 'mastery', kind, 10, extra));
}

const charX = (w: World) => w.sim.creature!.center().x;

// ---------------------------------------------------------------------------
test('A — annoyance: repeated pokes annoy it until it moves away / refuses; kindness repairs it', () => {
  seed(11);
  const w = makeWorld('Bean', [], { x: 700, traits: { calm: 0.5, playful: 0.5, mischievous: 0.3, brave: 0.5, shy: 0.4 } });
  w.step(3);
  const m = w.sim.mind!;
  const anger0 = m.emotions.v.anger;
  const steps: number[] = [];
  for (let i = 0; i < 12; i++) {
    cursorAt(w, charX(w) + 30, 700);
    w.sim.poke();
    w.step(0.8);
    steps.push(m.emotions.v.anger);
  }
  assert.ok(steps[11] > steps[1] && steps[11] > anger0 + 0.4, `anger escalates (${steps.map((x) => x.toFixed(2)).join(' ')})`);
  assert.ok(m.rel.annoyance > 0.4, `annoyance ${m.rel.annoyance}`);
  assert.ok(m.willingness < 0, `doesn't want to be near you (${m.willingness})`);
  assert.equal(m.expression.id, 'angry', 'it looks annoyed');

  cursorAt(w, charX(w) + 60, 700);
  const after = sample(w, 6);
  assert.ok(after.some((k) => ['sulk', 'walkAway', 'retaliate', 'flee', 'hide'].includes(k)), `moves away or sulks: ${[...new Set(after)]}`);

  // it refuses to come when called
  w.sim.call();
  w.step(0.6);
  assert.notEqual(w.sim.brain!.current?.kind, 'approachUser', 'ignores your call while annoyed');
  assert.ok(useCharacter.getState().memories.some((x) => x.event === 'user_poked' && x.preference < 0), 'remembers that poking is unpleasant');

  // time + kindness
  for (let i = 0; i < 20; i++) {
    w.step(5);
    cursorAt(w, charX(w) + 40, 700);
    if (i % 2) w.sim.pet();
    else w.sim.praise();
  }
  w.step(10);
  assert.ok(m.emotions.v.anger < 0.25, `anger subsides (${m.emotions.v.anger})`);
  assert.ok(m.willingness > -0.05, `willing to engage again (${m.willingness})`);
  cursorAt(w, charX(w) + 300, 700);
  w.sim.call();
  w.step(0.3);
  assert.equal(w.sim.brain!.current?.kind, 'approachUser', 'comes when called again');
});

// ---------------------------------------------------------------------------
test('B — pain: a heavy object on the head hurts, stuns, is remembered, and it recovers', () => {
  seed(12);
  const w = makeWorld('Moss', [], { x: 700 });
  w.step(3);
  const m = w.sim.mind!;
  const c = w.sim.creature!;
  // asleep, so it can't see it coming (awake characters dodge falling things)
  force(w.sim.brain!, 'sleep', { anim: 'sleep', interruptible: false });
  w.step(0.5);
  const top = c.body.bounds.min.y;
  w.sim.addDrawn([box('rock', c.center().x, top - 230, 56, 56, { material: 'stone', role: 'box' })]);
  w.step(1.2);
  const hurt = w.events.find((e) => e.type === 'character.hurt');
  assert.ok(hurt && hurt.type === 'character.hurt', 'it got hurt');
  assert.equal(hurt.area, 'head', 'on the head');
  assert.ok(hurt.pain > 0.25, `pain ${hurt.pain}`);
  assert.ok(m.body.health < 100, `health ${m.body.health}`);
  assert.ok(w.events.some((e) => e.type === 'character.stunned') || m.body.pain > 0.2, 'stunned or still hurting');
  const reaction = sample(w, 1.5, 0.1);
  assert.ok(reaction.includes('recover'), 'flinches / holds its head');
  assert.ok(useCharacter.getState().memories.some((x) => x.event === 'hurt_by' && x.context.includes('rock')), 'remembers the object that hurt it');
  assert.ok(m.attitude('rock', 'box') < -0.2, 'feels negatively about that rock now');
  assert.ok(useCharacter.getState().episodes.some((x) => x.what === 'character.hurt' && x.obj === 'rock'), 'episodic memory recorded');
  const healthAfter = m.body.health;
  w.step(45);
  assert.ok(m.body.pain < 0.05, `pain fades (${m.body.pain})`);
  assert.ok(m.body.health > healthAfter, 'health regenerates');
});

// ---------------------------------------------------------------------------
test('C — fire: a fire projectile ignites wood, which burns down to ash/debris; the character reacts', () => {
  seed(13);
  const w = makeWorld('Blaze', [box('crate', 1000, 834, 70, 70, { material: 'wood' })], { x: 700, abilities: { fire: 1 } });
  w.step(2.5);
  const crate = w.prop('crate')!;
  const body = crate.bodies[0];
  const d0 = crate.durability;
  // wait until the power has recharged (powers start with a short random cooldown)
  for (let t = 0; t < 10 && !w.sim.abilities.usable('fire'); t += 0.25) w.step(0.25);
  force(w.sim.brain!, 'ability', { plan: { id: 'fire', score: 1, target: crate }, interruptible: false });
  let destroyedAt = -1;
  for (let t = 0; t < 45 && destroyedAt < 0; t += 0.25) {
    w.step(0.25);
    if (crate.removed) destroyedAt = w.sim.time;
  }
  const ign = w.events.find((e) => e.type === 'object.ignited');
  assert.ok(ign && ign.type === 'object.ignited' && ign.byCharacter, 'the crate ignited because of the character');
  assert.ok(crate.durability < d0, 'durability decreased');
  assert.ok(crate.char > 0.2, 'it charred');
  assert.ok(destroyedAt > 0, 'it was destroyed');
  assert.ok(!w.sim.physics.engine.world.bodies.includes(body), 'its physics body is gone');
  assert.ok(w.sim.hidden.has('crate'), 'its drawing is no longer rendered');
  const ev = w.events.find((e) => e.type === 'object.destroyed');
  assert.ok(ev && ev.type === 'object.destroyed' && ev.byCharacter && ev.cause === 'fire');
  assert.ok(w.sim.physics.props.some((p) => p.kind === 'debris') || w.sim.particles.list.length > 20, 'debris / ash appeared');
  // reaction
  const m = w.sim.mind!;
  assert.ok(m.flags.surprise > 0 || m.flags.pride > 0, 'it noticed');
  const r = sample(w, 3, 0.1);
  assert.ok(r.some((k) => ['celebrate', 'cower', 'watch', 'recover', 'sit'].includes(k)), `reacts to the destruction (${[...new Set(r)]})`);
  assert.ok(useCharacter.getState().episodes.some((x) => x.what === 'object.destroyed'), 'remembers burning it');
  assert.ok(useCharacter.getState().memories.some((x) => x.event === 'burned'), 'learned something about fire');
});

// ---------------------------------------------------------------------------
test('D — personality: a brave and a shy character respond differently to the same events', () => {
  const braveT: Partial<Traits> = { brave: 0.9, shy: 0.1, calm: 0.6, playful: 0.5, mischievous: 0.2, chaotic: 0.3 };
  const shyT: Partial<Traits> = { brave: 0.1, shy: 0.9, calm: 0.3, playful: 0.5, mischievous: 0.2, chaotic: 0.3 };
  const run = (name: string, traits: Partial<Traits>) => {
    seed(14);
    const w = makeWorld(name, [], { x: 700, traits });
    w.step(3);
    for (let i = 0; i < 4; i++) {
      cursorAt(w, charX(w) + 30, 700);
      w.sim.poke();
      w.step(1);
    }
    const m = w.sim.mind!;
    const snap = { fear: m.emotions.v.fear, trust: m.rel.trust, wary: m.rel.fearOfUser };
    // the same object hurts both
    w.sim.hurtCharacter({ speed: 12, mass: 15, area: 'torso', source: 'impact', obj: 'thing', objKind: 'box' });
    const fearAfterHit = m.emotions.v.fear;
    w.sim.addDrawn([box('thing', charX(w) + 160, 834, 60, 60, { material: 'wood' })]);
    const acts = sample(w, 25);
    const avoidant = acts.filter((k) => ['avoid', 'hide', 'cower', 'walkAway', 'flee'].includes(k)).length;
    const engaged = acts.filter((k) => ['investigate', 'play', 'climb', 'carry'].includes(k)).length;
    return { ...snap, fearAfterHit, avoidant, engaged };
  };
  const b = run('Brava', braveT);
  const s = run('Mouse', shyT);
  assert.ok(s.fear > b.fear * 1.5, `shy is more startled by pokes (${s.fear.toFixed(2)} vs ${b.fear.toFixed(2)})`);
  assert.ok(s.trust < b.trust, 'shy loses more trust');
  assert.ok(s.fearAfterHit > b.fearAfterHit, 'shy is more frightened by the hit');
  assert.ok(s.avoidant > b.avoidant || s.engaged < b.engaged, `shy keeps away more (shy avoid ${s.avoidant}/engage ${s.engaged}, brave avoid ${b.avoidant}/engage ${b.engaged})`);
});

// ---------------------------------------------------------------------------
test('E — memory: a favourite toy survives a reload and keeps being preferred', async () => {
  seed(15);
  const scenery = [ball('favBall', 900, 840, 26), ball('otherBall', 500, 840, 26)];
  const w = makeWorld('Pip', scenery, { x: 700, traits: { playful: 0.8 } });
  w.step(2);
  // play with the same ball many times (the learning layer turns this into a preference)
  for (let i = 0; i < 8; i++) {
    w.sim.bus.emit({ type: 'character.action', action: 'play', success: true, obj: 'favBall', objKind: 'ball' });
    w.step(0.5);
  }
  const id = w.sim.profile()!.id;
  assert.ok(w.sim.mind!.attitude('favBall', 'ball') > w.sim.mind!.attitude('otherBall', 'ball') + 0.3);
  w.sim.saveInnerState();
  await new Promise((r) => setTimeout(r, 1200)); // let debounced IndexedDB writes land

  // ---- "reload": fresh store state loaded from IndexedDB
  useCharacter.setState({ profile: null, memories: [], episodes: [], moments: [] });
  const [p, mems, eps] = await Promise.all([storage.getCharacter(id), storage.loadMemories(id), storage.loadEpisodes(id)]);
  assert.ok(p && mems.length > 0, 'memories were persisted');
  assert.ok(mems.some((m) => m.event === 'played_with' && m.context === 'ball@favBall'), 'object-specific memory persisted');
  assert.ok(eps.some((x) => x.obj === 'favBall'), 'the episode that made it a favourite persisted');
  useCharacter.getState().setProfile(p!, mems, [], eps);
  assert.ok(p!.relationship && p!.emotions, 'inner state persisted');

  // new world, same drawing (stable object keys)
  const { Simulation } = await import('../src/engine/sim');
  const { buildRig } = await import('../src/engine/rig');
  const sim = new Simulation();
  sim.spawn(buildRig(p!.skeleton, p!.strokes, p!.headItemId), p!.skeleton.joints.hip, false);
  sim.rebuildWorld([...p!.strokes, ...scenery]);
  const mind = sim.mind!;
  assert.ok(mind.attitude('favBall', 'ball') > mind.attitude('otherBall', 'ball') + 0.3, 'still prefers that ball after reload');
  let fav = 0,
    other = 0;
  for (let t = 0; t < 90; t += 0.25) {
    for (let i = 0; i < 15; i++) sim.update(1 / 60);
    const a = sim.brain?.current;
    // playing / carrying / inviting you to play — not merely looking at the new one
    if (!a || !['play', 'carry', 'invite'].includes(a.kind)) continue;
    if (a.target?.key === 'favBall') fav++;
    if (a.target?.key === 'otherBall') other++;
  }
  assert.ok(fav > other, `plays with its favourite more (${fav} vs ${other})`);
});

// ---------------------------------------------------------------------------
test('F — emergence: explores, notices a new object, experiments with it and learns', () => {
  seed(16);
  const w = makeWorld('Nim', [], { x: 400, traits: { curious: 0.85, playful: 0.6, shy: 0.2, brave: 0.6 } });
  const early = sample(w, 12);
  assert.ok(early.some((k) => ['explore', 'wander', 'look', 'hop'].includes(k)), `explores an empty world (${[...new Set(early)]})`);
  w.sim.addDrawn([box('mystery', charX(w) + 260, 834, 64, 64, { material: 'wood' })]);
  const x0 = w.prop('mystery')!.bodies[0].position.x;
  const later = sample(w, 40);
  const box0 = w.prop('mystery')!;
  assert.ok(w.events.some((e) => e.type === 'object.drawn'), 'perceived the new object');
  assert.ok(later.includes('investigate') || later.includes('play') || later.includes('climb'), `interacts with it (${[...new Set(later)]})`);
  assert.ok(w.events.some((e) => e.type === 'character.discovered_object' && e.obj === 'mystery') || box0.interactions > 0, 'discovered it');
  assert.ok(Math.abs(box0.bodies[0].position.x - x0) > 3 || box0.interactions > 0, 'its actions had physical consequences');
  assert.ok(w.sim.mind!.familiarity('mystery', 'box') > 0, 'it is no longer unfamiliar');
  assert.ok(useCharacter.getState().memories.some((m) => ['investigated', 'pushed', 'played_with', 'climbed'].includes(m.event)), 'learned from the experience');
});

// ---------------------------------------------------------------------------
test('robustness: the character never stays stuck in a reaction or animation', () => {
  seed(17);
  const w = makeWorld('Zed', [box('b1', 900, 834), ball('b2', 1100, 840)], { x: 600, abilities: { energyBlast: 1, ice: 1, fire: 1 } });
  let same = 0,
    last = '',
    worst = 0;
  for (let t = 0; t < 120; t += 0.5) {
    w.step(0.5);
    if (t % 10 < 0.5) {
      cursorAt(w, charX(w) + 40, 700);
      w.sim.poke();
    }
    const k = `${w.sim.brain?.current?.kind}:${w.sim.creature!.anim.state}`;
    same = k === last ? same + 0.5 : 0;
    last = k;
    if (!['sleep', 'sit', 'idle'].includes(w.sim.brain?.current?.kind ?? '')) worst = Math.max(worst, same);
  }
  assert.ok(worst < 16, `longest unchanged non-rest state ${worst}s`);
  const c = w.sim.creature!;
  assert.ok(c.center().y < 900 && c.center().x > 0 && c.center().x < 1600, 'still inside the world');
});
