/** A StickMind 1.0 database must upgrade to the 2.0 schema without losing data. */
import './harness';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDB } from 'idb';
import { storage, buildBackup, restoreBackup } from '../src/storage/db';
import { normalizeProfile, useCharacter } from '../src/store/character';
import type { CharacterProfile } from '../src/engine/types';

test('v1 database upgrades to v2 and v1 profiles are normalised', async () => {
  // a database exactly as StickMind 1.0 created it
  const v1 = await openDB('stickmind', 1, {
    upgrade(d) {
      d.createObjectStore('docs');
      d.createObjectStore('characters', { keyPath: 'id' });
      d.createObjectStore('memories', { keyPath: 'id' }).createIndex('byCharacter', 'characterId');
      d.createObjectStore('moments', { keyPath: 'id' }).createIndex('byCharacter', 'characterId');
      d.createObjectStore('meta');
    },
  });
  const oldProfile = {
    id: 'old1',
    name: 'Oldie',
    createdAt: 1,
    lastSeen: 2,
    traits: { curious: 0.5, playful: 0.5, chaotic: 0.5, calm: 0.5, brave: 0.5, shy: 0.5, energetic: 0.5, mischievous: 0.5 },
    abilities: [{ id: 'fire', affinity: 0.8, discovered: true, uses: 10 }],
    strokes: [],
    sourceItemIds: [],
    skeleton: { joints: {}, headRadius: 10, has: { armL: true, armR: true, legL: true, legR: true }, confidence: 1 },
    stats: { awakenings: 3, distance: 0, jumps: 0, praise: 4 },
  };
  await v1.put('characters', oldProfile);
  await v1.put('memories', { id: 'old1:pushed:box', characterId: 'old1', event: 'pushed', context: 'box', timestamp: 1, firstSeen: 1, learnedBehaviour: 'interact:box', preference: 0.5, confidence: 0.6, count: 4 });
  v1.close();

  // the app opens it at v2
  const p = await storage.getCharacter('old1');
  assert.ok(p, 'old character still there');
  const mems = await storage.loadMemories('old1');
  assert.equal(mems.length, 1, 'old memories still there');
  assert.deepEqual(await storage.loadEpisodes('old1'), [], 'new episodes store exists');

  const n = normalizeProfile(p as CharacterProfile);
  assert.equal(n.schemaVersion, 2);
  assert.ok(n.relationship && n.needs && n.body, 'inner state filled with defaults');
  assert.equal(n.stats.praise, 4, 'existing stats kept');
  assert.ok((n.abilities[0].proficiency ?? 0) > 0, 'proficiency estimated from past use');
  useCharacter.getState().setProfile(p as CharacterProfile, mems);
  assert.equal(useCharacter.getState().profile?.schemaVersion, 2);
});

test('backups round-trip (and 1.0 backups without episodes still import)', async () => {
  const b = await buildBackup({ layers: [], activeLayerId: 'x' }, 'old1');
  assert.equal(b.version, 2);
  const v1style = { ...b, version: 1 as const, characters: b.characters.map((c) => ({ profile: c.profile, memories: c.memories, moments: c.moments })) };
  await restoreBackup(v1style);
  assert.ok(await storage.getCharacter('old1'));
});
