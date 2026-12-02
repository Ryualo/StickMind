/**
 * Expression evaluator: turns the full inner state (several emotions at
 * once + body condition + context) into what the character *shows*:
 *   - a dominant expression plus secondary ones (e.g. "excited but scared")
 *   - face parameters (eyes, brows, mouth)
 *   - posture modifiers consumed by the animator (lean, head, crouch, bounce)
 */
import type { Emotions } from '../types';
import { clamp } from '../geom';

export type ExpressionId =
  | 'neutral'
  | 'happy'
  | 'angry'
  | 'sad'
  | 'frightened'
  | 'confused'
  | 'curious'
  | 'excited'
  | 'exhausted'
  | 'hurt'
  | 'suspicious'
  | 'proud'
  | 'mischievous'
  | 'frustrated'
  | 'sleepy'
  | 'laughing'
  | 'content';

export const EXPRESSION_LABEL: Record<ExpressionId, string> = {
  neutral: 'Calm',
  happy: 'Happy',
  angry: 'Annoyed',
  sad: 'Sad',
  frightened: 'Scared',
  confused: 'Confused',
  curious: 'Curious',
  excited: 'Excited',
  exhausted: 'Exhausted',
  hurt: 'Hurt',
  suspicious: 'Suspicious',
  proud: 'Proud',
  mischievous: 'Mischievous',
  frustrated: 'Frustrated',
  sleepy: 'Sleepy',
  laughing: 'Giggling',
  content: 'Content',
};

export interface ExpressionInput {
  e: Emotions;
  pain: number;
  stamina: number;
  fatigue: number;
  stunned: boolean;
  sleeping: boolean;
  wariness: number; // fear of user × cursor proximity
  mischief: number; // mischievous trait × playful mood
  /** short-lived context flags with remaining seconds */
  flags: { surprise: number; pride: number; laugh: number };
}

export interface Expression {
  id: ExpressionId;
  intensity: number;
  secondary: { id: ExpressionId; intensity: number }[];
}

export function evaluateExpression(i: ExpressionInput): Expression {
  const e = i.e;
  const c: [ExpressionId, number][] = [
    ['hurt', i.pain > 0.2 ? i.pain * 1.3 + (i.stunned ? 0.4 : 0) : 0],
    ['frightened', e.fear * 1.15],
    ['angry', e.anger * 1.05],
    ['frustrated', e.frustration * 0.9],
    ['sad', e.sadness * 1.05],
    ['excited', e.excitement * 1.0],
    ['happy', Math.max(0, e.happiness - 0.25) * 1.3],
    ['curious', Math.max(0, e.curiosity - 0.3) * 1.2],
    ['exhausted', Math.max(0, i.fatigue - 0.55) * 1.6 + Math.max(0, 0.25 - i.stamina) * 2],
    ['suspicious', i.wariness * 0.9],
    ['mischievous', i.mischief],
    ['confused', i.flags.surprise > 0 ? 0.7 : 0],
    ['proud', i.flags.pride > 0 ? 0.75 : 0],
    ['laughing', i.flags.laugh > 0 ? 0.95 : 0],
  ];
  if (i.sleeping) return { id: 'sleepy', intensity: 1, secondary: [] };
  c.sort((a, b) => b[1] - a[1]);
  const [top, v] = c[0];
  if (v < 0.28) return { id: e.happiness > 0.38 ? 'content' : 'neutral', intensity: 0.4, secondary: [] };
  return {
    id: top,
    intensity: clamp(v, 0, 1),
    secondary: c.slice(1, 3).filter(([, x]) => x > 0.3).map(([id, x]) => ({ id, intensity: clamp(x, 0, 1) })),
  };
}

// ---------------------------------------------------------------------------
// Face
// ---------------------------------------------------------------------------

export type EyeShape = 'dot' | 'wide' | 'closed' | 'happy' | 'x' | 'narrow' | 'half' | 'side';
export type MouthShape = 'smile' | 'grin' | 'frown' | 'flat' | 'o' | 'smirk' | 'wavy' | 'open' | 'tiny';

export interface FaceParams {
  eyes: EyeShape;
  brow: number; // −1 sad/worried … 0 none … +1 angry
  mouth: MouthShape;
  /** marks floating near the head (drawn, not text) */
  mark: 'none' | 'anger' | 'sweat' | 'question' | 'exclaim' | 'spiral' | 'heart' | 'sparkle';
}

export function faceFor(x: Expression): FaceParams {
  const k = x.intensity;
  switch (x.id) {
    case 'happy':
      return { eyes: k > 0.6 ? 'happy' : 'dot', brow: 0, mouth: 'smile', mark: 'none' };
    case 'content':
      return { eyes: 'dot', brow: 0, mouth: 'smile', mark: 'none' };
    case 'excited':
      return { eyes: 'wide', brow: 0, mouth: 'grin', mark: k > 0.7 ? 'sparkle' : 'none' };
    case 'laughing':
      return { eyes: 'happy', brow: 0, mouth: 'open', mark: 'none' };
    case 'angry':
      return { eyes: 'narrow', brow: 0.6 + k * 0.4, mouth: k > 0.7 ? 'frown' : 'flat', mark: k > 0.6 ? 'anger' : 'none' };
    case 'frustrated':
      return { eyes: 'narrow', brow: 0.5, mouth: 'wavy', mark: k > 0.65 ? 'anger' : 'none' };
    case 'sad':
      return { eyes: 'half', brow: -0.7, mouth: 'frown', mark: 'none' };
    case 'frightened':
      return { eyes: 'wide', brow: -0.8, mouth: k > 0.6 ? 'o' : 'wavy', mark: k > 0.55 ? 'sweat' : 'none' };
    case 'hurt':
      return { eyes: 'x', brow: -0.5, mouth: 'wavy', mark: k > 0.8 ? 'spiral' : 'none' };
    case 'confused':
      return { eyes: 'dot', brow: -0.3, mouth: 'tiny', mark: 'question' };
    case 'curious':
      return { eyes: 'wide', brow: -0.2, mouth: 'tiny', mark: 'none' };
    case 'exhausted':
      return { eyes: 'half', brow: -0.3, mouth: 'flat', mark: 'sweat' };
    case 'suspicious':
      return { eyes: 'side', brow: 0.3, mouth: 'flat', mark: 'none' };
    case 'proud':
      return { eyes: 'closed', brow: 0, mouth: 'smile', mark: 'sparkle' };
    case 'mischievous':
      return { eyes: 'narrow', brow: 0.2, mouth: 'smirk', mark: 'none' };
    case 'sleepy':
      return { eyes: 'closed', brow: 0, mouth: 'tiny', mark: 'none' };
    default:
      return { eyes: 'dot', brow: 0, mouth: 'flat', mark: 'none' };
  }
}

// ---------------------------------------------------------------------------
// Body language → animation modifiers
// ---------------------------------------------------------------------------

export interface Posture {
  lean: number; // + forward / hunched
  head: number; // + looking down
  crouch: number; // 0..1
  bounce: number; // 0..1 springy idle
  armsIn: number; // 0..1 arms pulled close
  speed: number; // walk speed multiplier
  limp: number;
}

export function postureFor(e: Emotions, x: Expression, limp: number, fatigue: number): Posture {
  return {
    lean: e.sadness * 0.16 + e.fear * 0.06 + e.anger * 0.05 + fatigue * 0.08 - e.happiness * 0.03,
    head: e.sadness * 0.28 - e.happiness * 0.06 - e.excitement * 0.05 + (x.id === 'proud' ? -0.2 : 0) + fatigue * 0.1,
    crouch: clamp(e.fear * 0.55 - 0.08, 0, 0.5),
    bounce: clamp(e.excitement * 0.9 + e.happiness * 0.25 - e.sadness * 0.5, 0, 1),
    armsIn: clamp(e.fear * 0.8 + e.sadness * 0.3, 0, 1),
    speed: clamp(1 - e.sadness * 0.35 - fatigue * 0.25 + e.excitement * 0.25 + e.anger * 0.1, 0.5, 1.35),
    limp,
  };
}
