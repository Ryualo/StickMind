/**
 * The character's relationship with *you*. Values change slowly; a single
 * click never makes a friend. Familiarity gates how much any one interaction
 * can move trust and affection, so bonds are built over many encounters.
 */
import type { Relationship, Traits } from '../types';
import { clamp } from '../geom';

export const RELATION_LABEL: Record<keyof Relationship, string> = {
  trust: 'Trust',
  affection: 'Affection',
  familiarity: 'Familiarity',
  annoyance: 'Annoyance',
  fearOfUser: 'Wariness',
};

export function defaultRelationship(): Relationship {
  return { trust: 0.25, affection: 0.15, familiarity: 0, annoyance: 0, fearOfUser: 0 };
}

export class RelationshipModel implements Relationship {
  trust: number;
  affection: number;
  familiarity: number;
  annoyance: number;
  fearOfUser: number;

  constructor(
    private traits: Traits,
    r: Relationship = defaultRelationship(),
  ) {
    this.trust = r.trust;
    this.affection = r.affection;
    this.familiarity = r.familiarity;
    this.annoyance = r.annoyance;
    this.fearOfUser = r.fearOfUser;
  }

  setTraits(t: Traits) {
    this.traits = t;
  }

  snapshot(): Relationship {
    const r = (x: number) => Math.round(x * 1000) / 1000;
    return { trust: r(this.trust), affection: r(this.affection), familiarity: r(this.familiarity), annoyance: r(this.annoyance), fearOfUser: r(this.fearOfUser) };
  }

  /** every interaction makes you a bit more familiar */
  private meet(w: number) {
    this.familiarity = clamp(this.familiarity + 0.012 * w * (1 - this.familiarity), 0, 1);
  }

  /** a pleasant interaction from the user */
  positive(w: number) {
    this.meet(w);
    const gate = 0.25 + this.familiarity * 0.75;
    const shyDrag = 1 - this.traits.shy * 0.5; // shy characters warm up slowly
    this.trust = clamp(this.trust + 0.03 * w * gate * shyDrag * (1 - this.trust), 0, 1);
    this.affection = clamp(this.affection + 0.035 * w * gate * (0.7 + this.traits.playful * 0.6) * (1 - this.affection), 0, 1);
    this.annoyance = clamp(this.annoyance - 0.08 * w, 0, 1);
    this.fearOfUser = clamp(this.fearOfUser - 0.03 * w * gate, 0, 1);
  }

  /** an unpleasant interaction from the user; `scary` for rough handling */
  negative(w: number, scary = 0) {
    this.meet(w * 0.5);
    this.annoyance = clamp(this.annoyance + 0.12 * w * (1 - this.annoyance * 0.5), 0, 1);
    // trust is damaged faster than it is built
    // strangers' opinions swing less in both directions; a bond is lost faster than it is built
    const gate = 0.45 + this.familiarity * 0.55;
    this.trust = clamp(this.trust - 0.04 * Math.min(w, 1.2) * gate * (0.6 + this.traits.shy * 0.6), 0, 1);
    this.affection = clamp(this.affection - 0.015 * w, 0, 1);
    this.fearOfUser = clamp(this.fearOfUser + 0.06 * scary * (0.5 + this.traits.shy) * (1 - this.traits.brave * 0.5), 0, 1);
  }

  update(dt: number) {
    // annoyance fades within minutes (faster for calm characters); wariness fades slowly
    this.annoyance *= Math.pow(0.5, dt / (40 + (1 - this.traits.calm) * 60));
    this.fearOfUser *= Math.pow(0.5, dt / 400);
  }

  /** −1..1: how much the character wants to be near you right now */
  willingness(socialNeed: number) {
    return clamp(this.trust * 0.5 + this.affection * 0.7 + socialNeed * 0.4 - this.annoyance * 1.1 - this.fearOfUser * 1.2 - 0.25, -1, 1);
  }
}
