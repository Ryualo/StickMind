/**
 * Dynamic emotions — how the character feels *right now*.
 * Personality (traits) is stable; emotions move with events and recover over
 * time. Traits shape them in three ways:
 *   baseline     what an emotion settles back to
 *   sensitivity  how strongly events move it
 *   recovery     how fast it returns to baseline (half-life)
 * Emotions only change through `feel` / `ease` calls made by the appraisal
 * step (with a cause) and through decay — never randomly.
 */
import type { EmotionId, Emotions, Traits } from '../types';
import { clamp } from '../geom';

export const EMOTIONS: EmotionId[] = ['happiness', 'anger', 'fear', 'sadness', 'curiosity', 'frustration', 'excitement'];

export const EMOTION_LABEL: Record<EmotionId, string> = {
  happiness: 'Happiness',
  anger: 'Anger',
  fear: 'Fear',
  sadness: 'Sadness',
  curiosity: 'Curiosity',
  frustration: 'Frustration',
  excitement: 'Excitement',
};

export function baselineOf(t: Traits): Emotions {
  return {
    happiness: 0.3 + t.playful * 0.12 + t.calm * 0.05,
    anger: 0,
    fear: 0.02 + t.shy * 0.06,
    sadness: 0,
    curiosity: 0.12 + t.curious * 0.28,
    frustration: 0,
    excitement: 0.04 + t.energetic * 0.1,
  };
}

export function sensitivityOf(t: Traits): Emotions {
  return {
    happiness: 0.7 + t.playful * 0.4 + t.calm * 0.1,
    anger: clamp(0.55 + t.chaotic * 0.35 + t.mischievous * 0.15 + t.brave * 0.1 - t.calm * 0.45, 0.15, 1.4),
    fear: clamp(0.45 + t.shy * 0.8 - t.brave * 0.55, 0.12, 1.5),
    sadness: clamp(0.45 + t.shy * 0.35 - t.energetic * 0.2 - t.playful * 0.1, 0.15, 1.2),
    curiosity: 0.5 + t.curious * 0.8,
    frustration: clamp(0.6 + t.energetic * 0.2 + t.chaotic * 0.2 - t.calm * 0.4, 0.2, 1.3),
    excitement: 0.5 + t.energetic * 0.5 + t.playful * 0.3,
  };
}

/** half-life in seconds for returning to baseline */
export function halfLifeOf(t: Traits): Emotions {
  return {
    happiness: 70,
    anger: 18 + (1 - t.calm) * 22 + t.chaotic * 8,
    fear: 6 + t.shy * 16 - t.brave * 4,
    sadness: 140,
    curiosity: 18,
    frustration: 10 + (1 - t.calm) * 10,
    excitement: 7,
  };
}

const THRESHOLD = 0.55;

export class EmotionSystem {
  v: Emotions;
  private base: Emotions;
  private sens: Emotions;
  private half: Emotions;
  /** decaying load of negative experiences — the only source of sadness besides isolation */
  negativeLoad = 0;
  /** which emotions are currently above the expression threshold (for crossing events) */
  private above = new Set<EmotionId>();
  onCross?: (id: EmotionId, rising: boolean) => void;

  constructor(traits: Traits, saved?: Emotions) {
    this.base = baselineOf(traits);
    this.sens = sensitivityOf(traits);
    this.half = halfLifeOf(traits);
    this.v = { ...this.base, ...(saved ?? {}) };
    for (const id of EMOTIONS) this.v[id] = clamp(this.v[id], 0, 1);
  }

  setTraits(t: Traits) {
    this.base = baselineOf(t);
    this.sens = sensitivityOf(t);
    this.half = halfLifeOf(t);
  }

  sensitivity(id: EmotionId) {
    return this.sens[id];
  }

  /** Raise an emotion. Saturates near 1 so strong feelings grow slowly. */
  feel(id: EmotionId, amount: number) {
    if (amount <= 0) return;
    const k = amount * this.sens[id];
    this.v[id] = clamp(this.v[id] + k * (1 - this.v[id] * 0.75), 0, 1);
    this.check(id);
  }

  /** Lower an emotion (soothing, relief). */
  ease(id: EmotionId, amount: number) {
    if (amount <= 0) return;
    this.v[id] = clamp(this.v[id] - amount, 0, 1);
    this.check(id);
  }

  /** Register a negative experience (feeds sadness over time). */
  hurtful(weight: number) {
    this.negativeLoad = clamp(this.negativeLoad + weight, 0, 3);
  }

  /**
   * @param isolation 0..1 how starved of attention (social need)
   * @param painLoad  0..1 lingering pain / poor health
   */
  update(dt: number, isolation: number, painLoad: number) {
    this.negativeLoad *= Math.pow(0.5, dt / 90);
    for (const id of EMOTIONS) {
      if (id === 'sadness') continue;
      const b = this.base[id];
      this.v[id] = b + (this.v[id] - b) * Math.pow(0.5, dt / Math.max(1, this.half[id]));
    }
    // sadness drifts toward a target that only exists if there are causes
    const target = clamp(this.negativeLoad * 0.35 + Math.max(0, isolation - 0.65) * 1.7 + painLoad * 0.25 - this.v.happiness * 0.3, 0, 0.9) * this.sens.sadness;
    const tau = target > this.v.sadness ? 25 : this.half.sadness;
    this.v.sadness += (target - this.v.sadness) * (1 - Math.exp(-dt / tau));
    // anger and fear suppress happiness while active
    this.v.happiness = clamp(this.v.happiness - (this.v.anger * 0.02 + this.v.fear * 0.02 + this.v.sadness * 0.01) * dt, 0, 1);
    for (const id of EMOTIONS) this.check(id);
  }

  private check(id: EmotionId) {
    const on = this.v[id] > THRESHOLD;
    const was = this.above.has(id);
    if (on === was) return;
    // hysteresis: must drop well below to count as "settled"
    if (!on && this.v[id] > THRESHOLD - 0.12) return;
    if (on) this.above.add(id);
    else this.above.delete(id);
    this.onCross?.(id, on);
  }

  /** −1..1 overall pleasantness */
  get valence() {
    const v = this.v;
    return clamp(v.happiness * 1.1 + v.excitement * 0.4 + v.curiosity * 0.15 - v.anger * 0.9 - v.fear * 0.9 - v.sadness - v.frustration * 0.6, -1, 1);
  }

  /** 0..1 how activated */
  get arousal() {
    const v = this.v;
    return clamp(v.excitement * 0.9 + v.anger * 0.7 + v.fear * 0.8 + v.frustration * 0.4 + v.curiosity * 0.2 - v.sadness * 0.3, 0, 1);
  }

  snapshot(): Emotions {
    const o = {} as Emotions;
    for (const id of EMOTIONS) o[id] = Math.round(this.v[id] * 1000) / 1000;
    return o;
  }

  /** Apply time away: strong short-lived feelings have long faded. */
  elapse(seconds: number) {
    const s = Math.min(seconds, 3600);
    for (const id of EMOTIONS) {
      if (id === 'sadness') this.v.sadness *= Math.pow(0.5, s / 600);
      else this.v[id] = this.base[id] + (this.v[id] - this.base[id]) * Math.pow(0.5, s / this.half[id]);
    }
  }
}
