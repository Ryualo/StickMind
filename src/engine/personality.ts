import type { AbilityId, AbilityState, TraitId, Traits } from './types';
import { clamp, hashString, seededRandom } from './geom';

export const TRAITS: TraitId[] = ['curious', 'playful', 'chaotic', 'calm', 'brave', 'shy', 'energetic', 'mischievous'];

export const ABILITY_INFO: Record<AbilityId, { label: string; short: string; hue: string; aura: string }> = {
  flight: { label: 'Flight', short: 'Can lift off and fly to high places', hue: '#c4b5fd', aura: 'light as air' },
  teleport: { label: 'Teleport', short: 'Blinks from one spot to another', hue: '#a78bfa', aura: 'hard to pin down' },
  energyBlast: { label: 'Energy Blast', short: 'Fires bolts that knock objects away', hue: '#d946ef', aura: 'crackling' },
  superSpeed: { label: 'Super Speed', short: 'Dashes at blinding speed', hue: '#67e8f9', aura: 'restless' },
  superStrength: { label: 'Super Strength', short: 'Lifts and hurls heavy objects', hue: '#fb7185', aura: 'sturdy' },
  shield: { label: 'Shield', short: 'Raises a protective bubble', hue: '#93c5fd', aura: 'steady' },
  fire: { label: 'Fire', short: 'Throws flames that set objects alight', hue: '#fb923c', aura: 'warm' },
  ice: { label: 'Ice', short: 'Freezes objects solid and builds ice', hue: '#7dd3fc', aura: 'cool' },
  gravity: { label: 'Gravity', short: 'Makes nearby objects float', hue: '#818cf8', aura: 'strangely heavy' },
  invisibility: { label: 'Invisibility', short: 'Fades from sight to sneak around', hue: '#e2e8f0', aura: 'quiet' },
};

export const ABILITIES = Object.keys(ABILITY_INFO) as AbilityId[];

/**
 * Semantic association table. Each entry matches name fragments (prefix /
 * substring) and nudges abilities and traits. This is deliberately a simple,
 * transparent keyword system — not a language model.
 */
interface Assoc {
  keys: string[];
  abilities?: Partial<Record<AbilityId, number>>;
  traits?: Partial<Record<TraitId, number>>;
}

const ASSOC: Assoc[] = [
  { keys: ['nova', 'star', 'astro', 'cosmo', 'volt', 'spark', 'zap', 'bolt', 'tesla', 'plasma', 'laser', 'ion', 'electr', 'neon', 'pulse', 'quasar', 'beam'], abilities: { energyBlast: 1, flight: 0.3 }, traits: { energetic: 0.25, brave: 0.1 } },
  { keys: ['blaze', 'flame', 'fire', 'ember', 'pyro', 'inferno', 'phoenix', 'ash', 'burn', 'scorch', 'ignis', 'flare', 'sol', 'sun', 'magma', 'lava', 'cinder', 'red', 'agni', 'vulcan'], abilities: { fire: 1, flight: 0.2 }, traits: { brave: 0.2, chaotic: 0.15, energetic: 0.15 } },
  { keys: ['frost', 'ice', 'snow', 'glacier', 'blizzard', 'winter', 'cryo', 'chill', 'polar', 'yeti', 'crystal', 'arctic', 'flake', 'hail', 'yuki', 'elsa'], abilities: { ice: 1, shield: 0.3 }, traits: { calm: 0.25, shy: 0.1 } },
  { keys: ['flash', 'swift', 'dash', 'zoom', 'rush', 'sonic', 'turbo', 'blitz', 'rocket', 'jet', 'speed', 'quick', 'bullet', 'hermes', 'fleet', 'zip', 'vroom'], abilities: { superSpeed: 1 }, traits: { energetic: 0.3, playful: 0.1 } },
  { keys: ['titan', 'hulk', 'tank', 'atlas', 'goliath', 'rock', 'stone', 'boulder', 'brick', 'iron', 'steel', 'thor', 'hercules', 'max', 'mega', 'big', 'bear', 'ox', 'brute', 'kong', 'gigant'], abilities: { superStrength: 1, shield: 0.2 }, traits: { brave: 0.3, calm: 0.1 } },
  { keys: ['shadow', 'shade', 'ghost', 'phantom', 'ninja', 'night', 'dusk', 'raven', 'crow', 'specter', 'spectre', 'void', 'noir', 'umbra', 'whisper', 'stealth', 'sneak'], abilities: { invisibility: 1, teleport: 0.8 }, traits: { shy: 0.2, mischievous: 0.25 } },
  { keys: ['blink', 'warp', 'portal', 'quantum', 'glitch', 'jump', 'hop', 'flick', 'pixel', 'vector'], abilities: { teleport: 1 }, traits: { chaotic: 0.25, playful: 0.1 } },
  { keys: ['sky', 'wing', 'bird', 'feather', 'cloud', 'angel', 'aero', 'hawk', 'eagle', 'falcon', 'kite', 'air', 'breeze', 'zephyr', 'icarus', 'robin', 'wren', 'jay'], abilities: { flight: 1 }, traits: { playful: 0.15, curious: 0.15 } },
  { keys: ['grav', 'orbit', 'moon', 'luna', 'planet', 'comet', 'meteor', 'nebula', 'galaxy', 'newton', 'float', 'levi', 'astra', 'cosm'], abilities: { gravity: 1, flight: 0.4 }, traits: { calm: 0.15, curious: 0.2 } },
  { keys: ['guard', 'aegis', 'shield', 'knight', 'paladin', 'sentinel', 'warden', 'ward', 'bastion', 'fort', 'armor', 'armour', 'shell', 'turtle'], abilities: { shield: 1, superStrength: 0.3 }, traits: { brave: 0.25, calm: 0.2 } },
  { keys: ['chaos', 'loki', 'trick', 'jinx', 'jester', 'joker', 'gremlin', 'imp', 'puck', 'riot', 'havoc', 'mayhem', 'wild', 'crazy', 'storm', 'thunder'], abilities: { energyBlast: 0.5, teleport: 0.4 }, traits: { chaotic: 0.35, mischievous: 0.3 } },
  { keys: ['bubbl', 'giggl', 'happy', 'joy', 'sunny', 'pip', 'bean', 'tiny', 'bit', 'pop', 'boing', 'bounce', 'button', 'cookie', 'muffin'], traits: { playful: 0.35, energetic: 0.1 } },
  { keys: ['sage', 'zen', 'monk', 'lotus', 'still', 'echo', 'mist', 'sleep', 'dream', 'serene', 'quiet', 'soft'], traits: { calm: 0.4, shy: 0.1 } },
  { keys: ['scout', 'quest', 'explor', 'seek', 'wander', 'rover', 'nomad', 'atlas', 'map', 'compass', 'curio', 'nemo', 'dora', 'odyss'], traits: { curious: 0.4, brave: 0.1 } },
];

export interface NameProfile {
  traits: Traits;
  abilities: AbilityState[];
  primary: AbilityId;
  aura: string;
  matched: string[];
}

export function interpretName(rawName: string): NameProfile {
  const name = rawName.trim().toLowerCase().replace(/[^a-z0-9 ]/g, '');
  const seed = hashString(name || 'stick');
  const rnd = seededRandom(seed);

  const traits = {} as Traits;
  for (const t of TRAITS) traits[t] = 0.3 + rnd() * 0.25;
  const abilityScore = {} as Record<AbilityId, number>;
  for (const a of ABILITIES) abilityScore[a] = rnd() * 0.15;

  const matched: string[] = [];
  for (const a of ASSOC) {
    for (const k of a.keys) {
      if (k.length >= 2 && name.includes(k)) {
        // longer matches and matches at the start weigh more
        const w = (name.startsWith(k) ? 1.15 : 0.85) * Math.min(1, 0.55 + k.length / 8);
        matched.push(k);
        for (const [ab, v] of Object.entries(a.abilities ?? {})) abilityScore[ab as AbilityId] += (v as number) * w;
        for (const [tr, v] of Object.entries(a.traits ?? {})) traits[tr as TraitId] += (v as number) * w;
        break;
      }
    }
  }

  // Phonetic flavour: a lightweight, deterministic "feel" of the name.
  const letters = name.replace(/[^a-z]/g, '');
  const vowels = (letters.match(/[aeiou]/g) || []).length;
  const hard = (letters.match(/[kgtdbpqx]/g) || []).length;
  const buzzy = (letters.match(/[zxj]/g) || []).length;
  const ratio = letters.length ? vowels / letters.length : 0.4;
  traits.calm += (ratio - 0.4) * 0.5;
  traits.energetic += hard * 0.04 + buzzy * 0.06;
  traits.chaotic += buzzy * 0.08;
  traits.brave += hard * 0.03;
  if (/(y|ie|ee|o)$/.test(letters)) traits.playful += 0.12;
  if (letters.length <= 3) traits.energetic += 0.08;
  if (letters.length >= 8) traits.calm += 0.08;
  if (/(sh|th|ph|wh)/.test(letters)) traits.shy += 0.08;

  // calm and chaotic/energetic pull against each other, as do brave/shy
  const calmPull = traits.calm - (traits.chaotic + traits.energetic) / 2;
  traits.calm += calmPull * 0.1;
  const bs = traits.brave - traits.shy;
  traits.brave += bs * 0.15;
  traits.shy -= bs * 0.15;
  for (const t of TRAITS) traits[t] = clamp(traits[t], 0.05, 0.95);

  const ranked = ABILITIES.slice().sort((a, b) => abilityScore[b] - abilityScore[a]);
  const primary = ranked[0];
  const secondary = abilityScore[ranked[1]] > 0.45 ? ranked[1] : null;

  const abilities: AbilityState[] = ABILITIES.map((id) => ({
    id,
    affinity: id === primary ? 0.75 : id === secondary ? 0.55 : clamp(abilityScore[id] * 0.4, 0, 0.3),
    discovered: false,
    uses: 0,
  }));

  return { traits, abilities, primary, aura: ABILITY_INFO[primary].aura, matched };
}

export function topTraits(t: Traits, n = 3): { id: TraitId; v: number }[] {
  return TRAITS.map((id) => ({ id, v: t[id] }))
    .sort((a, b) => b.v - a.v)
    .slice(0, n);
}

export const TRAIT_LABEL: Record<TraitId, string> = {
  curious: 'Curious',
  playful: 'Playful',
  chaotic: 'Chaotic',
  calm: 'Calm',
  brave: 'Brave',
  shy: 'Shy',
  energetic: 'Energetic',
  mischievous: 'Mischievous',
};
