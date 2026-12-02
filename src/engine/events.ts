/**
 * Simulation event bus. Subsystems never call each other to "apply" a
 * consequence; they emit what happened, and the single owner of each
 * consequence reacts:
 *   - physical damage → PhysicalCondition (character) / Environment (objects)
 *   - feelings, relationship, memory → Mind.appraise (exactly once per event)
 */
import type { AbilityId } from './types';
import type { BodyArea } from './mind/condition';

export type SimEvent =
  // ---- character
  | { type: 'character.hurt'; pain: number; damage: number; area: BodyArea; source: string; obj?: string; objKind?: string; byUser?: boolean; self?: boolean }
  | { type: 'character.stunned'; duration: number }
  | { type: 'character.recovered' }
  | { type: 'character.slipped' }
  | { type: 'character.used_ability'; ability: AbilityId; target?: string }
  | { type: 'character.ability_failed'; ability: AbilityId; reason: string }
  | { type: 'character.discovered_object'; obj: string; kind: string; material: string }
  | { type: 'character.emotion'; emotion: string; rising: boolean } // threshold crossings (angered, happy, frightened…)
  | { type: 'character.action'; action: string; success: boolean; obj?: string; objKind?: string }
  | { type: 'character.ate'; obj: string; byUser: boolean }
  // ---- objects / environment
  | { type: 'object.drawn'; obj: string; kind: string; material: string }
  | { type: 'object.ignited'; obj: string; kind: string; material: string; byCharacter: boolean }
  | { type: 'object.extinguished'; obj: string }
  | { type: 'object.frozen'; obj: string; byCharacter: boolean }
  | { type: 'object.thawed'; obj: string }
  | { type: 'object.damaged'; obj: string; kind: string; amount: number; cause: string }
  | { type: 'object.destroyed'; obj: string; kind: string; material: string; cause: string; byCharacter: boolean; byUser: boolean; x: number; y: number }
  | { type: 'object.taken'; obj: string; kind: string } // user grabbed something the character was using
  | { type: 'object.given'; obj: string; kind: string; material: string }
  // ---- user
  | { type: 'user.tapped' }
  | { type: 'user.poked'; strength: number }
  | { type: 'user.praised' }
  | { type: 'user.scolded' }
  | { type: 'user.petted' }
  | { type: 'user.tickled' }
  | { type: 'user.called' }
  | { type: 'user.grabbed' }
  | { type: 'user.dragged'; roughness: number } // 0 gentle .. 1 shaking
  | { type: 'user.held'; seconds: number }
  | { type: 'user.released'; thrown: boolean; speed: number }
  | { type: 'user.returned'; away: number }
  | { type: 'user.cursor_near' };

export type SimEventType = SimEvent['type'];
type Handler<T extends SimEventType> = (e: Extract<SimEvent, { type: T }>) => void;

export class EventBus {
  private map = new Map<string, ((e: SimEvent) => void)[]>();
  private depth = 0;
  /** recent history (for tests and the inspector) */
  log: { t: number; e: SimEvent }[] = [];
  now = () => 0;

  on<T extends SimEventType>(type: T, fn: Handler<T>): () => void;
  on(type: '*', fn: (e: SimEvent) => void): () => void;
  on(type: string, fn: (e: never) => void) {
    const list = this.map.get(type) ?? [];
    list.push(fn as (e: SimEvent) => void);
    this.map.set(type, list);
    return () => this.map.set(type, (this.map.get(type) ?? []).filter((f) => f !== fn));
  }

  emit(e: SimEvent) {
    // guard against runaway event cascades
    if (this.depth > 8) return;
    this.depth++;
    this.log.push({ t: this.now(), e });
    if (this.log.length > 200) this.log.splice(0, this.log.length - 200);
    try {
      for (const fn of this.map.get(e.type) ?? []) fn(e);
      for (const fn of this.map.get('*') ?? []) fn(e);
    } finally {
      this.depth--;
    }
  }

  count(type: SimEventType) {
    return this.log.filter((l) => l.e.type === type).length;
  }
}
