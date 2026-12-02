/**
 * Procedural animation. Each state produces a *target* pose from the rig's
 * own rest pose and proportions; the Animator follows targets with damped
 * springs, which gives smooth transitions, slight overshoot and lag.
 */
import { clamp, lerp, wrapAngle } from './geom';
import { clonePose, legIK, legRoot, type LimbPose, type Pose, type Rig } from './rig';

export type AnimState =
  | 'idle'
  | 'look'
  | 'walk'
  | 'run'
  | 'anticipate'
  | 'jump'
  | 'fall'
  | 'land'
  | 'wave'
  | 'sit'
  | 'crouch'
  | 'celebrate'
  | 'react'
  | 'sleep'
  | 'push'
  | 'cast'
  | 'lift'
  | 'throw'
  | 'fly'
  | 'float'
  | 'shield'
  | 'sneak'
  | 'dash'
  | 'tumble'
  | 'stunned'
  | 'hurtHead'
  | 'hurtBody'
  | 'hurtLeg'
  | 'sulk'
  | 'cower'
  | 'sad'
  | 'pet'
  | 'laugh'
  | 'beckon'
  | 'eat'
  | 'struggle'
  | 'carried';

/** body-language modifiers coming from the emotional state */
export interface Mood {
  lean: number;
  head: number;
  crouch: number;
  bounce: number;
  armsIn: number;
  limp: number;
}

const STANDING: AnimState[] = ['idle', 'look', 'wave', 'react', 'beckon', 'pet', 'sulk', 'cast', 'land'];
const NO_MOOD: AnimState[] = ['sleep', 'struggle', 'carried', 'fly', 'float', 'tumble', 'fall', 'jump', 'stunned', 'hurtHead', 'hurtBody', 'hurtLeg', 'cower'];

export interface AnimCtx {
  vx: number; // horizontal speed (px/s, abs)
  grounded: boolean;
  vy: number;
  look: number; // head tilt toward a point of interest
  energy: number; // 0..1
  mood?: Mood;
}

const N = 13;

function toArr(p: Pose, out: Float32Array) {
  out[0] = p.x;
  out[1] = p.y;
  out[2] = p.rot;
  out[3] = p.lean;
  out[4] = p.head;
  out[5] = p.armL.a;
  out[6] = p.armL.b;
  out[7] = p.armR.a;
  out[8] = p.armR.b;
  out[9] = p.legL.a;
  out[10] = p.legL.b;
  out[11] = p.legR.a;
  out[12] = p.legR.b;
}

function fromArr(a: Float32Array): Pose {
  return {
    x: a[0],
    y: a[1],
    rot: a[2],
    lean: a[3],
    head: a[4],
    armL: { a: a[5], b: a[6] },
    armR: { a: a[7], b: a[8] },
    legL: { a: a[9], b: a[10] },
    legR: { a: a[11], b: a[12] },
  };
}

const mixLimb = (a: LimbPose, b: LimbPose, t: number): LimbPose => ({ a: a.a + wrapAngle(b.a - a.a) * t, b: a.b + wrapAngle(b.b - a.b) * t });

export class Animator {
  state: AnimState = 'idle';
  t = 0;
  phase = 0;
  private cur = new Float32Array(N);
  private vel = new Float32Array(N);
  private tgt = new Float32Array(N);
  squash = 0; // landing squash impulse
  private squashV = 0;
  waveSide: 'L' | 'R' = 'R';

  constructor(private rig: Rig) {
    toArr(rig.restPose, this.cur);
  }

  setRig(rig: Rig) {
    this.rig = rig;
  }

  set(state: AnimState) {
    if (state === this.state) return;
    this.state = state;
    this.t = 0;
  }

  /** add an impulse to the landing squash (e.g. on hitting the ground) */
  impact(v: number) {
    this.squashV += v;
  }

  update(dt: number, ctx: AnimCtx, distDelta: number): Pose {
    this.t += dt;
    const rig = this.rig;
    const stride = rig.legLen * (this.state === 'run' || this.state === 'dash' ? 0.8 : this.state === 'push' || this.state === 'sneak' ? 0.35 : 0.5);
    this.phase += (Math.PI * Math.abs(distDelta)) / Math.max(10, stride);
    this.limp = ctx.mood?.limp ?? 0;
    const target = this.target(ctx, stride);
    if (ctx.mood && !NO_MOOD.includes(this.state)) this.applyMood(target, ctx.mood);
    target.head += ctx.look;
    toArr(target, this.tgt);

    // spring the pose toward the target
    const legsFast = this.state === 'walk' || this.state === 'run' || this.state === 'push' || this.state === 'sneak' || this.state === 'dash';
    for (let i = 0; i < N; i++) {
      const k = i >= 9 ? (legsFast ? 1400 : 380) : i <= 1 ? 320 : this.state === 'react' ? 700 : 240;
      const c = 2 * Math.sqrt(k) * (i >= 9 ? 0.95 : 0.72);
      const diff = i >= 2 ? wrapAngle(this.tgt[i] - this.cur[i]) : this.tgt[i] - this.cur[i];
      this.vel[i] += (diff * k - this.vel[i] * c) * dt;
      this.cur[i] += this.vel[i] * dt;
    }
    // landing squash spring
    this.squashV += (-this.squash * 260 - this.squashV * 18) * dt;
    this.squash += this.squashV * dt;
    const pose = fromArr(this.cur);
    pose.y += clamp(this.squash, -0.2, 0.35) * rig.legLen;
    return pose;
  }

  current(): Pose {
    return fromArr(this.cur);
  }

  private standLegs(p: Pose, spread = 1, liftL = 0, liftR = 0, fwdL = 0, fwdR = 0) {
    const rig = this.rig;
    const g = rig.ground;
    const maxX = rig.legLen * 0.48;
    for (const s of ['L', 'R'] as const) {
      const rest = rig.rest[`foot${s}`];
      const fx = clamp(rest.x * spread, -maxX, maxX) + (s === 'L' ? fwdL : fwdR);
      const fy = g - (s === 'L' ? liftL : liftR);
      p[`leg${s}`] = legIK(rig, s, legRoot(rig, p, s), { x: fx, y: fy });
    }
  }

  private limp = 0;

  private applyMood(p: Pose, m: Mood) {
    const rig = this.rig;
    const t = this.t;
    p.lean += m.lean;
    p.head += m.head;
    if (m.armsIn > 0.05) {
      p.armL = mixLimb(p.armL, { a: 0.55, b: 1.5 }, m.armsIn * 0.55);
      p.armR = mixLimb(p.armR, { a: 0.45, b: 1.6 }, m.armsIn * 0.55);
    }
    if (STANDING.includes(this.state)) {
      p.y += m.crouch * rig.legLen * 0.35 - Math.abs(Math.sin(t * 7)) * m.bounce * rig.legLen * 0.05;
      if (m.crouch > 0.03 || m.bounce > 0.1) this.standLegs(p, 1 + m.crouch * 0.3);
    }
  }

  private gait(p: Pose, stride: number, lift: number) {
    const rig = this.rig;
    const limp = this.limp;
    if (limp > 0.05) p.y += limp * rig.legLen * 0.06 * Math.max(0, Math.sin(this.phase));
    for (const s of ['L', 'R'] as const) {
      const ph = this.phase + (s === 'L' ? 0 : Math.PI);
      const weak = s === 'R' ? 1 - limp * 0.75 : 1;
      const fx = -Math.cos(ph) * stride * 0.5 * (s === 'R' ? 1 - limp * 0.4 : 1) + rig.legLen * 0.04;
      const fy = rig.ground - lift * weak * Math.max(0, Math.sin(ph));
      p[`leg${s}`] = legIK(rig, s, legRoot(rig, p, s), { x: fx, y: fy }, 1);
    }
  }

  private target(ctx: AnimCtx, stride: number): Pose {
    const rig = this.rig;
    const R = rig.restPose;
    const p = clonePose(R);
    const t = this.t;
    const H = rig.height;
    const relaxedArm = (lp: LimbPose, side: number, amt: number): LimbPose => mixLimb(lp, { a: 0.12 * side, b: 0.18 }, amt);
    const tired = 1 - ctx.energy;

    switch (this.state) {
      case 'idle':
      case 'look': {
        const br = Math.sin(t * (2.1 - tired * 0.8));
        p.lean = R.lean * 0.55 + br * 0.018 + tired * 0.08;
        p.y = br * H * 0.006 + tired * rig.legLen * 0.04;
        p.head = Math.sin(t * 0.6) * 0.04 + (this.state === 'look' ? Math.sin(t * 1.6) * 0.35 : 0) + tired * 0.12;
        p.armL = relaxedArm(R.armL, -1, 0.35);
        p.armR = relaxedArm(R.armR, 1, 0.35);
        p.armL.a += br * 0.04;
        p.armR.a -= br * 0.04;
        // occasional weight shift
        const shift = Math.sin(t * 0.45) * rig.legLen * 0.03;
        p.x = shift;
        this.standLegs(p, 1);
        break;
      }
      case 'walk':
      case 'run':
      case 'dash':
      case 'sneak': {
        const run = this.state === 'run' || this.state === 'dash';
        const sneak = this.state === 'sneak';
        const ph = this.phase;
        p.lean = R.lean * 0.2 + (this.state === 'dash' ? 0.55 : run ? 0.26 : sneak ? 0.38 : 0.08);
        p.y = (run ? -Math.abs(Math.sin(ph)) * 0.06 : Math.cos(ph * 2) * 0.018) * rig.legLen + (sneak ? rig.legLen * 0.16 : 0);
        p.head = Math.sin(ph * 2) * 0.03 - (run ? 0.12 : 0);
        const amp = run ? 0.95 : sneak ? 0.25 : 0.5;
        p.armL = { a: Math.cos(ph) * amp + (sneak ? 0.8 : 0), b: run ? 1.5 : sneak ? 1.2 : 0.35 };
        p.armR = { a: -Math.cos(ph) * amp + (sneak ? 0.7 : 0), b: run ? 1.5 : sneak ? 1.2 : 0.35 };
        this.gait(p, stride, rig.legLen * (run ? 0.36 : sneak ? 0.12 : 0.2));
        break;
      }
      case 'push': {
        const ph = this.phase;
        p.lean = 0.55 + Math.sin(ph) * 0.03;
        p.y = rig.legLen * 0.06;
        p.head = -0.25;
        p.armL = { a: 1.45 + Math.sin(ph) * 0.05, b: 0.15 };
        p.armR = { a: 1.4 - Math.sin(ph) * 0.05, b: 0.2 };
        this.gait(p, stride, rig.legLen * 0.12);
        break;
      }
      case 'anticipate':
      case 'crouch': {
        const deep = this.state === 'anticipate' ? 0.32 : 0.28;
        p.y = rig.legLen * deep;
        p.lean = 0.32;
        p.head = -0.2;
        p.armL = { a: this.state === 'anticipate' ? -0.7 : 0.6, b: 0.6 };
        p.armR = { a: this.state === 'anticipate' ? -0.5 : 0.7, b: 0.8 };
        this.standLegs(p, 1.15);
        break;
      }
      case 'jump': {
        p.lean = 0.12;
        p.head = -0.15;
        p.armL = { a: 2.6, b: 0.25 };
        p.armR = { a: 2.3, b: 0.4 };
        p.legL = { a: 0.75, b: 1.3 };
        p.legR = { a: 0.2, b: 0.9 };
        break;
      }
      case 'fall':
      case 'tumble': {
        const f = this.state === 'tumble' ? 1.6 : 1;
        p.lean = -0.1 + Math.sin(t * 5) * 0.08 * f;
        p.head = -0.2;
        p.armL = { a: 2.1 + Math.sin(t * 13) * 0.55 * f, b: 0.5 };
        p.armR = { a: 1.8 + Math.sin(t * 13 + 2) * 0.55 * f, b: 0.6 };
        p.legL = { a: 0.35 + Math.sin(t * 10) * 0.35, b: 0.6 };
        p.legR = { a: -0.1 + Math.sin(t * 10 + 1.5) * 0.35, b: 0.4 };
        break;
      }
      case 'land': {
        p.y = rig.legLen * 0.2;
        p.lean = 0.2;
        p.armL = { a: 0.9, b: 0.4 };
        p.armR = { a: 0.6, b: 0.5 };
        this.standLegs(p, 1.2);
        break;
      }
      case 'wave': {
        const br = Math.sin(t * 2);
        p.lean = R.lean * 0.4 - 0.05;
        p.head = 0.1 + Math.sin(t * 3) * 0.05;
        const waving: LimbPose = { a: 2.55, b: 0.55 + Math.sin(t * 10) * 0.55 };
        const other = relaxedArm(R.armL, -1, 0.6);
        if (this.waveSide === 'R') {
          p.armR = waving;
          p.armL = other;
        } else {
          p.armL = waving;
          p.armR = relaxedArm(R.armR, 1, 0.6);
        }
        p.y = br * H * 0.005;
        this.standLegs(p, 1);
        break;
      }
      case 'sit': {
        const br = Math.sin(t * 1.6);
        p.y = rig.ground - rig.legLen * 0.08;
        p.lean = -0.08 + br * 0.015;
        p.head = Math.sin(t * 0.5) * 0.12;
        p.legL = { a: 1.25, b: 1.55 };
        p.legR = { a: 1.05, b: 1.4 };
        p.armL = { a: 1.0, b: 0.5 };
        p.armR = { a: 0.8, b: 0.6 };
        break;
      }
      case 'sleep': {
        const br = Math.sin(t * 1.1);
        p.rot = -Math.PI / 2;
        p.y = rig.ground - rig.width * 0.25;
        p.lean = 0.05 + br * 0.02;
        p.head = 0.15;
        p.legL = { a: 0.15, b: 0.3 };
        p.legR = { a: 0.05, b: 0.1 };
        p.armL = { a: 0.7, b: 0.9 };
        p.armR = { a: 0.3, b: 0.4 };
        break;
      }
      case 'celebrate': {
        p.lean = -0.08;
        p.head = -0.2 + Math.sin(t * 9) * 0.06;
        p.armL = { a: 2.75 + Math.sin(t * 11) * 0.25, b: 0.15 };
        p.armR = { a: 2.4 - Math.sin(t * 11) * 0.25, b: 0.15 };
        if (ctx.grounded) this.standLegs(p, 1.2);
        else {
          p.legL = { a: 0.6, b: 1.2 };
          p.legR = { a: -0.2, b: 1.1 };
        }
        break;
      }
      case 'react': {
        p.lean = -0.28;
        p.head = -0.3;
        p.y = -H * 0.02;
        p.armL = { a: 2.3, b: 1.0 };
        p.armR = { a: 2.0, b: 1.2 };
        this.standLegs(p, 1.25);
        break;
      }
      case 'cast': {
        const pulse = Math.sin(t * 18) * 0.04;
        p.lean = 0.15;
        p.head = -0.05;
        p.armR = { a: 1.55 + pulse, b: 0.02 };
        p.armL = { a: 1.3 - pulse, b: 0.4 };
        p.y = rig.legLen * 0.05;
        this.standLegs(p, 1.1, 0, 0, rig.legLen * 0.15, -rig.legLen * 0.1);
        break;
      }
      case 'lift': {
        p.lean = -0.05;
        p.head = -0.25;
        p.armL = { a: 2.95, b: 0.15 };
        p.armR = { a: 2.85, b: 0.15 };
        p.y = rig.legLen * 0.05 + Math.sin(t * 3) * rig.legLen * 0.02;
        this.standLegs(p, 1.25);
        break;
      }
      case 'throw': {
        const k = clamp(t / 0.35, 0, 1);
        p.lean = lerp(-0.2, 0.35, k);
        p.armR = { a: lerp(2.9, 1.2, k), b: lerp(0.2, 0.1, k) };
        p.armL = { a: lerp(2.8, 0.9, k), b: 0.2 };
        this.standLegs(p, 1.2, 0, 0, rig.legLen * 0.15, 0);
        break;
      }
      case 'fly': {
        p.lean = 1.15 + Math.sin(t * 3) * 0.05;
        p.head = -0.55;
        p.armR = { a: 2.75, b: 0.05 };
        p.armL = { a: 2.4, b: 0.3 };
        p.legL = { a: -0.55 + Math.sin(t * 6) * 0.08, b: 0.25 };
        p.legR = { a: -0.35 + Math.sin(t * 6 + 1) * 0.08, b: 0.5 };
        break;
      }
      case 'float': {
        p.lean = Math.sin(t * 1.5) * 0.08;
        p.head = -0.15;
        p.armL = { a: -1.35 + Math.sin(t * 2) * 0.15, b: 0.25 };
        p.armR = { a: 1.35 - Math.sin(t * 2) * 0.15, b: 0.25 };
        p.legL = { a: 0.15 + Math.sin(t * 2) * 0.1, b: 0.25 };
        p.legR = { a: -0.1 + Math.sin(t * 2 + 1) * 0.1, b: 0.25 };
        break;
      }
      case 'stunned': {
        p.lean = Math.sin(t * 5) * 0.16;
        p.head = Math.sin(t * 4.3) * 0.3 + 0.15;
        p.x = Math.sin(t * 3) * rig.legLen * 0.05;
        p.y = rig.legLen * 0.08;
        p.armL = { a: -0.3 + Math.sin(t * 5) * 0.3, b: 0.3 };
        p.armR = { a: 0.3 - Math.sin(t * 5) * 0.3, b: 0.3 };
        this.standLegs(p, 1.25);
        break;
      }
      case 'hurtHead': {
        // both hands clutch the head
        p.lean = 0.2;
        p.head = 0.35;
        p.y = rig.legLen * 0.12;
        p.armL = { a: 2.4, b: 2.3 };
        p.armR = { a: 2.2, b: 2.4 };
        this.standLegs(p, 1.15);
        break;
      }
      case 'hurtBody': {
        p.lean = 0.5;
        p.head = 0.25;
        p.y = rig.legLen * 0.16;
        p.armL = { a: 0.9, b: 1.7 };
        p.armR = { a: 0.8, b: 1.8 };
        this.standLegs(p, 1.1);
        break;
      }
      case 'hurtLeg': {
        p.lean = 0.35;
        p.head = 0.3;
        p.y = rig.legLen * 0.06;
        p.armL = { a: 0.5, b: 0.6 };
        p.armR = { a: 0.7, b: 0.4 };
        this.standLegs(p, 1, 0, rig.legLen * 0.28 + Math.abs(Math.sin(t * 9)) * rig.legLen * 0.05);
        break;
      }
      case 'sulk': {
        // arms crossed, head turned down, impatient foot tap
        p.lean = -0.04;
        p.head = 0.18;
        p.armL = { a: 1.05, b: 1.95 };
        p.armR = { a: 0.95, b: 2.05 };
        this.standLegs(p, 0.9, Math.max(0, Math.sin(t * 6)) * rig.legLen * 0.05, 0);
        break;
      }
      case 'cower': {
        const tr = Math.sin(t * 32) * 0.02;
        p.y = rig.legLen * 0.32;
        p.lean = 0.42 + tr;
        p.head = 0.3;
        p.armL = { a: 2.3, b: 1.9 };
        p.armR = { a: 2.1, b: 2.0 };
        this.standLegs(p, 1.2);
        break;
      }
      case 'sad': {
        const br = Math.sin(t * 1.2);
        p.y = rig.ground - rig.legLen * 0.08;
        p.lean = 0.28 + br * 0.015;
        p.head = 0.5;
        p.legL = { a: 1.2, b: 1.6 };
        p.legR = { a: 1.0, b: 1.5 };
        p.armL = { a: 0.9, b: 0.9 };
        p.armR = { a: 0.75, b: 1.0 };
        break;
      }
      case 'pet': {
        p.lean = -0.12 + Math.sin(t * 3) * 0.03;
        p.head = -0.2 + Math.sin(t * 2.5) * 0.08;
        p.armL = relaxedArm(R.armL, -1, 0.7);
        p.armR = relaxedArm(R.armR, 1, 0.7);
        this.standLegs(p, 1);
        break;
      }
      case 'laugh': {
        const b = Math.sin(t * 16);
        p.lean = -0.18 + b * 0.07;
        p.head = -0.28 + b * 0.06;
        p.y = -Math.abs(b) * rig.legLen * 0.05;
        p.armL = { a: 1.0, b: 1.5 };
        p.armR = { a: 0.9, b: 1.6 };
        this.standLegs(p, 1.1);
        break;
      }
      case 'beckon': {
        p.lean = 0.02;
        p.head = -0.12;
        p.armR = { a: 1.45, b: 0.3 + Math.max(0, Math.sin(t * 7)) * 1.3 };
        p.armL = relaxedArm(R.armL, -1, 0.6);
        this.standLegs(p, 1);
        break;
      }
      case 'eat': {
        p.y = rig.legLen * 0.14;
        p.lean = 0.3;
        p.head = 0.15 + Math.sin(t * 12) * 0.1;
        p.armL = { a: 1.6, b: 2.0 };
        p.armR = { a: 1.5, b: 2.1 };
        this.standLegs(p, 1.1);
        break;
      }
      case 'struggle': {
        p.lean = Math.sin(t * 9) * 0.25;
        p.head = Math.sin(t * 7) * 0.2;
        p.armL = { a: 2.0 + Math.sin(t * 14) * 0.7, b: 0.5 };
        p.armR = { a: 1.8 + Math.sin(t * 14 + 2) * 0.7, b: 0.6 };
        p.legL = { a: Math.sin(t * 16) * 0.6, b: 0.6 + Math.sin(t * 16) * 0.3 };
        p.legR = { a: Math.sin(t * 16 + Math.PI) * 0.6, b: 0.6 };
        break;
      }
      case 'carried': {
        p.lean = Math.sin(t * 2) * 0.08;
        p.head = -0.2;
        p.armL = { a: 2.6, b: 0.2 };
        p.armR = { a: 2.4, b: 0.3 };
        p.legL = { a: 0.15 + Math.sin(t * 3) * 0.15, b: 0.2 };
        p.legR = { a: -0.05 + Math.sin(t * 3 + 1) * 0.15, b: 0.3 };
        break;
      }
      case 'shield': {
        p.lean = -0.05;
        p.head = -0.08;
        p.y = rig.legLen * 0.14;
        p.armL = { a: 1.25, b: 1.7 };
        p.armR = { a: 1.15, b: 1.9 };
        this.standLegs(p, 1.3);
        break;
      }
    }
    return p;
  }
}
