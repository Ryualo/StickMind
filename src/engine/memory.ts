import type { Experience, Memory, TraitId, Traits } from './types';
import { clamp } from './geom';
import { ABILITY_INFO } from './personality';
import type { AbilityId } from './types';

/**
 * Memory model
 * -------------
 * A memory is an aggregated record of a *kind* of experience
 * (event + context). Each repetition reinforces it: count goes up,
 * confidence saturates, and preference moves toward the emotional valence
 * of the latest experience. Behaviour selection reads `learnedBehaviour`
 * keys and biases its choices with preference × confidence.
 *
 * It is a transparent rule-based system, not a neural network.
 */

export interface MemoryInput {
  event: string;
  context: string;
  behaviour: string;
  /** emotional valence of this experience, -1..1 */
  valence: number;
  /** how strongly it counts (default 1) */
  weight?: number;
}

export function memoryKey(event: string, context: string) {
  return `${event}:${context}`;
}

export function reinforce(existing: Memory | undefined, input: MemoryInput, characterId: string, now: number): Memory {
  const w = input.weight ?? 1;
  if (!existing) {
    return {
      id: `${characterId}:${memoryKey(input.event, input.context)}`,
      characterId,
      event: input.event,
      context: input.context,
      learnedBehaviour: input.behaviour,
      timestamp: now,
      firstSeen: now,
      // intense experiences are learned in one go; mild ones need repetition
      preference: clamp(input.valence * clamp(0.4 + 0.12 * w, 0.4, 0.9), -1, 1),
      confidence: clamp(0.18 * w, 0.05, 0.6),
      count: 1,
    };
  }
  const count = existing.count + w;
  const rate = 0.25 / Math.sqrt(1 + existing.count * 0.15);
  return {
    ...existing,
    timestamp: now,
    count,
    preference: clamp(existing.preference + (input.valence - existing.preference) * rate, -1, 1),
    confidence: clamp(1 - Math.exp(-count / 5), 0, 0.98),
  };
}

/** Memories fade slowly if not reinforced (applied on load / occasionally). */
export function decay(m: Memory, now: number): Memory {
  const days = (now - m.timestamp) / 86_400_000;
  if (days < 1) return m;
  return { ...m, confidence: clamp(m.confidence * Math.pow(0.97, days), 0.05, 1) };
}

export function buildPreferenceIndex(mems: Memory[]): Map<string, number> {
  const idx = new Map<string, number>();
  for (const m of mems) {
    idx.set(m.learnedBehaviour, (idx.get(m.learnedBehaviour) ?? 0) + m.preference * m.confidence);
  }
  for (const [k, v] of idx) idx.set(k, clamp(v, -1.5, 1.5));
  return idx;
}

const KIND_WORD: Record<string, string> = {
  box: 'boxes',
  ball: 'balls',
  platform: 'platforms',
  wall: 'walls',
  obstacle: 'obstacles',
  doodle: 'doodles',
  cursor: 'the cursor',
};

const ACTION_WORD: Record<string, string> = {
  jump: 'jumping',
  wave: 'waving',
  celebrate: 'celebrating',
  run: 'running',
  explore: 'exploring',
  push: 'pushing things',
  follow: 'following the cursor',
  sit: 'sitting',
  sleep: 'napping',
  climb: 'climbing',
  look: 'looking around',
  ability: 'using its powers',
  investigate: 'investigating',
};

const plural = (k: string) => KIND_WORD[k] ?? `${k}s`;

/** object-specific contexts are stored as "kind@objectKey" */
export function objContext(kind: string, key: string) {
  return `${kind}@${key}`;
}
function splitCtx(ctx: string) {
  const i = ctx.indexOf('@');
  return i < 0 ? { kind: ctx, specific: false } : { kind: ctx.slice(0, i), specific: true };
}
const one = (k: string) => (/^[aeiou]/.test(k) ? `an ${k}` : `a ${k}`);

/** Human-readable description of what the character learned. */
export function describeMemory(m: Memory): string {
  const strong = m.confidence > 0.55;
  const likes = m.preference > 0.2;
  const dislikes = m.preference < -0.2;
  switch (m.event) {
    case 'pushed':
      return strong && likes ? `Loves pushing ${plural(m.context)} around.` : `Learned to push ${plural(m.context)}.`;
    case 'investigated':
      return strong ? `Always checks out new ${plural(m.context)}.` : `Is curious about ${plural(m.context)}.`;
    case 'player_drew':
      return m.count >= 3 ? `Noticed you often draw ${plural(m.context)}.` : `Saw you draw ${m.context === 'doodle' ? 'a doodle' : 'a ' + m.context}.`;
    case 'chased_cursor':
      return strong ? 'Loves chasing the cursor.' : 'Often follows the cursor.';
    case 'praised':
      return strong ? `Knows you love it when it's ${ACTION_WORD[m.context] ?? m.context}.` : `Got praised for ${ACTION_WORD[m.context] ?? m.context}.`;
    case 'poked':
      return dislikes ? 'Gets jumpy when poked.' : 'Has been poked a few times.';
    case 'hit_by':
      return dislikes ? `Is wary of falling ${plural(m.context)}.` : `Got bumped by ${m.context === 'ball' ? 'a ball' : 'a ' + m.context}.`;
    case 'explored':
      return strong ? 'Likes to run and explore.' : 'Has been exploring the world.';
    case 'jumped_over':
      return 'Learned to jump over obstacles.';
    case 'climbed':
      return strong ? `Likes climbing onto ${plural(m.context)}.` : `Climbed onto ${m.context === 'platform' ? 'a platform' : 'a ' + m.context}.`;
    case 'used_ability': {
      const l = ABILITY_INFO[m.context as AbilityId]?.label ?? m.context;
      return strong && likes ? `Loves using ${l}.` : `Has practised ${l}.`;
    }
    case 'discovered': {
      const l = ABILITY_INFO[m.context as AbilityId]?.label ?? m.context;
      return `Discovered the power of ${l}.`;
    }
    case 'slept':
      return strong ? 'Enjoys a good nap.' : 'Took a nap.';
    case 'fell':
      return dislikes ? 'Is careful near edges.' : 'Took a tumble.';
    case 'played_with': {
      const c = splitCtx(m.context);
      if (c.specific) return strong && likes ? `Has a favourite ${c.kind} it keeps going back to.` : `Enjoys playing with one particular ${c.kind}.`;
      return strong ? `Loves playing with ${plural(c.kind)}.` : `Played with ${one(c.kind)}.`;
    }
    case 'hurt_by': {
      const c = splitCtx(m.context);
      return c.specific ? `Keeps away from ${one(c.kind)} that once hurt it.` : `Has been hurt by ${plural(c.kind)}.`;
    }
    case 'user_poked':
      return dislikes && strong ? 'Hates being poked.' : dislikes ? 'Finds being poked annoying.' : "Doesn't mind a poke now and then.";
    case 'user_dragged':
      return likes ? 'Enjoys being carried around.' : dislikes ? 'Dislikes being dragged around.' : 'Has been picked up a few times.';
    case 'user_thrown':
      return 'Remembers being thrown — and is wary of it.';
    case 'user_petted':
      return strong ? 'Loves being petted.' : 'Enjoyed being petted.';
    case 'user_tickled':
      return likes ? 'Giggles when tickled.' : 'Does not like being tickled.';
    case 'user_scolded':
      return 'Remembers being scolded.';
    case 'user_gift':
      return likes ? 'Loves it when you give it things.' : 'Has received gifts from you.';
    case 'toy_taken':
      return dislikes ? 'Gets upset when you take its toys.' : 'Had a toy taken away.';
    case 'burned':
      return likes ? 'Is fascinated by things burning.' : 'Is careful around fire after burning something.';
    case 'destroyed':
      return likes ? `Enjoys breaking ${plural(m.context)}.` : `Feels bad about breaking ${plural(m.context)}.`;
    case 'ate':
      return strong ? 'Loves snacks.' : 'Had a snack.';
    case 'own_blast':
      return 'Learned not to blast things too close to itself.';
    case 'ability_failed':
      return `Struggled with ${ABILITY_INFO[m.context as AbilityId]?.label ?? m.context}.`;
    case 'slipped':
      return 'Knows ice is slippery.';
    default:
      return `${m.event} ${m.context}`;
  }
}

export function memoryIcon(m: Memory): 'spark' | 'heart' | 'bolt' | 'eye' | 'brush' | 'moon' | 'alert' {
  switch (m.event) {
    case 'discovered':
    case 'used_ability':
      return 'bolt';
    case 'praised':
    case 'chased_cursor':
    case 'played_with':
    case 'user_petted':
    case 'user_gift':
    case 'ate':
      return 'heart';
    case 'burned':
    case 'destroyed':
    case 'own_blast':
      return 'bolt';
    case 'user_poked':
    case 'user_dragged':
    case 'user_thrown':
    case 'user_scolded':
    case 'toy_taken':
    case 'slipped':
    case 'ability_failed':
      return 'alert';
    case 'player_drew':
      return 'brush';
    case 'investigated':
    case 'explored':
      return 'eye';
    case 'slept':
      return 'moon';
    case 'poked':
    case 'hit_by':
    case 'fell':
      return 'alert';
    default:
      return 'spark';
  }
}

/** Importance used to rank memories for summaries. */
export function salience(m: Memory, now: number) {
  const recency = Math.exp(-(now - m.timestamp) / (1000 * 60 * 60 * 24 * 3));
  const special = m.event === 'discovered' ? 0.6 : 0;
  return m.confidence * (0.6 + Math.abs(m.preference) * 0.4) + recency * 0.25 + special;
}

const TRAIT_DRIFT: Record<string, Partial<Record<TraitId, number>>> = {
  praised: { playful: 0.012, brave: 0.006, shy: -0.006 },
  poked: { shy: 0.01, calm: -0.006 },
  explored: { curious: 0.01, energetic: 0.003 },
  investigated: { curious: 0.008 },
  pushed: { mischievous: 0.005, brave: 0.003 },
  played_with: { playful: 0.008, mischievous: 0.004 },
  hit_by: { shy: 0.005, brave: 0.004 },
  used_ability: { chaotic: 0.005, energetic: 0.004, brave: 0.003 },
  discovered: { curious: 0.01, brave: 0.008 },
  slept: { calm: 0.008, energetic: -0.004 },
  chased_cursor: { playful: 0.008, energetic: 0.005 },
  player_drew: { curious: 0.004 },
  jumped_over: { brave: 0.006, energetic: 0.003 },
  climbed: { brave: 0.005, curious: 0.004 },
  fell: { shy: 0.004 },
  hurt_by: { shy: 0.006 },
  user_poked: { shy: 0.003, calm: -0.004 },
  user_petted: { calm: 0.006, playful: 0.004 },
  user_tickled: { playful: 0.006 },
  user_gift: { playful: 0.005, curious: 0.003 },
  burned: { chaotic: 0.004, curious: 0.004 },
  destroyed: { chaotic: 0.006, mischievous: 0.004 },
  toy_taken: { calm: -0.006 },
};

// ---------------------------------------------------------------------------
// Episodic experiences
// ---------------------------------------------------------------------------

export const MAX_EPISODES = 160;

/** Keep important and recent experiences; forget trivial old ones first. */
export function pruneEpisodes(list: Experience[], now: number): Experience[] {
  if (list.length <= MAX_EPISODES) return list;
  const score = (x: Experience) => x.importance * 2 + Math.exp(-(now - x.t) / (1000 * 60 * 60 * 24));
  return list
    .slice()
    .sort((a, b) => score(b) - score(a))
    .slice(0, MAX_EPISODES)
    .sort((a, b) => a.t - b.t);
}

const EV_TEXT: Record<string, (x: Experience) => string> = {
  'user.poked': () => 'You poked it',
  'user.praised': () => 'You praised it',
  'user.scolded': () => 'You scolded it',
  'user.petted': () => 'You petted it',
  'user.tickled': () => 'You tickled it',
  'user.released': (x) => (x.what.includes('thrown') ? 'You threw it' : 'You carried it'),
  'user.thrown': () => 'You threw it across the room',
  'user.dragged': () => 'You dragged it around',
  'user.returned': () => 'You came back',
  'user.called': () => 'You called it',
  'character.hurt': (x) => (x.objKind ? `It was hit by ${one(x.objKind)}` : 'It got hurt'),
  'character.fell': () => 'It took a hard fall',
  'object.destroyed': (x) => (x.byUser ? `A ${x.material ?? ''} ${x.objKind ?? 'thing'} was destroyed` : `It destroyed ${one((x.material ? x.material + ' ' : '') + (x.objKind ?? 'thing'))}`),
  'object.ignited': (x) => `It set ${one((x.material ? x.material + ' ' : '') + (x.objKind ?? 'thing'))} on fire`,
  'object.taken': (x) => `You took its ${x.objKind ?? 'toy'}`,
  'object.given': (x) => `You gave it ${one(x.objKind ?? 'thing')}`,
  'character.ate': () => 'It ate a snack',
  'character.discovered_object': (x) => `It discovered ${one(x.objKind ?? 'thing')}`,
  'character.used_ability': (x) => `It used ${x.objKind ?? 'a power'}`,
  'play': (x) => `It played with ${one(x.objKind ?? 'toy')}`,
};

export function describeExperience(x: Experience): string {
  const base = (EV_TEXT[x.what] ?? (() => x.what))(x);
  const feel = x.feeling && x.feeling.toLowerCase() !== 'calm' ? ` — felt ${x.feeling.toLowerCase()}` : '';
  const then = x.followUp ? `, then ${x.followUp}` : '';
  return `${base}${feel}${then}.`;
}

export function evolveTraits(t: Traits, event: string): Traits | null {
  const d = TRAIT_DRIFT[event];
  if (!d) return null;
  const out = { ...t };
  for (const [k, v] of Object.entries(d)) out[k as TraitId] = clamp(out[k as TraitId] + (v as number), 0.05, 0.95);
  // keep opposing traits in tension
  if (d.shy && d.shy > 0) out.brave = clamp(out.brave - d.shy * 0.4, 0.05, 0.95);
  if (d.brave && d.brave > 0) out.shy = clamp(out.shy - d.brave * 0.4, 0.05, 0.95);
  if (d.chaotic && d.chaotic > 0) out.calm = clamp(out.calm - d.chaotic * 0.4, 0.05, 0.95);
  if (d.calm && d.calm > 0) out.chaotic = clamp(out.chaotic - d.calm * 0.4, 0.05, 0.95);
  return out;
}
