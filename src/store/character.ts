import { create } from 'zustand';
import type { AbilityId, CharacterProfile, Emotions, Experience, Memory, Moment, Needs, Relationship } from '../engine/types';
import { buildPreferenceIndex, decay, evolveTraits, memoryKey, pruneEpisodes, reinforce, type MemoryInput } from '../engine/memory';
import { storage } from '../storage/db';
import { uid } from '../engine/geom';
import { defaultRelationship } from '../engine/mind/relationship';
import { defaultNeeds } from '../engine/mind/needs';

const MAX_MOMENTS = 40;
export const PROFILE_SCHEMA = 2;

/** Bring profiles saved by older versions up to the current schema (non-destructive). */
export function normalizeProfile(p: CharacterProfile): CharacterProfile {
  return {
    ...p,
    schemaVersion: PROFILE_SCHEMA,
    abilities: p.abilities.map((a) => ({ ...a, proficiency: a.proficiency ?? Math.min(0.6, a.uses * 0.03) })),
    relationship: p.relationship ?? defaultRelationship(),
    needs: p.needs ?? defaultNeeds(),
    body: p.body ?? { health: 100, fatigue: 0 },
    stats: Object.assign({ awakenings: 0, distance: 0, jumps: 0, praise: 0 }, p.stats),
  };
}

export interface LiveStatus {
  activity: string;
  mood: string; // expression label
  moodId: string;
  energy: number;
  health: number;
  pain: number;
  stamina: number;
  emotions?: Emotions;
  relationship?: Relationship;
  needs?: Needs;
  goal?: string;
  attention?: string;
  cooldowns?: Partial<Record<AbilityId, number>>;
}

interface CharStore {
  profile: CharacterProfile | null;
  memories: Memory[];
  moments: Moment[];
  episodes: Experience[];
  prefIndex: Map<string, number>;
  status: LiveStatus;
  alive: boolean;
  roster: { id: string; name: string; lastSeen: number }[];
  setProfile: (p: CharacterProfile | null, mems?: Memory[], moments?: Moment[], episodes?: Experience[]) => void;
  patchProfile: (fn: (p: CharacterProfile) => CharacterProfile) => void;
  remember: (input: MemoryInput) => Memory | null;
  addEpisode: (x: Omit<Experience, 'id' | 'characterId' | 't'>) => Experience | null;
  annotateLastEpisode: (followUp: string) => void;
  addMoment: (text: string, icon?: string) => void;
  setStatus: (s: Partial<LiveStatus>) => void;
  setAlive: (a: boolean) => void;
  discoverAbility: (id: AbilityId) => void;
  refreshRoster: () => Promise<void>;
}

let profileTimer: ReturnType<typeof setTimeout> | undefined;
const dirtyMems = new Map<string, Memory>();
const dirtyEps = new Map<string, Experience>();
let memTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleProfileSave() {
  clearTimeout(profileTimer);
  profileTimer = setTimeout(() => {
    const p = useCharacter.getState().profile;
    if (p) storage.saveCharacter(p).catch(console.error);
  }, 800);
}

function scheduleMemorySave() {
  clearTimeout(memTimer);
  memTimer = setTimeout(() => {
    const list = [...dirtyMems.values()];
    dirtyMems.clear();
    if (list.length) storage.saveMemories(list).catch(console.error);
    const eps = [...dirtyEps.values()];
    dirtyEps.clear();
    if (eps.length) storage.saveEpisodes(eps).catch(console.error);
  }, 700);
}

export const useCharacter = create<CharStore>((set, get) => ({
  profile: null,
  memories: [],
  moments: [],
  episodes: [],
  prefIndex: new Map(),
  status: { activity: 'asleep in the sketch', mood: 'Calm', moodId: 'neutral', energy: 1, health: 100, pain: 0, stamina: 1 },
  alive: false,
  roster: [],

  setProfile: (p, mems = [], moments = [], episodes = []) => {
    const now = Date.now();
    const decayed = mems.map((m) => decay(m, now));
    const np = p ? normalizeProfile(p) : null;
    set({
      profile: np,
      memories: decayed,
      moments: moments.sort((a, b) => b.timestamp - a.timestamp),
      episodes: episodes.sort((a, b) => a.t - b.t),
      prefIndex: buildPreferenceIndex(decayed),
    });
    if (np) {
      storage.saveCharacter(np).catch(console.error);
      storage.setMeta('currentCharacterId', np.id).catch(console.error);
    }
  },

  patchProfile: (fn) => {
    const p = get().profile;
    if (!p) return;
    set({ profile: fn(p) });
    scheduleProfileSave();
  },

  remember: (input) => {
    const p = get().profile;
    if (!p) return null;
    const now = Date.now();
    const mems = get().memories;
    const id = `${p.id}:${memoryKey(input.event, input.context)}`;
    const i = mems.findIndex((m) => m.id === id);
    const m = reinforce(i >= 0 ? mems[i] : undefined, input, p.id, now);
    const next = i >= 0 ? mems.map((x, j) => (j === i ? m : x)) : [...mems, m];
    set({ memories: next, prefIndex: buildPreferenceIndex(next) });
    dirtyMems.set(m.id, m);
    scheduleMemorySave();
    const t = evolveTraits(p.traits, input.event);
    if (t) get().patchProfile((pp) => ({ ...pp, traits: t }));
    return m;
  },

  addEpisode: (x) => {
    const p = get().profile;
    if (!p) return null;
    const ep: Experience = { ...x, id: uid('e'), characterId: p.id, t: Date.now() };
    const all = [...get().episodes, ep];
    const kept = pruneEpisodes(all, ep.t);
    if (kept.length < all.length) {
      const keep = new Set(kept.map((k) => k.id));
      storage.deleteEpisodes(all.filter((a) => !keep.has(a.id)).map((a) => a.id)).catch(console.error);
    }
    set({ episodes: kept });
    dirtyEps.set(ep.id, ep);
    scheduleMemorySave();
    return ep;
  },

  annotateLastEpisode: (followUp) => {
    const eps = get().episodes;
    const last = eps[eps.length - 1];
    if (!last || last.followUp || Date.now() - last.t > 8000) return;
    const upd = { ...last, followUp };
    set({ episodes: [...eps.slice(0, -1), upd] });
    dirtyEps.set(upd.id, upd);
    scheduleMemorySave();
  },

  addMoment: (text, icon = 'spark') => {
    const p = get().profile;
    if (!p) return;
    const m: Moment = { id: uid('m'), characterId: p.id, text, timestamp: Date.now(), icon };
    const all = [m, ...get().moments];
    const drop = all.slice(MAX_MOMENTS);
    set({ moments: all.slice(0, MAX_MOMENTS) });
    storage.saveMoment(m).catch(console.error);
    if (drop.length) storage.deleteMoments(drop.map((d) => d.id)).catch(console.error);
  },

  setStatus: (s) => set({ status: { ...get().status, ...s } }),

  setAlive: (a) => set({ alive: a }),

  discoverAbility: (id) => {
    get().patchProfile((p) => ({
      ...p,
      abilities: p.abilities.map((a) => (a.id === id ? { ...a, discovered: true, affinity: Math.max(a.affinity, 0.5) } : a)),
    }));
  },

  refreshRoster: async () => {
    const list = await storage.listCharacters();
    set({ roster: list.map((c) => ({ id: c.id, name: c.name, lastSeen: c.lastSeen })).sort((a, b) => b.lastSeen - a.lastSeen) });
  },
}));

export function flushCharacterSaves() {
  const p = useCharacter.getState().profile;
  if (p) storage.saveCharacter(p).catch(console.error);
  const list = [...dirtyMems.values()];
  dirtyMems.clear();
  if (list.length) storage.saveMemories(list).catch(console.error);
  const eps = [...dirtyEps.values()];
  dirtyEps.clear();
  if (eps.length) storage.saveEpisodes(eps).catch(console.error);
}
