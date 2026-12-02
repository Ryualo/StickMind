/**
 * Mind — the character's internal state (Layer 2) and appraisal/learning
 * (Layer 6). Every simulation event passes through `appraise()` exactly once,
 * where it is *interpreted* through personality, current feelings, the
 * relationship with the user and past memories. That single interpretation
 * produces the emotional change, the relationship change, the memory and the
 * episodic record. Decisions (behaviour.ts) then read this state.
 */
import type { Experience, Traits } from '../types';
import type { SimEvent } from '../events';
import type { Simulation } from '../sim';
import { EmotionSystem } from './emotion';
import { PhysicalCondition } from './condition';
import { NeedSystem } from './needs';
import { RelationshipModel } from './relationship';
import { evaluateExpression, faceFor, postureFor, type Expression, type FaceParams, type Posture } from './expression';
import { objContext } from '../memory';
import { clamp } from '../geom';

export class Mind {
  emotions: EmotionSystem;
  body: PhysicalCondition;
  needs: NeedSystem;
  rel: RelationshipModel;
  expression: Expression = { id: 'neutral', intensity: 0.4, secondary: [] };
  face: FaceParams = faceFor(this.expression);
  posture: Posture;
  flags = { surprise: 0, pride: 0, laugh: 0 };
  /** what the character is doing physically (0 sleep … 1 sprinting), set by behaviour */
  activity = 0.4;
  sleeping = false;
  /** set by behaviour while pretending to sleep — pokes are part of the game */
  pretending = false;
  /** perceived danger level 0..1, set by perception */
  danger = 0;
  private pokes: number[] = [];
  private tickles: number[] = [];
  private carry = { t: 0, feel: 0, rough: 0 };
  private time = 0;

  constructor(
    private sim: Simulation,
    traits: Traits,
  ) {
    const p = sim.profile();
    this.emotions = new EmotionSystem(traits, p?.emotions);
    this.body = new PhysicalCondition(traits, p?.body);
    this.needs = new NeedSystem(traits, p?.needs);
    this.rel = new RelationshipModel(traits, p?.relationship);
    this.posture = postureFor(this.emotions.v, this.expression, 0, 0);
    this.emotions.onCross = (id, rising) => sim.bus.emit({ type: 'character.emotion', emotion: id, rising });
  }

  get traits(): Traits {
    return this.sim.profile()!.traits;
  }

  /** time away (seconds since last seen) */
  elapse(seconds: number) {
    this.emotions.elapse(seconds);
    this.needs.elapse(seconds);
    this.rel.update(Math.min(seconds, 3600));
  }

  // ---------------------------------------------------------------- learned attitudes
  private pref(key: string) {
    return this.sim.prefIndex().get(key) ?? 0;
  }
  /** −1.5..1.5: how the character feels about a particular object (and its kind) */
  attitude(key: string, kind: string) {
    return clamp(this.pref(`obj:${key}`) + this.pref(`kind:${kind}`) * 0.5 + this.pref(`interact:${kind}`) * 0.4, -1.5, 1.5);
  }
  /** how familiar an object is (0 = never seen) */
  familiarity(key: string, kind: string) {
    const mems = this.sim.memories();
    let n = 0;
    for (const m of mems) if (m.context.endsWith(`@${key}`)) n += m.count;
    let k = 0;
    for (const m of mems) if (m.context === kind) k += m.count;
    return clamp(n * 0.2 + k * 0.04, 0, 1);
  }
  /** −1..1 how much it wants to be near the user right now */
  get willingness() {
    return this.rel.willingness(this.needs.v.social) + this.emotions.v.happiness * 0.2 - this.emotions.v.anger * 0.5 - this.emotions.v.fear * 0.3;
  }

  // ---------------------------------------------------------------- appraisal
  private remember(event: string, context: string, behaviour: string, valence: number, weight = 1) {
    this.sim.remember({ event, context, behaviour, valence, weight });
  }

  private episode(x: Partial<Experience> & { what: string; valence: number; importance: number }) {
    this.sim.episode({
      byUser: false,
      outcome: x.valence > 0.15 ? 'positive' : x.valence < -0.15 ? 'negative' : 'neutral',
      feeling: this.feelingNow(),
      ...x,
    } as Omit<Experience, 'id' | 'characterId' | 't'>);
  }

  /** the strongest feeling right now, relative to its resting level */
  feelingNow(): string {
    const v = this.emotions.v;
    const c: [string, number][] = [
      ['annoyed', v.anger],
      ['scared', v.fear],
      ['sad', v.sadness],
      ['happy', v.happiness - 0.3],
      ['excited', v.excitement - 0.1],
      ['frustrated', v.frustration],
      ['curious', v.curiosity - 0.3],
      ['hurt', this.body.pain],
    ];
    c.sort((a, b) => b[1] - a[1]);
    return c[0][1] > 0.15 ? c[0][0] : 'calm';
  }

  appraise(e: SimEvent) {
    const T = this.traits;
    const E = this.emotions;
    const R = this.rel;
    const v = E.v;
    switch (e.type) {
      // -------------------------------------------------- user
      case 'user.tapped': {
        if (this.sleeping) return;
        if (this.willingness > 0) {
          E.feel('happiness', 0.04);
          R.positive(0.25);
          this.needs.satisfy('social', 0.04);
        } else E.feel('anger', 0.03);
        return;
      }
      case 'user.poked': {
        this.pokes = this.pokes.filter((t) => this.time - t < 20);
        this.pokes.push(this.time);
        const n = this.pokes.length;
        if (this.pretending) {
          // the poke was what it was waiting for
          this.flags.laugh = 1.2;
          E.feel('excitement', 0.2);
          E.feel('happiness', 0.1);
          R.positive(0.3);
          return;
        }
        if (this.sleeping && n < 3) {
          E.feel('anger', 0.04);
          return;
        }
        const tolerance = T.playful * 0.5 + R.affection * 0.7 + T.calm * 0.35 + R.trust * 0.2;
        this.flags.surprise = 0.8;
        if (n === 1) E.feel('fear', 0.12 * (1 - T.brave * 0.6));
        if (n <= 2 && T.playful > 0.5 && R.annoyance < 0.3) E.feel('happiness', 0.04);
        E.feel('anger', 0.045 * n * clamp(1.25 - tolerance * 0.6, 0.35, 1.3) * e.strength);
        if (n >= 4) E.feel('frustration', 0.05);
        R.negative(0.25 + n * 0.12, 0.15 * e.strength);
        const valence = n <= 2 && T.playful > 0.55 ? 0.05 : -0.25 - n * 0.08;
        this.remember('user_poked', 'cursor', 'user:poke', valence, 0.6);
        E.hurtful(n > 3 ? 0.05 : 0);
        if (n === 1 || n === 4 || n === 8) this.episode({ what: 'user.poked', byUser: true, valence, importance: clamp(0.15 + n * 0.08, 0, 0.8) });
        return;
      }
      case 'user.praised': {
        if (v.anger > 0.6) {
          // still cross — praise only takes the edge off
          E.ease('anger', 0.12);
          R.positive(0.3);
          return;
        }
        E.feel('happiness', 0.24);
        E.feel('excitement', 0.12);
        E.ease('sadness', 0.1);
        E.ease('frustration', 0.15);
        this.flags.pride = 2.5;
        R.positive(1.1);
        this.needs.satisfy('social', 0.25);
        const last = this.sim.brain?.recentAction(8);
        if (last) this.remember('praised', last.ctx, last.key, 1);
        this.episode({ what: 'user.praised', byUser: true, valence: 0.8, importance: 0.35, objKind: last?.ctx });
        return;
      }
      case 'user.scolded': {
        const last = this.sim.brain?.recentAction(8);
        if (last) this.remember('praised', last.ctx, last.key, -0.8); // learn not to repeat it
        this.remember('user_scolded', 'user', 'user:scold', -0.6, 0.7);
        if (R.affection > 0.35) {
          E.hurtful(0.35);
          E.feel('sadness', 0.12);
        }
        E.feel('anger', 0.08 + T.mischievous * 0.12 + R.annoyance * 0.15);
        E.feel('fear', 0.12 * T.shy);
        E.ease('happiness', 0.15);
        R.negative(0.6, 0.3);
        this.episode({ what: 'user.scolded', byUser: true, valence: -0.6, importance: 0.45, objKind: last?.ctx });
        return;
      }
      case 'user.petted': {
        if (R.annoyance > 0.45 || R.fearOfUser > 0.45 || v.anger > 0.6) {
          E.feel(R.fearOfUser > R.annoyance ? 'fear' : 'anger', 0.06);
          R.negative(0.15);
          this.remember('user_petted', 'user', 'user:pet', -0.2, 0.4);
          return;
        }
        E.feel('happiness', 0.1);
        E.ease('anger', 0.1);
        E.ease('fear', 0.12);
        E.ease('sadness', 0.06);
        E.ease('frustration', 0.08);
        R.positive(0.55);
        this.needs.satisfy('social', 0.12);
        this.remember('user_petted', 'user', 'user:pet', 0.7, 0.5);
        return;
      }
      case 'user.tickled': {
        this.tickles = this.tickles.filter((t) => this.time - t < 12);
        this.tickles.push(this.time);
        const tooMuch = this.tickles.length > 7;
        const likes = T.playful * 0.8 + R.trust * 0.5 + R.affection * 0.4 - R.annoyance - T.shy * 0.3 > 0.45 && !tooMuch && v.anger < 0.5;
        if (likes) {
          this.flags.laugh = 1.5;
          E.feel('happiness', 0.1);
          E.feel('excitement', 0.14);
          R.positive(0.4);
          this.needs.satisfy('fun', 0.1);
          this.remember('user_tickled', 'user', 'user:tickle', 0.7, 0.4);
        } else {
          E.feel('anger', 0.1);
          E.feel('frustration', 0.05);
          R.negative(0.35);
          this.remember('user_tickled', 'user', 'user:tickle', -0.5, 0.4);
        }
        return;
      }
      case 'user.called':
        if (v.anger > 0.5) R.annoyance = clamp(R.annoyance + 0.03, 0, 1);
        return;
      case 'user.grabbed': {
        this.carry = { t: 0, feel: 0, rough: 0 };
        this.flags.surprise = 0.6;
        E.feel('fear', 0.12 * (1 - R.trust) * (1 - T.brave * 0.5));
        if (R.trust > 0.4) E.feel('excitement', T.playful * 0.1);
        return;
      }
      case 'user.dragged': {
        this.carry.t += 0.5;
        this.carry.rough = Math.max(this.carry.rough, e.roughness);
        const enjoys = T.playful * 0.6 + R.trust * 0.6 + T.brave * 0.2 - e.roughness * 0.8 - R.annoyance > 0.45;
        if (enjoys) {
          E.feel('excitement', 0.05);
          E.feel('happiness', 0.03);
          this.carry.feel += 0.1;
        } else {
          E.feel('anger', 0.04 * (0.5 + e.roughness));
          E.feel('fear', 0.04 * e.roughness * (1 - T.brave * 0.5));
          this.carry.feel -= 0.1 + e.roughness * 0.1;
        }
        return;
      }
      case 'user.held': {
        if (R.affection > 0.45 && v.anger < 0.4) {
          E.ease('fear', 0.05);
          E.feel('happiness', 0.03);
          this.carry.feel += 0.05;
        } else {
          E.feel('frustration', 0.05);
          this.carry.feel -= 0.05;
        }
        return;
      }
      case 'user.released': {
        if (e.thrown) {
          const thrill = T.playful * 0.5 + T.brave * 0.5 + R.trust * 0.3 - 0.75;
          if (thrill > 0) {
            E.feel('excitement', 0.25);
            this.carry.feel += 0.3;
          } else {
            E.feel('fear', 0.25 * (1 - T.brave * 0.5));
            E.feel('anger', 0.12);
            R.negative(0.8, 0.8);
            this.carry.feel -= 0.5;
          }
          this.remember('user_thrown', 'user', 'user:carry', thrill > 0 ? 0.3 : -0.7, 0.8);
          this.episode({ what: 'user.thrown', byUser: true, valence: thrill > 0 ? 0.4 : -0.7, importance: 0.55 });
        }
        const feel = clamp(this.carry.feel, -1, 1);
        if (this.carry.t > 0.4 || e.thrown) {
          if (feel > 0.1) R.positive(0.4);
          else if (feel < -0.1) R.negative(0.5, this.carry.rough);
          this.remember('user_dragged', 'user', 'user:carry', feel, 0.6);
          if (!e.thrown && Math.abs(feel) > 0.3) this.episode({ what: 'user.dragged', byUser: true, valence: feel, importance: 0.3 });
        }
        return;
      }
      case 'user.returned': {
        const glad = R.affection * 0.5 + this.needs.v.social * 0.3 + R.trust * 0.2 - R.annoyance - R.fearOfUser;
        if (glad > 0.1) {
          E.feel('happiness', 0.15 + glad * 0.3);
          E.feel('excitement', 0.15 + glad * 0.2);
          E.ease('sadness', 0.2);
        }
        this.episode({ what: 'user.returned', byUser: true, valence: clamp(glad, -1, 1), importance: 0.25 });
        return;
      }
      // -------------------------------------------------- body
      case 'character.hurt': {
        const p = e.pain;
        const aversion = e.obj && e.objKind ? Math.max(0, -this.attitude(e.obj, e.objKind)) : 0;
        E.feel('fear', p * (0.55 + aversion * 0.3));
        E.feel('anger', p * 0.25 * (T.brave + T.chaotic));
        E.ease('happiness', p * 0.25);
        E.ease('excitement', p * 0.4);
        E.hurtful(p * 0.5);
        if (e.byUser) R.negative(p * 2, p * 2.5);
        if (e.self) this.remember('own_blast', 'blast', 'ability:energyBlast', -0.7);
        else if (e.obj && e.objKind) {
          this.remember('hurt_by', objContext(e.objKind, e.obj), `obj:${e.obj}`, -0.9, 1 + p * 4);
          this.remember('hurt_by', e.objKind, `kind:${e.objKind}`, -0.5, 0.6 + p);
        } else if (e.source === 'fall') this.remember('fell', 'edge', 'do:climb', -0.4);
        else if (e.source === 'heat') this.remember('burned', 'self', 'material:fire', -0.8);
        if (p > 0.15) this.episode({ what: 'character.hurt', obj: e.obj, objKind: e.objKind ?? e.source, byUser: !!e.byUser, valence: -p, importance: clamp(p + e.damage / 40, 0.2, 1) });
        return;
      }
      case 'character.stunned':
        this.flags.surprise = Math.max(this.flags.surprise, e.duration);
        return;
      case 'character.slipped':
        this.flags.surprise = 0.8;
        E.feel('frustration', 0.08);
        this.remember('slipped', 'ice', 'material:ice', -0.4, 0.6);
        return;
      case 'character.used_ability':
        E.feel('excitement', 0.14 * (0.6 + T.energetic));
        E.feel('happiness', 0.04);
        this.needs.satisfy('mastery', 0.3);
        return;
      case 'character.ability_failed':
        E.feel('frustration', 0.22);
        this.remember('ability_failed', e.ability, `ability:${e.ability}`, -0.4, 0.6);
        return;
      case 'character.discovered_object':
        E.feel('curiosity', 0.22);
        E.feel('excitement', 0.08);
        this.needs.satisfy('novelty', 0.2);
        this.episode({ what: 'character.discovered_object', obj: e.obj, objKind: e.kind, material: e.material, valence: 0.3, importance: 0.25 });
        return;
      case 'character.ate':
        E.feel('happiness', 0.22);
        this.needs.satisfy('hunger', 0.8);
        this.body.stamina = clamp(this.body.stamina + 0.35, 0, 1);
        this.remember('ate', 'snack', 'kind:treat', 0.8, 0.8);
        if (e.byUser) {
          R.positive(1);
          this.remember('user_gift', 'treat', 'user:gift', 0.8, 0.6);
        }
        this.episode({ what: 'character.ate', obj: e.obj, objKind: 'treat', byUser: e.byUser, valence: 0.6, importance: e.byUser ? 0.4 : 0.2 });
        return;
      case 'character.action': {
        // Layer 6: learn from the outcome of what it chose to do
        const kind = e.objKind;
        if (e.success) {
          E.ease('frustration', 0.1);
          E.feel('happiness', 0.03);
          if (e.action === 'play' && kind && e.obj) {
            E.feel('happiness', 0.08);
            E.feel('excitement', 0.08);
            this.needs.satisfy('fun', 0.3);
            this.remember('played_with', objContext(kind, e.obj), `obj:${e.obj}`, 0.7);
            this.remember('played_with', kind, `kind:${kind}`, 0.5, 0.6);
            if (this.sim.memoryCount('played_with', objContext(kind, e.obj)) === 3)
              this.episode({ what: 'play', obj: e.obj, objKind: kind, valence: 0.7, importance: 0.5, followUp: `it became its favourite ${kind}` });
          }
          if (e.action === 'investigate' && kind) this.needs.satisfy('novelty', 0.2);
          if (e.action === 'explore') this.needs.satisfy('novelty', 0.15);
          if (e.action === 'approachUser' || e.action === 'invite') this.needs.satisfy('social', 0.15);
        } else {
          E.feel('frustration', 0.12 + T.energetic * 0.08);
        }
        return;
      }
      // -------------------------------------------------- world
      case 'object.drawn':
        E.feel('curiosity', 0.15);
        this.needs.satisfy('novelty', 0.1);
        return;
      case 'object.ignited': {
        if (e.byCharacter) {
          E.feel('curiosity', 0.15);
          if (T.chaotic + T.mischievous > T.calm + T.shy) E.feel('excitement', 0.2);
          else E.feel('fear', 0.12);
          this.episode({ what: 'object.ignited', obj: e.obj, objKind: e.kind, material: e.material, valence: 0, importance: 0.45 });
        } else E.feel('fear', 0.08 * (1 - T.brave));
        return;
      }
      case 'object.destroyed': {
        this.flags.surprise = 1;
        const fav = this.attitude(e.obj, e.kind);
        if (e.byCharacter) {
          // the same event means different things to different characters
          const delight = T.chaotic * 0.6 + T.mischievous * 0.5 + T.brave * 0.2;
          const remorse = T.calm * 0.5 + T.shy * 0.4 + Math.max(0, fav) * 0.5;
          const fire = e.cause === 'fire';
          if (delight > remorse) {
            E.feel('excitement', 0.3);
            E.feel('happiness', 0.08);
            this.flags.pride = 2;
            this.remember('destroyed', e.kind, fire ? 'ability:fire' : 'do:break', 0.5);
            if (fire) this.remember('burned', 'object', 'ability:fire', 0.5);
          } else {
            E.feel('fear', 0.18);
            E.hurtful(0.4);
            E.feel('sadness', 0.08);
            this.remember('destroyed', e.kind, fire ? 'ability:fire' : 'do:break', -0.6);
            if (fire) this.remember('burned', 'object', 'ability:fire', -0.7);
          }
          this.episode({ what: 'object.destroyed', obj: e.obj, objKind: e.kind, material: e.material, valence: delight > remorse ? 0.4 : -0.5, importance: 0.7 });
        } else if (fav > 0.4) {
          E.hurtful(0.6);
          E.feel('sadness', 0.15);
          if (e.byUser) {
            E.feel('anger', 0.2);
            R.negative(0.8);
          }
          this.episode({ what: 'object.destroyed', obj: e.obj, objKind: e.kind, material: e.material, byUser: e.byUser, valence: -0.7, importance: 0.75, followUp: 'it lost its favourite toy' });
        } else E.feel('curiosity', 0.12);
        return;
      }
      case 'object.taken': {
        E.feel('frustration', 0.3);
        E.feel('anger', 0.12 + (1 - T.calm) * 0.12 + T.mischievous * 0.08);
        R.negative(0.4);
        this.remember('toy_taken', e.kind, 'user:take', -0.6, 0.8);
        this.episode({ what: 'object.taken', obj: e.obj, objKind: e.kind, byUser: true, valence: -0.5, importance: 0.45 });
        return;
      }
      case 'object.given': {
        const att = this.attitude(e.obj, e.kind);
        if (att < -0.4) {
          E.feel('fear', 0.15);
          this.remember('user_gift', e.kind, 'user:gift', -0.3, 0.5);
        } else {
          E.feel('happiness', 0.12 + Math.max(0, att) * 0.15);
          E.feel('curiosity', 0.1);
          R.positive(0.8);
          this.remember('user_gift', e.kind, 'user:gift', 0.6, 0.6);
        }
        this.episode({ what: 'object.given', obj: e.obj, objKind: e.kind, material: e.material, byUser: true, valence: att < -0.4 ? -0.3 : 0.5, importance: 0.35 });
        return;
      }
    }
  }

  // ---------------------------------------------------------------- update
  update(dt: number) {
    this.time += dt;
    for (const k of ['surprise', 'pride', 'laugh'] as const) this.flags[k] = Math.max(0, this.flags[k] - dt);
    const B = this.body;
    B.update(dt, this.activity);
    this.needs.update(dt, B.fatigue, this.danger, !!this.sim.profile()?.abilities.some((a) => a.discovered));
    this.emotions.update(dt, this.needs.v.social, Math.max(B.pain * 0.6, (100 - B.health) / 100));
    this.rel.update(dt);
    // lingering pain keeps it on edge; being near danger keeps fear up
    if (B.pain > 0.45) this.emotions.feel('fear', dt * 0.03);
    if (this.danger > 0.4) this.emotions.feel('fear', dt * 0.1 * this.danger);
    if (this.needs.v.fun > 0.85 && this.needs.v.novelty > 0.8) this.emotions.feel('frustration', dt * 0.004); // restless boredom

    const cur = this.sim.cursor;
    const near = cur.active && this.sim.creature ? Math.max(0, 1 - Math.hypot(cur.x - this.sim.creature.center().x, cur.y - this.sim.creature.center().y) / 300) : 0;
    this.expression = evaluateExpression({
      e: this.emotions.v,
      pain: B.pain,
      stamina: B.stamina,
      fatigue: B.fatigue,
      stunned: B.stunned,
      sleeping: this.sleeping,
      wariness: (this.rel.fearOfUser + this.rel.annoyance * 0.5) * near,
      mischief: this.traits.mischievous * this.emotions.v.excitement * 1.1,
      flags: this.flags,
    });
    this.face = faceFor(this.expression);
    this.posture = postureFor(this.emotions.v, this.expression, B.limp, B.fatigue);
  }
}
