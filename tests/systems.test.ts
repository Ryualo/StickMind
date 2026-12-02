/** Unit tests for the independent inner-state systems. */
import './harness';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EmotionSystem } from '../src/engine/mind/emotion';
import { PhysicalCondition } from '../src/engine/mind/condition';
import { RelationshipModel } from '../src/engine/mind/relationship';
import { evaluateExpression } from '../src/engine/mind/expression';
import type { Traits } from '../src/engine/types';

const base: Traits = { curious: 0.5, playful: 0.5, chaotic: 0.4, calm: 0.5, brave: 0.5, shy: 0.4, energetic: 0.5, mischievous: 0.4 };
const shy: Traits = { ...base, shy: 0.9, brave: 0.1 };
const brave: Traits = { ...base, shy: 0.1, brave: 0.9 };

test('emotions recover toward baseline over time', () => {
  const e = new EmotionSystem(base);
  e.feel('anger', 0.8);
  const peak = e.v.anger;
  assert.ok(peak > 0.4);
  for (let i = 0; i < 60 * 60; i++) e.update(1 / 60, 0.2, 0);
  assert.ok(e.v.anger < peak * 0.5, `anger should fade (was ${peak}, now ${e.v.anger})`);
});

test('sadness only grows when there is a cause', () => {
  const calm = new EmotionSystem(base);
  for (let i = 0; i < 600; i++) calm.update(1, 0.2, 0); // ten quiet minutes, company needs met
  assert.ok(calm.v.sadness < 0.05, `no cause → no sadness (${calm.v.sadness})`);
  const hurt = new EmotionSystem(base);
  for (let i = 0; i < 6; i++) hurt.hurtful(0.5);
  for (let i = 0; i < 60; i++) hurt.update(1, 0.2, 0.3);
  assert.ok(hurt.v.sadness > 0.15, `repeated negative experiences → sadness (${hurt.v.sadness})`);
  const lonely = new EmotionSystem(base);
  for (let i = 0; i < 120; i++) lonely.update(1, 1, 0);
  assert.ok(lonely.v.sadness > 0.15, `isolation → sadness (${lonely.v.sadness})`);
});

test('personality changes emotional sensitivity', () => {
  const a = new EmotionSystem(shy);
  const b = new EmotionSystem(brave);
  a.feel('fear', 0.3);
  b.feel('fear', 0.3);
  assert.ok(a.v.fear > b.v.fear * 1.8, `shy (${a.v.fear}) should scare more than brave (${b.v.fear})`);
});

test('emotion threshold crossings are reported once with hysteresis', () => {
  const e = new EmotionSystem(base);
  const crossings: string[] = [];
  e.onCross = (id, up) => crossings.push(`${id}:${up}`);
  e.feel('anger', 1);
  e.feel('anger', 1);
  assert.deepEqual(crossings, ['anger:true']);
  for (let i = 0; i < 200; i++) e.update(1, 0.2, 0);
  assert.ok(crossings.includes('anger:false'));
});

test('emotions can coexist and the evaluator keeps secondary feelings', () => {
  const e = new EmotionSystem(base);
  e.feel('excitement', 0.9);
  e.feel('fear', 0.6);
  const x = evaluateExpression({ e: e.v, pain: 0, stamina: 1, fatigue: 0, stunned: false, sleeping: false, wariness: 0, mischief: 0, flags: { surprise: 0, pride: 0, laugh: 0 } });
  const all = [x.id, ...x.secondary.map((s) => s.id)];
  assert.ok(all.includes('excited') && all.includes('frightened'), `expected excited + frightened, got ${all}`);
});

test('impacts: small bumps are ignored, heavy head hits hurt and stun', () => {
  const b = new PhysicalCondition(base);
  assert.equal(b.impact({ speed: 2, mass: 2, area: 'torso' }).pain, 0);
  const r = b.impact({ speed: 14, mass: 20, area: 'head' });
  assert.ok(r.pain > 0.4, `pain ${r.pain}`);
  assert.ok(r.damage > 5, `damage ${r.damage}`);
  assert.ok(r.stun > 0, 'head hit stuns');
  assert.ok(b.health < 100);
});

test('repeated hits hurt more (sensitisation) and pain fades while health regenerates', () => {
  const b = new PhysicalCondition(base);
  const first = b.impact({ speed: 8, mass: 5, area: 'torso' }).pain;
  b.impact({ speed: 8, mass: 5, area: 'torso' });
  const third = b.impact({ speed: 8, mass: 5, area: 'torso' }).pain;
  assert.ok(third > first, `third hit (${third}) should hurt more than the first (${first})`);
  const h0 = b.health;
  for (let i = 0; i < 60 * 40; i++) b.update(1 / 60, 0.2);
  assert.ok(b.pain < 0.05, `pain fades (${b.pain})`);
  assert.ok(b.health >= h0, 'health regenerates');
});

test('falls: short drops are safe, big drops hurt the legs', () => {
  const b = new PhysicalCondition(base);
  assert.equal(b.fall(10).pain, 0);
  const r = b.fall(22);
  assert.ok(r.pain > 0.3 && r.damage > 0);
  assert.equal(b.painArea, 'legs');
  assert.ok(b.mobility < 1, 'leg pain slows it down');
});

test('relationships grow slowly and are damaged faster than they are built', () => {
  const r = new RelationshipModel(base);
  const t0 = r.trust;
  r.positive(1);
  assert.ok(r.trust - t0 < 0.02, 'one interaction barely moves trust');
  for (let i = 0; i < 60; i++) r.positive(1);
  assert.ok(r.trust > t0 + 0.15 && r.affection > 0.4, `many good interactions build trust (${r.trust}) and affection (${r.affection})`);
  const before = r.trust;
  for (let i = 0; i < 8; i++) r.negative(1);
  assert.ok(before - r.trust > 0.15, 'a few bad ones damage it noticeably');
  assert.ok(r.annoyance > 0.4);
});
