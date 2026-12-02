import Matter from 'matter-js';
import type { Vec } from './types';
import { Animator, type AnimState, type Mood } from './animation';
import type { FaceParams } from './mind/expression';
import { drawRig, poseRig, type Rig } from './rig';
import { CAT, FLOOR_Y, SCENE_W, oneWay, type PhysicsWorld, type Prop } from './physics';
import { clamp, lerp } from './geom';

const { Bodies, Body, Composite } = Matter;

const STEP = 1000 / 60;
const G = 1.7 * 0.001 * STEP * STEP; // px / step²

export class Creature {
  rig: Rig;
  anim: Animator;
  body: Matter.Body;
  facing: 1 | -1 = 1;
  facingVis = 1;
  grounded = false;
  groundBody: Matter.Body | null = null;
  airTime = 0;
  maxFallVy = 0;
  desiredVx = 0; // px/s
  speedMul = 1;
  flying = false;
  flyTarget: Vec | null = null;
  floatUp = 0; // gravity ability lift
  alpha = 1;
  targetAlpha = 1;
  glow = 0;
  /** animation forced by the current behaviour (null = locomotion decides) */
  actionAnim: AnimState | null = null;
  forceAnim: AnimState | null = null; // even while moving
  lookTarget: Vec | null = null;
  lookTimer = 0;
  energy = 1;
  carrying: Prop | null = null;
  pushing = false;
  ghosts: { x: number; y: number; life: number }[] = [];
  private pendingJump: { t: number; vx: number; vy: number } | null = null;
  private landTimer = 0;
  private lastX = 0;
  worldHip: Vec = { x: 0, y: 0 };
  distance = 0;
  onLand?: (fallSpeed: number) => void;
  onSlip?: () => void;
  /** set every frame by the simulation from the Mind */
  mood: Mood | null = null;
  faceParams: FaceParams | null = null;
  showFace = true;
  heldByUser = false;
  private blinkT = 3;
  private slipCooldown = 0;

  constructor(
    rig: Rig,
    private physics: PhysicsWorld,
    hip: Vec,
  ) {
    this.rig = rig;
    this.anim = new Animator(rig);
    this.body = this.makeBody(hip);
    this.lastX = this.body.position.x;
  }

  get w() {
    return this.rig.width;
  }
  get h() {
    return this.rig.height;
  }
  /** body centre offset from the hip (canonical y) */
  private get mid() {
    return (this.rig.top + this.rig.ground) / 2;
  }

  private makeBody(hip: Vec) {
    const w = this.rig.width,
      h = this.rig.height;
    const x = clamp(hip.x, w, SCENE_W - w);
    const y = Math.min(hip.y + this.mid, FLOOR_Y - h / 2 - 1);
    const b = Bodies.rectangle(x, y, w, h, {
      label: 'character',
      inertia: Infinity,
      friction: 0,
      frictionStatic: 0,
      frictionAir: 0.012,
      restitution: 0,
      density: 0.0016,
      chamfer: { radius: [w * 0.3, w * 0.3, w * 0.45, w * 0.45] },
      collisionFilter: { category: CAT.CHAR, mask: CAT.PROP | CAT.TERRAIN | CAT.PLATFORM | CAT.WORLD },
    });
    Composite.add(this.physics.engine.world, b);
    oneWay.body = b;
    return b;
  }

  setRig(rig: Rig) {
    const hip = this.hip();
    Composite.remove(this.physics.engine.world, this.body);
    this.rig = rig;
    this.anim.setRig(rig);
    this.body = this.makeBody(hip);
  }

  destroy() {
    Composite.remove(this.physics.engine.world, this.body);
    if (oneWay.body === this.body) oneWay.body = null;
  }

  hip(): Vec {
    return { x: this.body.position.x, y: this.body.position.y - this.mid };
  }
  feetY() {
    return this.body.position.y + this.h / 2;
  }
  headPos(): Vec {
    return this.rig.joints.head;
  }
  center(): Vec {
    return { x: this.body.position.x, y: this.body.position.y };
  }
  get vx() {
    return this.body.velocity.x * 60;
  }
  get vy() {
    return this.body.velocity.y * 60;
  }

  /** maximum height reachable with a normal jump */
  jumpReach() {
    return clamp(this.h * 0.75, 70, 200);
  }

  face(dir: number) {
    if (dir > 0.01) this.facing = 1;
    else if (dir < -0.01) this.facing = -1;
  }

  lookAt(p: Vec | null, dur = 1.2) {
    this.lookTarget = p;
    this.lookTimer = p ? dur : 0;
  }

  stop() {
    this.desiredVx = 0;
  }

  /** walk/run toward x. Returns remaining distance. */
  moveToward(x: number, speed: number, arrive = 14) {
    const dx = x - this.body.position.x;
    if (Math.abs(dx) < arrive) {
      this.desiredVx = 0;
      return Math.abs(dx);
    }
    const s = Math.min(speed, Math.abs(dx) * 4 + 30);
    this.desiredVx = Math.sign(dx) * s;
    this.face(dx);
    return Math.abs(dx);
  }

  canJump() {
    return this.grounded && !this.pendingJump && !this.flying;
  }

  /** Jump to reach a height (px) with horizontal speed (px/s). */
  jump(height: number, vx = this.desiredVx) {
    if (!this.canJump()) return false;
    const vy = -Math.sqrt(2 * G * Math.max(20, height));
    this.pendingJump = { t: 0.11, vx: vx / 60, vy };
    this.anim.set('anticipate');
    return true;
  }

  /** Is the path ahead blocked? Returns obstacle height above feet (0 = clear, Infinity = wall). */
  probeAhead(dir: number): { height: number; prop: Prop | null } {
    const x = this.body.position.x + dir * (this.w / 2 + 10);
    const feet = this.feetY();
    const hitLow = this.physics.solidAt({ x, y: feet - 6 }, this.body) ?? this.physics.solidAt({ x, y: feet - this.h * 0.35 }, this.body);
    if (!hitLow) return { height: 0, prop: null };
    const prop = this.physics.propOfBody(hitLow) ?? null;
    if (prop && prop.kind === 'platform') {
      // platforms are one-way from below; only block if we are under them
      if (hitLow.bounds.min.y < feet - this.h * 0.5) return { height: 0, prop: null };
    }
    for (let up = 12; up < 420; up += 10) {
      if (!this.physics.solidAt({ x, y: feet - up }, this.body) && !this.physics.solidAt({ x: x + dir * 12, y: feet - up }, this.body)) {
        return { height: up, prop };
      }
    }
    return { height: Infinity, prop };
  }

  /** Is there ground ahead (avoid walking off big drops when cautious)? */
  dropAhead(dir: number): number {
    const x = this.body.position.x + dir * (this.w / 2 + 16);
    const feet = this.feetY();
    for (let d = 4; d < 400; d += 12) if (this.physics.solidAt({ x, y: feet + d }, this.body)) return d;
    return 400;
  }

  /** standing on ice or on something frozen? */
  onIce() {
    const g = this.groundBody;
    if (!g) return false;
    const p = this.physics.propOfBody(g);
    return !!p && (p.material === 'ice' || p.frozen > 0);
  }

  private checkGround() {
    const feet = this.feetY() + 3;
    const xs = [this.body.position.x - this.w * 0.32, this.body.position.x, this.body.position.x + this.w * 0.32];
    let hit: Matter.Body | null = null;
    for (const x of xs) {
      hit = this.physics.solidAt({ x, y: feet }, this.body) ?? this.physics.solidAt({ x, y: feet + 3 }, this.body);
      if (hit) break;
    }
    this.groundBody = hit;
    return !!hit && this.body.velocity.y > -1.2;
  }

  /** Fixed-step physics control (called before each engine step). */
  preStep() {
    const b = this.body;

    if (this.carrying && this.carrying.bodies[0]) {
      const pb = this.carrying.bodies[0];
      const hj = this.rig.joints;
      const hx = (hj.handL.x + hj.handR.x) / 2;
      const hy = Math.min(hj.handL.y, hj.handR.y);
      Body.setPosition(pb, { x: hx, y: hy - (pb.bounds.max.y - pb.bounds.min.y) / 2 });
      Body.setVelocity(pb, { x: 0, y: 0 });
      Body.setAngularVelocity(pb, 0);
    }

    if (this.flying && this.flyTarget) {
      const dx = this.flyTarget.x - b.position.x;
      const dy = this.flyTarget.y - b.position.y;
      const d = Math.hypot(dx, dy) || 1;
      const sp = Math.min(6.5, d * 0.08 + 0.6);
      Body.setVelocity(b, { x: lerp(b.velocity.x, (dx / d) * sp, 0.12), y: lerp(b.velocity.y, (dy / d) * sp - G, 0.12) });
      this.face(dx);
      return;
    }
    if (this.floatUp > 0) {
      Body.setVelocity(b, { x: b.velocity.x * 0.95, y: lerp(b.velocity.y, -0.6, 0.1) });
    }

    if (this.pendingJump) return;
    const target = (this.desiredVx * this.speedMul) / 60;
    const icy = this.onIce();
    const accel = this.grounded ? (icy ? 0.035 : 0.28) : 0.06;
    let vx = lerp(b.velocity.x, target, accel);
    if (this.grounded && Math.abs(target) < 0.01 && Math.abs(vx) < 0.05) vx = 0;
    Body.setVelocity(b, { x: vx, y: b.velocity.y });
  }

  update(dt: number) {
    const b = this.body;
    const wasGrounded = this.grounded;
    this.grounded = this.checkGround();

    if (this.pendingJump) {
      this.pendingJump.t -= dt;
      if (this.pendingJump.t <= 0) {
        Body.setVelocity(b, { x: this.pendingJump.vx, y: this.pendingJump.vy });
        this.pendingJump = null;
        this.grounded = false;
        this.anim.set('jump');
      }
    }

    // running hard on ice and changing direction → slip
    this.slipCooldown -= dt;
    if (this.grounded && this.onIce() && Math.abs(b.velocity.x) > 3 && Math.sign(this.desiredVx) !== Math.sign(b.velocity.x) && this.slipCooldown <= 0) {
      this.slipCooldown = 3;
      this.landTimer = 0.4;
      this.onSlip?.();
    }

    if (!this.grounded) {
      this.airTime += dt;
      this.maxFallVy = Math.max(this.maxFallVy, b.velocity.y);
    } else {
      if (!wasGrounded && this.airTime > 0.18) {
        const impact = this.maxFallVy;
        this.anim.impact(clamp(impact * 0.06, 0.05, 1.2));
        if (impact > 5) this.landTimer = 0.16;
        this.onLand?.(impact);
      }
      this.airTime = 0;
      this.maxFallVy = 0;
    }

    const moving = Math.abs(this.vx);
    const act = this.actionAnim;

    // animation state
    let state: AnimState;
    if (this.heldByUser) state = this.forceAnim ?? 'struggle';
    else if (this.forceAnim) state = this.forceAnim;
    else if (this.pendingJump) state = 'anticipate';
    else if (this.flying) state = 'fly';
    else if (this.floatUp > 0 && !this.grounded) state = 'float';
    else if (!this.grounded && this.airTime > 0.06) state = b.velocity.y < 0 ? 'jump' : this.airTime > 0.9 ? 'tumble' : 'fall';
    else if (this.landTimer > 0) state = 'land';
    else if (moving > 25) {
      if (this.pushing) state = 'push';
      else if (this.speedMul > 1.5) state = 'dash';
      else if (this.alpha < 0.5) state = 'sneak';
      else state = moving > 230 ? 'run' : 'walk';
    } else state = act ?? 'idle';
    this.landTimer -= dt;
    this.anim.set(state);

    // head look
    let look = 0;
    if (this.lookTarget && this.lookTimer > 0) {
      this.lookTimer -= dt;
      const hp = this.rig.joints.head;
      const dx = (this.lookTarget.x - hp.x) * this.facing;
      const dy = this.lookTarget.y - hp.y;
      if (dx < -40 && this.grounded && !this.pushing && Math.abs(this.desiredVx) < 1) this.face(-this.facing);
      look = clamp(Math.atan2(dy, Math.abs(dx) + 30) * 0.45, -0.45, 0.4);
    }

    const distDelta = b.position.x - this.lastX;
    this.lastX = b.position.x;
    this.distance += Math.abs(distDelta);
    const pose = this.anim.update(dt, { vx: moving, vy: this.vy, grounded: this.grounded, look, energy: this.energy, mood: this.mood ?? undefined }, this.grounded ? distDelta : 0);
    this.blinkT -= dt;
    if (this.blinkT < -0.13) this.blinkT = 2 + Math.random() * 4;

    // turn-around squash
    this.facingVis += (this.facing - this.facingVis) * Math.min(1, dt * 14);
    const fv = Math.abs(this.facingVis) < 0.12 ? Math.sign(this.facingVis || 1) * 0.12 : this.facingVis;
    this.worldHip = this.hip();
    poseRig(this.rig, pose, this.worldHip, fv);

    // alpha (invisibility / teleport)
    this.alpha += (this.targetAlpha - this.alpha) * Math.min(1, dt * 6);
    this.glow = Math.max(0, this.glow - dt * 0.8);

    // speed ghosts
    if (this.speedMul > 1.5 && moving > 100) this.ghosts.push({ x: this.worldHip.x, y: this.worldHip.y, life: 0.25 });
    for (const g of this.ghosts) g.life -= dt;
    this.ghosts = this.ghosts.filter((g) => g.life > 0).slice(-8);
  }

  render(ctx: CanvasRenderingContext2D, accent: string) {
    // ground shadow
    const feet = this.feetY();
    const air = clamp((feet - this.rig.joints.footL.y) / 200, 0, 1);
    ctx.save();
    ctx.globalAlpha = 0.12 * this.alpha * (1 - air * 0.6);
    ctx.fillStyle = '#1b1530';
    ctx.beginPath();
    ctx.ellipse(this.body.position.x, feet + 2, this.w * 0.9 * (1 - air * 0.4), 4, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    for (const g of this.ghosts) {
      ctx.save();
      ctx.translate(g.x - this.worldHip.x, g.y - this.worldHip.y);
      drawRig(ctx, this.rig, (g.life / 0.25) * 0.25 * this.alpha, '#22d3ee');
      ctx.restore();
    }
    if (this.glow > 0.01) {
      ctx.save();
      ctx.shadowColor = accent;
      ctx.shadowBlur = 18 * this.glow;
      drawRig(ctx, this.rig, this.glow * 0.8 * this.alpha, accent, 2.2);
      ctx.restore();
    }
    if (this.alpha < 0.6) {
      // shimmering outline while invisible
      drawRig(ctx, this.rig, 0.18, '#a78bfa', 1);
    }
    drawRig(ctx, this.rig, this.alpha);
    if (this.showFace && this.faceParams && this.rig.headLoop && this.alpha > 0.3) this.drawFace(ctx, this.faceParams);
  }

  /** A tiny face in the user's own ink, inside the hand-drawn head. */
  private drawFace(ctx: CanvasRenderingContext2D, f: FaceParams) {
    const j = this.rig.joints;
    const H = j.head;
    const r = this.rig.headRadius;
    if (r < 7) return;
    const fv = clamp(this.facingVis, -1, 1);
    const side = Math.sign(fv || 1);
    const up = Math.atan2(H.y - j.neck.y, H.x - j.neck.x) + Math.PI / 2; // head tilt
    const cs = Math.cos(up),
      sn = Math.sin(up);
    const P = (dx: number, dy: number) => ({ x: H.x + (dx * fv) * cs - dy * sn, y: H.y + (dx * fv) * sn + dy * cs });
    const lw = clamp(this.rig.headInk.size * 0.75, 1.2, r * 0.16);
    ctx.save();
    ctx.globalAlpha = this.alpha;
    ctx.strokeStyle = this.rig.headInk.color;
    ctx.fillStyle = this.rig.headInk.color;
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // gaze: pupils drift toward what it looks at
    let gx = 0,
      gy = 0;
    if (this.lookTarget && this.lookTimer > 0) {
      const d = Math.hypot(this.lookTarget.x - H.x, this.lookTarget.y - H.y) || 1;
      gx = ((this.lookTarget.x - H.x) / d) * r * 0.06 * side;
      gy = ((this.lookTarget.y - H.y) / d) * r * 0.06;
    }
    const eyes = [P(r * 0.08, -r * 0.12), P(r * 0.5, -r * 0.12)];
    const blink = this.blinkT < 0 && (f.eyes === 'dot' || f.eyes === 'wide' || f.eyes === 'side');
    const er = r * 0.1;
    for (let i = 0; i < 2; i++) {
      const e = eyes[i];
      ctx.beginPath();
      const shape = blink ? 'closed' : f.eyes;
      switch (shape) {
        case 'dot':
          ctx.arc(e.x + gx, e.y + gy, Math.max(lw * 0.75, er * 0.75), 0, Math.PI * 2);
          ctx.fill();
          break;
        case 'wide':
          ctx.arc(e.x, e.y, er * 1.5, 0, Math.PI * 2);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(e.x + gx * 1.5, e.y + gy * 1.5, Math.max(lw * 0.6, er * 0.55), 0, Math.PI * 2);
          ctx.fill();
          break;
        case 'closed':
          ctx.arc(e.x, e.y - er * 0.6, er * 1.1, 0.15 * Math.PI, 0.85 * Math.PI);
          ctx.stroke();
          break;
        case 'happy':
          ctx.arc(e.x, e.y + er * 0.6, er * 1.1, 1.15 * Math.PI, 1.85 * Math.PI);
          ctx.stroke();
          break;
        case 'x':
          ctx.moveTo(e.x - er, e.y - er);
          ctx.lineTo(e.x + er, e.y + er);
          ctx.moveTo(e.x + er, e.y - er);
          ctx.lineTo(e.x - er, e.y + er);
          ctx.stroke();
          break;
        case 'narrow':
          ctx.moveTo(e.x - er * 1.1, e.y);
          ctx.lineTo(e.x + er * 1.1, e.y);
          ctx.stroke();
          break;
        case 'half':
          ctx.arc(e.x, e.y, er, 0, Math.PI);
          ctx.fill();
          ctx.beginPath();
          ctx.moveTo(e.x - er * 1.2, e.y);
          ctx.lineTo(e.x + er * 1.2, e.y);
          ctx.stroke();
          break;
        case 'side':
          ctx.arc(e.x - side * er * 0.6, e.y + er * 0.2, Math.max(lw * 0.7, er * 0.6), 0, Math.PI * 2);
          ctx.fill();
          ctx.beginPath();
          ctx.moveTo(e.x - er * 1.2, e.y - er * 0.4);
          ctx.lineTo(e.x + er * 1.2, e.y - er * 0.4);
          ctx.stroke();
          break;
      }
      // brows: angry (inner end down) or worried (inner end up)
      if (Math.abs(f.brow) > 0.1) {
        const inner = i === 0 ? 1 : -1; // toward the other eye
        const bx = e.x,
          by = e.y - er * 2.2;
        const tilt = f.brow * er * 0.9;
        ctx.beginPath();
        ctx.moveTo(bx - er * 1.2 * inner * side, by - tilt);
        ctx.lineTo(bx + er * 1.2 * inner * side, by + tilt);
        ctx.stroke();
      }
    }
    // mouth
    const m = P(r * 0.3, r * 0.38);
    const mw = r * 0.24;
    ctx.beginPath();
    switch (f.mouth) {
      case 'smile':
        ctx.arc(m.x, m.y - mw * 0.6, mw, 0.2 * Math.PI, 0.8 * Math.PI);
        ctx.stroke();
        break;
      case 'grin':
        ctx.arc(m.x, m.y - mw * 0.5, mw * 1.15, 0.1 * Math.PI, 0.9 * Math.PI);
        ctx.closePath();
        ctx.stroke();
        break;
      case 'frown':
        ctx.arc(m.x, m.y + mw * 0.8, mw, 1.2 * Math.PI, 1.8 * Math.PI);
        ctx.stroke();
        break;
      case 'flat':
        ctx.moveTo(m.x - mw * 0.8, m.y);
        ctx.lineTo(m.x + mw * 0.8, m.y);
        ctx.stroke();
        break;
      case 'tiny':
        ctx.moveTo(m.x - mw * 0.3, m.y);
        ctx.lineTo(m.x + mw * 0.3, m.y);
        ctx.stroke();
        break;
      case 'o':
        ctx.arc(m.x, m.y, mw * 0.45, 0, Math.PI * 2);
        ctx.stroke();
        break;
      case 'open':
        ctx.ellipse(m.x, m.y, mw * 0.75, mw * 0.5 + Math.abs(Math.sin(this.anim.t * 16)) * mw * 0.25, 0, 0, Math.PI * 2);
        ctx.fill();
        break;
      case 'smirk':
        ctx.moveTo(m.x - mw * 0.8, m.y + mw * 0.1);
        ctx.quadraticCurveTo(m.x + mw * 0.3, m.y + mw * 0.2, m.x + mw * 0.9 * side * Math.sign(fv || 1), m.y - mw * 0.4);
        ctx.stroke();
        break;
      case 'wavy':
        ctx.moveTo(m.x - mw, m.y);
        for (let k = 1; k <= 4; k++) ctx.lineTo(m.x - mw + (mw * 2 * k) / 4, m.y + (k % 2 ? -1 : 1) * mw * 0.22);
        ctx.stroke();
        break;
    }
    // emote marks around the head
    const t = this.anim.t;
    const top = P(-r * 0.5, -r * 1.25);
    ctx.lineWidth = Math.max(1.2, lw * 0.9);
    switch (f.mark) {
      case 'anger': {
        ctx.strokeStyle = '#ef4444';
        const q = P(-r * 0.55, -r * 0.75);
        const s = r * 0.22 * (1 + Math.sin(t * 8) * 0.12);
        ctx.beginPath();
        for (const [a, b] of [
          [-1, -0.3],
          [1, -0.3],
          [-1, 0.3],
          [1, 0.3],
        ]) {
          ctx.moveTo(q.x + a * s * 0.3, q.y + b * s * 2.4);
          ctx.quadraticCurveTo(q.x + a * s * 0.35, q.y + b * s * 0.4, q.x + a * s * 1.3, q.y + b * s * 0.4);
        }
        ctx.stroke();
        break;
      }
      case 'sweat': {
        ctx.fillStyle = '#38bdf8';
        const q = P(-r * 0.75, -r * 0.35 + ((t * 20) % 8));
        ctx.beginPath();
        ctx.moveTo(q.x, q.y - r * 0.22);
        ctx.quadraticCurveTo(q.x + r * 0.13, q.y, q.x, q.y + r * 0.08);
        ctx.quadraticCurveTo(q.x - r * 0.13, q.y, q.x, q.y - r * 0.22);
        ctx.fill();
        break;
      }
      case 'question':
      case 'exclaim':
        ctx.fillStyle = this.rig.headInk.color;
        ctx.font = `600 ${Math.round(r * 0.9)}px Caveat, cursive`;
        ctx.textAlign = 'center';
        ctx.fillText(f.mark === 'question' ? '?' : '!', top.x + side * r * 0.7, top.y + Math.sin(t * 4) * 2);
        ctx.textAlign = 'start';
        break;
      case 'spiral':
        ctx.strokeStyle = '#f59e0b';
        for (let k = 0; k < 3; k++) {
          const a = t * 4 + (k * Math.PI * 2) / 3;
          const q = { x: H.x + Math.cos(a) * r * 1.1, y: H.y - r * 1.15 + Math.sin(a) * r * 0.25 };
          ctx.beginPath();
          ctx.moveTo(q.x - 3, q.y);
          ctx.lineTo(q.x + 3, q.y);
          ctx.moveTo(q.x, q.y - 3);
          ctx.lineTo(q.x, q.y + 3);
          ctx.stroke();
        }
        break;
      case 'sparkle': {
        ctx.fillStyle = '#a78bfa';
        const q = P(r * 0.9, -r * 1.0);
        const s = r * 0.2 * (0.8 + Math.sin(t * 6) * 0.2);
        ctx.beginPath();
        ctx.moveTo(q.x, q.y - s * 2);
        ctx.quadraticCurveTo(q.x, q.y, q.x + s * 2, q.y);
        ctx.quadraticCurveTo(q.x, q.y, q.x, q.y + s * 2);
        ctx.quadraticCurveTo(q.x, q.y, q.x - s * 2, q.y);
        ctx.quadraticCurveTo(q.x, q.y, q.x, q.y - s * 2);
        ctx.fill();
        break;
      }
      case 'heart':
        ctx.fillStyle = '#f472b6';
        ctx.font = `${Math.round(r * 0.8)}px Caveat, cursive`;
        ctx.fillText('♥', top.x + side * r, top.y);
        break;
    }
    ctx.restore();
  }
}
