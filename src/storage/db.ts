import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { CharacterProfile, DocState, Experience, Memory, Moment } from '../engine/types';

interface StickMindDB extends DBSchema {
  docs: { key: string; value: DocState & { savedAt: number } };
  characters: { key: string; value: CharacterProfile };
  memories: { key: string; value: Memory; indexes: { byCharacter: string } };
  moments: { key: string; value: Moment; indexes: { byCharacter: string } };
  episodes: { key: string; value: Experience; indexes: { byCharacter: string } };
  meta: { key: string; value: unknown };
}

let dbp: Promise<IDBPDatabase<StickMindDB>> | null = null;

function db() {
  if (!dbp) {
    dbp = openDB<StickMindDB>('stickmind', 2, {
      // Migrations are additive and keyed by the version the user is coming from.
      upgrade(d, oldVersion) {
        if (oldVersion < 1) {
          d.createObjectStore('docs');
          d.createObjectStore('characters', { keyPath: 'id' });
          d.createObjectStore('memories', { keyPath: 'id' }).createIndex('byCharacter', 'characterId');
          d.createObjectStore('moments', { keyPath: 'id' }).createIndex('byCharacter', 'characterId');
          d.createObjectStore('meta');
        }
        if (oldVersion < 2) {
          // StickMind 2.0: structured episodic memories. Profiles gain optional
          // inner-state fields; they are filled in lazily by normalizeProfile().
          d.createObjectStore('episodes', { keyPath: 'id' }).createIndex('byCharacter', 'characterId');
        }
      },
    });
  }
  return dbp;
}

export async function requestPersistence() {
  try {
    if (navigator.storage?.persist) await navigator.storage.persist();
  } catch {
    /* best effort */
  }
}

export const storage = {
  async loadDoc(): Promise<DocState | null> {
    return (await (await db()).get('docs', 'main')) ?? null;
  },
  async saveDoc(doc: DocState) {
    await (await db()).put('docs', { layers: doc.layers, activeLayerId: doc.activeLayerId, savedAt: Date.now() }, 'main');
  },
  async getMeta<T>(key: string): Promise<T | undefined> {
    return (await (await db()).get('meta', key)) as T | undefined;
  },
  async setMeta(key: string, value: unknown) {
    await (await db()).put('meta', value, key);
  },
  async listCharacters(): Promise<CharacterProfile[]> {
    return (await db()).getAll('characters');
  },
  async getCharacter(id: string) {
    return (await db()).get('characters', id);
  },
  async saveCharacter(c: CharacterProfile) {
    await (await db()).put('characters', c);
  },
  async deleteCharacter(id: string) {
    const d = await db();
    const tx = d.transaction(['characters', 'memories', 'moments', 'episodes'], 'readwrite');
    await tx.objectStore('characters').delete(id);
    for (const store of ['memories', 'moments', 'episodes'] as const) {
      const idx = tx.objectStore(store).index('byCharacter');
      for (const key of await idx.getAllKeys(id)) await tx.objectStore(store).delete(key);
    }
    await tx.done;
  },
  async loadMemories(characterId: string): Promise<Memory[]> {
    return (await db()).getAllFromIndex('memories', 'byCharacter', characterId);
  },
  async saveMemories(mems: Memory[]) {
    const d = await db();
    const tx = d.transaction('memories', 'readwrite');
    for (const m of mems) await tx.store.put(m);
    await tx.done;
  },
  async deleteMemories(ids: string[]) {
    const d = await db();
    const tx = d.transaction('memories', 'readwrite');
    for (const id of ids) await tx.store.delete(id);
    await tx.done;
  },
  async loadEpisodes(characterId: string): Promise<Experience[]> {
    return (await db()).getAllFromIndex('episodes', 'byCharacter', characterId);
  },
  async saveEpisodes(list: Experience[]) {
    const d = await db();
    const tx = d.transaction('episodes', 'readwrite');
    for (const x of list) await tx.store.put(x);
    await tx.done;
  },
  async deleteEpisodes(ids: string[]) {
    const d = await db();
    const tx = d.transaction('episodes', 'readwrite');
    for (const id of ids) await tx.store.delete(id);
    await tx.done;
  },
  async loadMoments(characterId: string): Promise<Moment[]> {
    return (await db()).getAllFromIndex('moments', 'byCharacter', characterId);
  },
  async saveMoment(m: Moment) {
    await (await db()).put('moments', m);
  },
  async deleteMoments(ids: string[]) {
    const d = await db();
    const tx = d.transaction('moments', 'readwrite');
    for (const id of ids) await tx.store.delete(id);
    await tx.done;
  },
};

// ---------- Export / import ----------
export interface BackupFile {
  app: 'stickmind';
  version: 1 | 2;
  exportedAt: number;
  doc: DocState | null;
  characters: { profile: CharacterProfile; memories: Memory[]; moments: Moment[]; episodes?: Experience[] }[];
  currentCharacterId: string | null;
}

export async function buildBackup(doc: DocState, currentId: string | null): Promise<BackupFile> {
  const chars = await storage.listCharacters();
  const characters = [];
  for (const profile of chars) {
    characters.push({ profile, memories: await storage.loadMemories(profile.id), moments: await storage.loadMoments(profile.id), episodes: await storage.loadEpisodes(profile.id) });
  }
  return { app: 'stickmind', version: 2, exportedAt: Date.now(), doc, characters, currentCharacterId: currentId };
}

export async function restoreBackup(b: BackupFile) {
  if (b?.app !== 'stickmind' || !Array.isArray(b.characters)) throw new Error('Not a StickMind backup file');
  if (b.doc) await storage.saveDoc(b.doc);
  for (const c of b.characters) {
    if (!c.profile?.id) continue;
    await storage.saveCharacter(c.profile);
    await storage.saveMemories(c.memories || []);
    for (const m of c.moments || []) await storage.saveMoment(m);
    if (c.episodes?.length) await storage.saveEpisodes(c.episodes); // v1 backups simply have none
  }
  await storage.setMeta('currentCharacterId', b.currentCharacterId);
}
