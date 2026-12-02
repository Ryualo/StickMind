/**
 * Skeletal rig + skinning.
 * Every point of the user's strokes is bound (with up to two weights) to the
 * nearest bones of the recognised skeleton. Posing the skeleton deforms the
 * original strokes, so the character keeps its hand-drawn look while moving.
 */
import type { Item, JointId, Joints, Skeleton, StrokeItem, Vec } from './types';
import { clamp, dist, distToSegment, resample, shapePoints, wrapAngle } from './geom';

export type BoneId = 'torso' | 'head' | 'upperArmL' | 'lowerArmL' | 'upperArmR' | 'lowerArmR' | 'thighL' | 'shinL' | 'thighR' | 'shinR';

export const BONES: { id: BoneId; a: JointId; b: JointId; limb?: 'armL' | 'armR' | 'legL' | 'legR' }[] = [
  { id: 'torso', a: 'hip', b: 'neck' },
  { id: 'head', a: 'neck', b: 'head' },
  { id: 'upperArmL', a: 'shoulderL', b: 'elbowL', limb: 'armL' },
  { id: 'lowerArmL', a: 'elbowL', b: 'handL', limb: 'armL' },
  { id: 'upperArmR', a: 'shoulderR', b: 'elbowR', limb: 'armR' },
  { id: 'lowerArmR', a: 'elbowR', b: 'handR', limb: 'armR' },
  { id: 'thighL', a: 'hipL', b: 'kneeL', limb: 'legL' },
  { id: 'shinL', a: 'kneeL', b: 'footL', limb: 'legL' },
  { id: 'thighR', a: 'hipR', b: 'kneeR', limb: 'legR' },
  { id: 'shinR', a: 'kneeR', b: 'footR', limb: 'legR' },
];

export interface LimbPose {
  a: number; // upper segment swing from straight down (+ = forward)
  b: number; // bend of lower segment (arms: + = forearm forward; legs: + = shin backward)
}

export interface Pose {
  x: number; // hip offset (canonical, px)
  y: number;
  rot: number; // whole-body rotation around hip
  lean: number; // torso lean from vertical (+ = forward)
  head: number; // extra head tilt
  armL: LimbPose;
  armR: LimbPose;
  legL: LimbPose;
  legR: LimbPose;
}

export function clonePose(p: Pose): Pose {
  return { ...p, armL: { ...p.armL }, armR: { ...p.armR }, legL: { ...p.legL }, legR: { ...p.legR } };
}

interface BoundStroke {
  src: Item;
  /** style for drawing */
  style: Pick<StrokeItem, 'color' | 'size' | 'opacity' | 'tool'>;
  closed: boolean;
  n: number;
  pressure: Float32Array;
  b0: Int8Array;
  b1: Int8Array;
  w0: Float32Array;
  local: Float32Array; // u0 v0 u1 v1 per point
}

export interface Rig {
  scale: number;
  /** rest joints in canonical frame (hip at origin) */
  rest: Joints;
  headRadius: number;
  has: Skeleton['has'];
  restBoneAngle: number[];
  boneLen: number[];
  restPose: Pose;
  /** distance from hip down to the ground contact (canonical +y) */
  ground: number;
  /** canonical y of the top of the head (negative) */
  top: number;
  height: number;
  width: number;
  legLen: number;
  armLen: number;
  kneeSign: { L: number; R: number };
  /** true if the head was drawn as a loop (a face can be drawn inside it) */
  headLoop: boolean;
  /** ink colour / width of the head stroke */
  headInk: { color: string; size: number };
  strokes: BoundStroke[];
  /** posed output buffers */
  out: { x: Float32Array; y: Float32Array }[];
  joints: Joints; // last posed joints (world)
}

const swingOf = (ang: number) => wrapAngle(Math.PI / 2 - ang);

function itemPoints(it: Item): { x: number; y: number; p: number }[] {
  if (it.kind === 'stroke') return resample(it.points, 3);
  if (it.kind === 'shape') return resample(shapePoints(it).map((p) => ({ ...p, p: 0.5 })), 3);
  return [];
}

/** Clamp extreme drawing sizes to a playable range. */
export function rigScaleFor(sk: Skeleton) {
  const j = sk.joints;
  const top = j.head.y - sk.headRadius;
  const bottom = Math.max(j.footL.y, j.footR.y);
  const h = bottom - top;
  return h > 360 ? 360 / h : h < 90 ? 90 / Math.max(h, 1) : 1;
}

export function buildRig(skeleton: Skeleton, items: Item[], headPolyId: string | null): Rig {
  const scale = rigScaleFor(skeleton);
  const origin = skeleton.joints.hip;
  const toCanon = (p: Vec): Vec => ({ x: (p.x - origin.x) * scale, y: (p.y - origin.y) * scale });
  const rest = {} as Joints;
  for (const k of Object.keys(skeleton.joints) as JointId[]) rest[k] = toCanon(skeleton.joints[k]);
  const headRadius = skeleton.headRadius * scale;

  const restBoneAngle = BONES.map((b) => Math.atan2(rest[b.b].y - rest[b.a].y, rest[b.b].x - rest[b.a].x));
  const boneLen = BONES.map((b) => Math.max(1, dist(rest[b.a], rest[b.b])));
  const bi = (id: BoneId) => BONES.findIndex((b) => b.id === id);

  const limbRest = (u: BoneId, l: BoneId, leg: boolean): LimbPose => {
    const a = swingOf(restBoneAngle[bi(u)]);
    const lower = swingOf(restBoneAngle[bi(l)]);
    return { a, b: leg ? wrapAngle(a - lower) : wrapAngle(lower - a) };
  };
  const restPose: Pose = {
    x: 0,
    y: 0,
    rot: 0,
    lean: wrapAngle(restBoneAngle[0] + Math.PI / 2),
    head: 0,
    armL: limbRest('upperArmL', 'lowerArmL', false),
    armR: limbRest('upperArmR', 'lowerArmR', false),
    legL: limbRest('thighL', 'shinL', true),
    legR: limbRest('thighR', 'shinR', true),
  };

  // knee bend direction: keep the side the user drew (default: knees forward)
  const kneeSign = { L: 1, R: 1 };
  for (const s of ['L', 'R'] as const) {
    const h = rest[`hip${s}`],
      k = rest[`knee${s}`],
      f = rest[`foot${s}`];
    const cross = (k.x - h.x) * (f.y - h.y) - (k.y - h.y) * (f.x - h.x);
    if (Math.abs(cross) > 30 * scale) kneeSign[s] = cross > 0 ? 1 : -1;
  }

  // ---- bind strokes
  const strokes: BoundStroke[] = [];
  const headBone = bi('head');
  const usable = BONES.map((b) => !b.limb || skeleton.has[b.limb]);
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity;
  for (const it of items) {
    const raw = itemPoints(it);
    if (!raw.length) continue;
    const pts = raw.map((p) => ({ ...toCanon(p), p: p.p }));
    const n = pts.length;
    const bs: BoundStroke = {
      src: it,
      style: {
        color: it.color,
        size: (it.kind === 'text' ? 2 : it.size) * Math.sqrt(scale),
        opacity: it.opacity,
        tool: it.kind === 'stroke' ? it.tool : 'pencil',
      },
      closed: it.kind === 'shape' && it.shape !== 'line',
      n,
      pressure: new Float32Array(n),
      b0: new Int8Array(n),
      b1: new Int8Array(n),
      w0: new Float32Array(n),
      local: new Float32Array(n * 4),
    };
    const isHead = it.id === headPolyId;
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      bs.pressure[i] = p.p;
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
      let b0 = headBone,
        b1 = headBone,
        w0 = 1;
      if (!isHead && dist(p, rest.head) > headRadius * 1.15) {
        // two nearest usable bones (head counted by distance to its rim)
        let d0 = Infinity,
          d1 = Infinity;
        b0 = 0;
        b1 = 0;
        for (let k = 0; k < BONES.length; k++) {
          if (!usable[k]) continue;
          const d = k === headBone ? Math.max(0, dist(p, rest.head) - headRadius) + 2 : distToSegment(p, rest[BONES[k].a], rest[BONES[k].b]);
          if (d < d0) {
            d1 = d0;
            b1 = b0;
            d0 = d;
            b0 = k;
          } else if (d < d1) {
            d1 = d;
            b1 = k;
          }
        }
        const blend = 7 * scale + 3;
        const w1 = d1 === Infinity ? 0 : clamp(1 - (d1 - d0) / blend, 0, 1) * 0.5;
        w0 = 1 - w1;
        if (d1 === Infinity) b1 = b0;
      }
      bs.b0[i] = b0;
      bs.b1[i] = b1;
      bs.w0[i] = w0;
      for (const [slot, b] of [
        [0, b0],
        [1, b1],
      ] as const) {
        const a = rest[BONES[b].a];
        const ang = restBoneAngle[b];
        const dx = p.x - a.x,
          dy = p.y - a.y;
        const c = Math.cos(-ang),
          s = Math.sin(-ang);
        bs.local[i * 4 + slot * 2] = dx * c - dy * s;
        bs.local[i * 4 + slot * 2 + 1] = dx * s + dy * c;
      }
    }
    strokes.push(bs);
  }

  const footY = Math.max(rest.footL.y, rest.footR.y, maxY - 2);
  const top = Math.min(rest.head.y - headRadius, minY);
  const legLen = (boneLen[bi('thighL')] + boneLen[bi('shinL')] + boneLen[bi('thighR')] + boneLen[bi('shinR')]) / 2;
  const armLen = (boneLen[bi('upperArmL')] + boneLen[bi('lowerArmL')] + boneLen[bi('upperArmR')] + boneLen[bi('lowerArmR')]) / 2;
  const height = footY - top;
  return {
    scale,
    rest,
    headRadius,
    has: skeleton.has,
    restBoneAngle,
    boneLen,
    restPose,
    ground: footY,
    top,
    height,
    width: clamp(Math.max(maxX - minX, height * 0.3) * 0.45, 14, height * 0.45),
    legLen: Math.max(legLen, height * 0.2),
    armLen: Math.max(armLen, height * 0.15),
    kneeSign,
    headLoop: !!headPolyId,
    headInk: (() => {
      const h = items.find((i) => i.id === headPolyId) ?? items[0];
      return { color: h?.color ?? '#15131c', size: h && h.kind !== 'text' ? h.size : 3 };
    })(),
    strokes,
    out: strokes.map((s) => ({ x: new Float32Array(s.n), y: new Float32Array(s.n) })),
    joints: { ...rest },
  };
}

// ---------------------------------------------------------------------------
// Forward kinematics
// ---------------------------------------------------------------------------

const boneIndex = Object.fromEntries(BONES.map((b, i) => [b.id, i])) as Record<BoneId, number>;

const S = new Float32Array(BONES.length * 2);
const A = new Float32Array(BONES.length);

function rotAround(p: Vec, c: Vec, a: number): Vec {
  const cs = Math.cos(a),
    sn = Math.sin(a);
  const dx = p.x - c.x,
    dy = p.y - c.y;
  return { x: c.x + dx * cs - dy * sn, y: c.y + dx * sn + dy * cs };
}

/** Compute canonical joint positions for a pose. */
export function solveJoints(rig: Rig, pose: Pose): Joints {
  const r = rig.rest;
  const L = rig.boneLen;
  const hip = { x: pose.x, y: pose.y };
  const torsoAng = -Math.PI / 2 + pose.lean;
  const torsoDelta = torsoAng - rig.restBoneAngle[0];
  const attach = (p: Vec) => {
    const v = rotAround(p, r.hip, torsoDelta);
    return { x: v.x + hip.x, y: v.y + hip.y };
  };
  const neck = { x: hip.x + Math.cos(torsoAng) * L[0], y: hip.y + Math.sin(torsoAng) * L[0] };
  const headRel = rig.restBoneAngle[1] - rig.restBoneAngle[0];
  const headAng = torsoAng + headRel + pose.head;
  const head = { x: neck.x + Math.cos(headAng) * L[1], y: neck.y + Math.sin(headAng) * L[1] };
  const limb = (root: Vec, lp: LimbPose, iu: number, il: number, leg: boolean) => {
    const au = Math.PI / 2 - lp.a;
    const al = Math.PI / 2 - (leg ? lp.a - lp.b : lp.a + lp.b);
    const mid = { x: root.x + Math.cos(au) * L[iu], y: root.y + Math.sin(au) * L[iu] };
    const end = { x: mid.x + Math.cos(al) * L[il], y: mid.y + Math.sin(al) * L[il] };
    return [mid, end];
  };
  const shL = attach(r.shoulderL),
    shR = attach(r.shoulderR),
    hpL = attach(r.hipL),
    hpR = attach(r.hipR);
  const [elL, haL] = limb(shL, pose.armL, 2, 3, false);
  const [elR, haR] = limb(shR, pose.armR, 4, 5, false);
  const [knL, ftL] = limb(hpL, pose.legL, 6, 7, true);
  const [knR, ftR] = limb(hpR, pose.legR, 8, 9, true);
  const j: Joints = {
    hip,
    neck,
    head,
    shoulderL: shL,
    elbowL: elL,
    handL: haL,
    shoulderR: shR,
    elbowR: elR,
    handR: haR,
    hipL: hpL,
    kneeL: knL,
    footL: ftL,
    hipR: hpR,
    kneeR: knR,
    footR: ftR,
  };
  if (pose.rot) for (const k of Object.keys(j) as JointId[]) if (k !== 'hip') j[k] = rotAround(j[k], hip, pose.rot);
  return j;
}

/**
 * Pose the rig and write deformed stroke points into rig.out (world coords).
 * `facing` mirrors the character horizontally around the hip.
 */
export function poseRig(rig: Rig, pose: Pose, worldHip: Vec, facing: number) {
  const j = solveJoints(rig, pose);
  for (let k = 0; k < BONES.length; k++) {
    const a = j[BONES[k].a],
      b = j[BONES[k].b];
    S[k * 2] = a.x;
    S[k * 2 + 1] = a.y;
    A[k] = Math.atan2(b.y - a.y, b.x - a.x);
  }
  // head bone keeps rest length even if neck→head distance is tiny
  const cosA = new Float32Array(BONES.length),
    sinA = new Float32Array(BONES.length);
  for (let k = 0; k < BONES.length; k++) {
    cosA[k] = Math.cos(A[k]);
    sinA[k] = Math.sin(A[k]);
  }
  for (let s = 0; s < rig.strokes.length; s++) {
    const st = rig.strokes[s];
    const ox = rig.out[s].x,
      oy = rig.out[s].y;
    for (let i = 0; i < st.n; i++) {
      const b0 = st.b0[i],
        b1 = st.b1[i],
        w0 = st.w0[i];
      const u0 = st.local[i * 4],
        v0 = st.local[i * 4 + 1];
      let x = S[b0 * 2] + u0 * cosA[b0] - v0 * sinA[b0];
      let y = S[b0 * 2 + 1] + u0 * sinA[b0] + v0 * cosA[b0];
      if (w0 < 0.999) {
        const u1 = st.local[i * 4 + 2],
          v1 = st.local[i * 4 + 3];
        const x1 = S[b1 * 2] + u1 * cosA[b1] - v1 * sinA[b1];
        const y1 = S[b1 * 2 + 1] + u1 * sinA[b1] + v1 * cosA[b1];
        x = x * w0 + x1 * (1 - w0);
        y = y * w0 + y1 * (1 - w0);
      }
      ox[i] = worldHip.x + x * facing;
      oy[i] = worldHip.y + y;
    }
  }
  const wj = {} as Joints;
  for (const k of Object.keys(j) as JointId[]) wj[k] = { x: worldHip.x + j[k].x * facing, y: worldHip.y + j[k].y };
  rig.joints = wj;
  return wj;
}

/** Two-bone IK for a leg: returns a LimbPose reaching `target` (canonical, relative). */
export function legIK(rig: Rig, side: 'L' | 'R', root: Vec, target: Vec, signOverride?: number): LimbPose {
  const L1 = rig.boneLen[boneIndex[side === 'L' ? 'thighL' : 'thighR']];
  const L2 = rig.boneLen[boneIndex[side === 'L' ? 'shinL' : 'shinR']];
  const dx = target.x - root.x,
    dy = target.y - root.y;
  const d = clamp(Math.hypot(dx, dy), Math.abs(L1 - L2) + 0.5, L1 + L2 - 0.01);
  const phi = Math.atan2(dy, dx);
  const cosA = clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1);
  const alpha = Math.acos(cosA);
  const sign = signOverride ?? rig.kneeSign[side];
  const t1 = phi - alpha * sign;
  const knee = { x: root.x + Math.cos(t1) * L1, y: root.y + Math.sin(t1) * L1 };
  const t2 = Math.atan2(root.y + dy * (d / Math.max(0.001, Math.hypot(dx, dy))) - knee.y, root.x + dx * (d / Math.max(0.001, Math.hypot(dx, dy))) - knee.x);
  const a = wrapAngle(Math.PI / 2 - t1);
  const lower = wrapAngle(Math.PI / 2 - t2);
  return { a, b: wrapAngle(a - lower) };
}

/** Canonical leg root for a pose (ignoring whole-body rotation). */
export function legRoot(rig: Rig, pose: Pose, side: 'L' | 'R'): Vec {
  const torsoDelta = -Math.PI / 2 + pose.lean - rig.restBoneAngle[0];
  const v = rotAround(rig.rest[`hip${side}`], rig.rest.hip, torsoDelta);
  return { x: v.x + pose.x, y: v.y + pose.y };
}

/** Draw the posed character. */
export function drawRig(ctx: CanvasRenderingContext2D, rig: Rig, alpha = 1, colorOverride?: string, widthMul = 1) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let s = 0; s < rig.strokes.length; s++) {
    const st = rig.strokes[s];
    const ox = rig.out[s].x,
      oy = rig.out[s].y;
    ctx.globalAlpha = st.style.opacity * alpha;
    ctx.strokeStyle = colorOverride ?? st.style.color;
    const pr = st.style.tool === 'brush' ? 0.5 + st.pressure[0] : 1;
    ctx.lineWidth = Math.max(1, st.style.size * pr * widthMul);
    ctx.beginPath();
    ctx.moveTo(ox[0], oy[0]);
    if (st.n === 1) ctx.lineTo(ox[0] + 0.01, oy[0]);
    for (let i = 1; i < st.n - 1; i++) {
      ctx.quadraticCurveTo(ox[i], oy[i], (ox[i] + ox[i + 1]) / 2, (oy[i] + oy[i + 1]) / 2);
    }
    if (st.n > 1) ctx.lineTo(ox[st.n - 1], oy[st.n - 1]);
    if (st.closed) ctx.closePath();
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

export function boneIdx(id: BoneId) {
  return boneIndex[id];
}
