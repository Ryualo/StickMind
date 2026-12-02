/**
 * Physical condition — a fictional game model, not a medical one.
 *  health   0..100  lasting damage; regenerates slowly (faster at rest)
 *  pain     0..1    immediate hurt; fades within seconds; repeated hits hurt more
 *  stamina  0..1    short-term exertion (running, flying, powers)
 *  fatigue  0..1    long-term tiredness; only sleep really clears it
 *  stun     seconds of being dazed after a big knock
 * This is the ONLY place that converts impacts into damage for the character.
 */
import type { BodySnapshot, Traits } from '../types';
import { clamp } from '../geom';

export type BodyArea = 'head' | 'torso' | 'legs';

export interface ImpactInput {
  /** relative impact speed in px per physics step (Matter units) */
  speed: number;
  /** effective mass of the other body (Matter mass units; character ≈ 6–20) */
  mass: number;
  area: BodyArea;
  /** 0..1 portion absorbed by protection (shield etc.) */
  protection?: number;
}

export interface ImpactResult {
  pain: number;
  damage: number;
  stun: number;
}

export class PhysicalCondition {
  health = 100;
  maxHealth = 100;
  pain = 0;
  painArea: BodyArea = 'torso';
  stamina = 1;
  fatigue = 0;
  stun = 0;
  private recentHits: number[] = [];
  private time = 0;

  constructor(private traits: Traits, snap?: BodySnapshot) {
    if (snap) {
      this.health = clamp(snap.health, 20, 100);
      this.fatigue = clamp(snap.fatigue, 0, 1);
    }
  }

  setTraits(t: Traits) {
    this.traits = t;
  }

  snapshot(): BodySnapshot {
    return { health: Math.round(this.health * 10) / 10, fatigue: Math.round(this.fatigue * 1000) / 1000 };
  }

  /** brave/energetic characters tolerate pain a little better (feeling, not damage) */
  private get tolerance() {
    return 0.85 + this.traits.brave * 0.3 - this.traits.shy * 0.15;
  }

  /** How much repeated hits within a short window sensitise the body. */
  private get sensitisation() {
    const recent = this.recentHits.filter((t) => this.time - t < 10).length;
    return 1 + Math.min(0.9, recent * 0.22);
  }

  /**
   * Evaluate an impact. Small bumps do nothing; damage needs real energy.
   * Kinetic energy ∝ m·v² (with mass capped so walls don't one-shot it).
   */
  impact(i: ImpactInput): ImpactResult {
    const m = clamp(i.mass, 0.5, 40);
    const energy = 0.5 * m * i.speed * i.speed * (1 - clamp(i.protection ?? 0, 0, 1));
    const areaMul = i.area === 'head' ? 1.5 : i.area === 'legs' ? 0.8 : 1;
    const PAIN_T = 60; // below this: not even noticed
    if (energy < PAIN_T) return { pain: 0, damage: 0, stun: 0 };
    const sev = Math.log10(energy / PAIN_T + 1) * areaMul; // ~0.3 light bump … ~2.5 brutal
    const pain = clamp((sev * 0.45 * this.sensitisation) / this.tolerance, 0, 1);
    const damage = energy > 220 ? clamp((sev - 0.45) * 18 * areaMul, 0, 45) : 0;
    const stun = i.area === 'head' && sev > 0.9 ? clamp((sev - 0.8) * 1.6, 0.4, 2.6) : sev > 1.6 ? 0.6 : 0;
    this.apply(pain, damage, i.area, stun);
    return { pain, damage, stun };
  }

  /** Landing from a fall. `vy` in px/step at touchdown. */
  fall(vy: number): ImpactResult {
    const SAFE = 13.5;
    if (vy < SAFE) return { pain: 0, damage: 0, stun: 0 };
    const x = vy - SAFE;
    const pain = clamp((x * 0.09 * this.sensitisation) / this.tolerance, 0, 1);
    const damage = x > 2.5 ? clamp(Math.pow(x - 2, 1.4) * 2.2, 0, 40) : 0;
    const stun = x > 7 ? clamp((x - 6) * 0.25, 0.3, 2) : 0;
    this.apply(pain, damage, 'legs', stun);
    return { pain, damage, stun };
  }

  /** Continuous environmental hurt (heat from fire / hot metal), per second intensity. */
  exposure(intensity: number, dt: number, protection = 0): ImpactResult {
    const k = intensity * (1 - protection) * dt;
    if (k <= 0) return { pain: 0, damage: 0, stun: 0 };
    const pain = clamp(k * 1.4, 0, 0.4);
    const damage = k * 6;
    this.pain = clamp(Math.max(this.pain, 0.25 * intensity) + pain, 0, 1);
    this.health = Math.max(5, this.health - damage);
    return { pain, damage, stun: 0 };
  }

  private apply(pain: number, damage: number, area: BodyArea, stun: number) {
    this.recentHits.push(this.time);
    if (this.recentHits.length > 12) this.recentHits.shift();
    if (pain >= this.pain * 0.6) this.painArea = area;
    this.pain = clamp(this.pain + pain, 0, 1);
    this.health = Math.max(5, this.health - damage); // never "dies" — it collapses and must rest
    this.stun = Math.max(this.stun, stun);
  }

  exert(amount: number) {
    this.stamina = clamp(this.stamina - amount, 0, 1);
  }

  /** @param activity 0 = sleeping, 0.2 = resting, 0.5 = walking, 1 = running/powers */
  update(dt: number, activity: number) {
    this.time += dt;
    // pain fades: fast for light pain, slower for strong pain
    const painHalfLife = 2.5 + this.pain * 4;
    this.pain = Math.max(0, this.pain * Math.pow(0.5, dt / painHalfLife) - dt * 0.005);
    this.stun = Math.max(0, this.stun - dt);
    // stamina: recovers when not exerting; fatigue slows recovery
    const regen = activity < 0.3 ? 0.12 : activity < 0.6 ? 0.05 : -0.02;
    this.stamina = clamp(this.stamina + regen * dt * (1 - this.fatigue * 0.6), 0, 1);
    // fatigue builds with activity, clears with sleep
    if (activity === 0) this.fatigue = clamp(this.fatigue - dt * 0.045, 0, 1);
    else this.fatigue = clamp(this.fatigue + dt * (0.0012 + activity * 0.0028), 0, 1);
    // health regeneration
    const heal = activity === 0 ? 1.2 : activity < 0.3 ? 0.5 : 0.12;
    if (this.pain < 0.3) this.health = Math.min(this.maxHealth, this.health + heal * dt);
  }

  get stunned() {
    return this.stun > 0;
  }
  /** movement speed multiplier from pain/injury/tiredness */
  get mobility() {
    const legPain = this.painArea === 'legs' ? this.pain : this.pain * 0.4;
    return clamp(1 - legPain * 0.6 - (1 - this.health / 100) * 0.4 - this.fatigue * 0.25, 0.3, 1);
  }
  /** limp amount for animation */
  get limp() {
    return this.painArea === 'legs' ? clamp(this.pain * 1.3, 0, 1) : this.health < 45 ? 0.3 : 0;
  }
  get collapsed() {
    return this.health < 18;
  }
}
