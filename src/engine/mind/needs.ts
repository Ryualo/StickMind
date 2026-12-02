/**
 * Needs — slow internal pressures that create motivation even when nothing
 * is happening. 0 = satisfied, 1 = urgent. Growth rates depend on personality,
 * so a playful character gets bored quickly while a calm one is content longer.
 */
import type { NeedId, Needs, Traits } from '../types';
import { clamp } from '../geom';

export const NEEDS: NeedId[] = ['rest', 'fun', 'social', 'novelty', 'safety', 'mastery', 'hunger'];

export const NEED_LABEL: Record<NeedId, string> = {
  rest: 'Rest',
  fun: 'Fun',
  social: 'Company',
  novelty: 'Novelty',
  safety: 'Safety',
  mastery: 'Practice',
  hunger: 'Snack',
};

export function defaultNeeds(): Needs {
  return { rest: 0.1, fun: 0.3, social: 0.3, novelty: 0.4, safety: 0, mastery: 0.2, hunger: 0.2 };
}

export class NeedSystem {
  v: Needs;
  constructor(
    private traits: Traits,
    saved?: Needs,
  ) {
    this.v = { ...defaultNeeds(), ...(saved ?? {}) };
  }

  setTraits(t: Traits) {
    this.traits = t;
  }

  private rate(id: NeedId) {
    const t = this.traits;
    switch (id) {
      case 'fun':
        return 0.006 + t.playful * 0.01 + t.energetic * 0.005;
      case 'social':
        return 0.002 + t.playful * 0.004 + (1 - t.shy) * 0.003;
      case 'novelty':
        return 0.004 + t.curious * 0.01;
      case 'mastery':
        return 0.002 + t.brave * 0.004 + t.energetic * 0.003;
      case 'hunger':
        return 0.0025;
      default:
        return 0;
    }
  }

  /** @param fatigue from PhysicalCondition, @param danger 0..1 perceived threat level */
  update(dt: number, fatigue: number, danger: number, hasPowers: boolean) {
    for (const id of NEEDS) {
      if (id === 'rest' || id === 'safety') continue;
      if (id === 'mastery' && !hasPowers) continue;
      this.v[id] = clamp(this.v[id] + this.rate(id) * dt, 0, 1);
    }
    this.v.rest = fatigue;
    this.v.safety += (danger - this.v.safety) * Math.min(1, dt * 2);
  }

  satisfy(id: NeedId, amount: number) {
    this.v[id] = clamp(this.v[id] - amount, 0, 1);
  }

  /** time away from the user */
  elapse(seconds: number) {
    const s = Math.min(seconds, 7200);
    this.v.social = clamp(this.v.social + s * 0.0004, 0, 1);
    this.v.novelty = clamp(this.v.novelty + s * 0.0003, 0, 1);
    this.v.hunger = clamp(this.v.hunger + s * 0.0003, 0, 1);
  }

  snapshot(): Needs {
    const o = {} as Needs;
    for (const id of NEEDS) o[id] = Math.round(this.v[id] * 1000) / 1000;
    return o;
  }
}
