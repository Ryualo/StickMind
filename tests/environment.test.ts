/** Materials, fire, ice and destruction — through the real physics world. */
import { seed, makeWorld, box, ball } from './harness';
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('wood ignites, burns, chars, loses durability and is destroyed (body removed, debris spawned)', () => {
  seed(2);
  const w = makeWorld('Quill', [box('crate', 1200, 834, 70, 70, { material: 'wood' })], { x: 200 });
  const crate = w.prop('crate')!;
  assert.equal(crate.material, 'wood');
  const body = crate.bodies[0];
  w.sim.env.heat(crate, 1, 'character');
  assert.ok(crate.burning > 0, 'wood catches fire');
  assert.equal(w.count('object.ignited'), 1);
  const d0 = crate.durability;
  w.step(2);
  assert.ok(crate.durability < d0 && crate.char > 0, 'burning wood loses durability and chars');
  w.step(20);
  assert.ok(crate.removed, 'eventually destroyed');
  assert.ok(!w.sim.physics.engine.world.bodies.includes(body), 'physics body removed from the world');
  assert.ok(w.sim.hidden.has('crate'), 'original drawing no longer rendered from the document');
  const destroyed = w.events.find((e) => e.type === 'object.destroyed');
  assert.ok(destroyed && destroyed.type === 'object.destroyed' && destroyed.cause === 'fire' && destroyed.byCharacter);
});

test('paper burns much faster than wood', () => {
  seed(3);
  const w = makeWorld('Quill', [box('paper', 1100, 834, 70, 70, { material: 'paper' }), box('wood', 1300, 834, 70, 70, { material: 'wood' })], { x: 200 });
  w.sim.env.ignite(w.prop('paper')!, 'world');
  w.sim.env.ignite(w.prop('wood')!, 'world');
  w.step(5);
  assert.ok(w.prop('paper') === undefined, 'paper is gone');
  assert.ok(w.prop('wood') !== undefined, 'wood is still burning');
});

test('metal heats up but does not burn or break; stone ignores fire', () => {
  seed(4);
  const w = makeWorld('Quill', [box('anvil', 1100, 834, 70, 70, { material: 'metal' }), box('rock', 1300, 834, 70, 70, { material: 'stone' })], { x: 200 });
  const anvil = w.prop('anvil')!,
    rock = w.prop('rock')!;
  for (let i = 0; i < 5; i++) w.sim.env.heat(anvil, 1, 'character');
  for (let i = 0; i < 5; i++) w.sim.env.heat(rock, 1, 'character');
  assert.equal(anvil.burning, 0);
  assert.ok(anvil.temperature > 0.3, 'metal gets hot');
  assert.ok(rock.temperature < 0.3 && rock.burning === 0 && rock.durability === rock.maxDurability, 'stone shrugs off heat');
  w.sim.env.damage(anvil, 10_000, 'impact', 'user');
  assert.ok(!anvil.removed, 'metal dents but survives');
  w.step(30);
  assert.ok(anvil.temperature < 0.3, 'metal cools down');
});

test('glass shatters from a hard impact; rubber shrugs it off', () => {
  seed(5);
  const w = makeWorld('Quill', [box('pane', 1100, 834, 60, 60, { material: 'glass' }), ball('bouncy', 1300, 840, 26, { material: 'rubber' })], { x: 200 });
  const pane = w.prop('pane')!,
    bouncy = w.prop('bouncy')!;
  w.sim.env.impact(pane, 14, 20, 'user');
  w.sim.env.impact(bouncy, 14, 20, 'user');
  assert.ok(pane.removed, 'glass broke');
  assert.ok(!bouncy.removed, 'rubber is fine');
  const debris = w.sim.physics.props.filter((p) => p.kind === 'debris');
  assert.ok(debris.length >= 2, `glass fragments were spawned (${debris.length})`);
  assert.ok(debris.every((d) => d.items.length > 0 && d.items[0].kind === 'stroke'), 'fragments keep pieces of the original drawing');
  w.step(12);
  assert.equal(w.sim.physics.props.filter((p) => p.kind === 'debris').length, 0, 'debris fades away and is removed');
});

test('falling objects crash into each other (chain reactions through the collision pipeline)', () => {
  seed(6);
  const w = makeWorld('Quill', [box('glassTop', 1200, 200, 60, 60, { material: 'glass' })], { x: 200 });
  w.step(3);
  assert.ok(w.prop('glassTop') === undefined, 'a glass box dropped from height shatters on landing');
  assert.ok(w.events.some((e) => e.type === 'object.destroyed' && e.cause === 'impact'));
});

test('ice: freezing makes an object static and slippery, fire thaws it, ice puts fire out, frozen objects shatter', () => {
  seed(7);
  const w = makeWorld('Quill', [box('a', 1000, 834, 70, 70, { material: 'wood' }), box('b', 1250, 834, 70, 70, { material: 'wood' })], { x: 200 });
  const a = w.prop('a')!,
    b = w.prop('b')!;
  w.sim.env.freeze(a, 6, 'character');
  assert.ok(a.bodies[0].isStatic && a.bodies[0].friction < 0.05, 'frozen: static and slippery');
  w.sim.env.heat(a, 1, 'character');
  assert.ok(a.frozen <= 0 && !a.bodies[0].isStatic, 'fire thaws it');
  assert.ok(a.burning === 0, 'thawing used the heat — it did not ignite');
  w.sim.env.ignite(b, 'world');
  w.sim.env.freeze(b, 6, 'character');
  assert.equal(b.burning, 0, 'ice extinguishes fire');
  w.sim.env.freeze(a, 6, 'character');
  w.sim.env.damage(a, a.maxDurability * 0.5, 'energy', 'character');
  assert.ok(a.removed, 'a frozen object shatters under a blast that would only crack it otherwise');
  assert.ok(w.events.some((e) => e.type === 'object.destroyed' && e.cause === 'shatter'));
});

test('fire spreads only to flammable neighbours', () => {
  seed(8);
  const w = makeWorld('Quill', [box('w1', 1000, 834, 70, 70, { material: 'wood' }), box('w2', 1075, 834, 70, 70, { material: 'wood' }), box('s1', 1250, 834, 70, 70, { material: 'stone' }), box('far', 1500, 834, 70, 70, { material: 'wood' })], { x: 200 });
  w.sim.env.ignite(w.prop('w1')!, 'character');
  w.step(4);
  assert.ok((w.prop('w2')?.burning ?? 1) > 0 || w.prop('w2') === undefined, 'adjacent wood caught fire');
  assert.equal(w.prop('far')!.burning, 0, 'distant wood is safe');
  assert.equal(w.prop('s1')!.burning, 0, 'stone never burns');
});

test('ice platform is a real, temporary, slippery surface', () => {
  seed(9);
  const w = makeWorld('Quill', [], { x: 200 });
  const plat = w.sim.env.icePlatform(700, 600, 120);
  assert.ok(plat.bodies[0].isStatic && plat.material === 'ice');
  assert.ok(w.sim.physics.solidAt({ x: 700, y: 600 }));
  w.step(25);
  assert.ok(plat.removed, 'it melts away');
});
