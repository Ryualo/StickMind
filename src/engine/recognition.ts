/**
 * Stickman recognition
 * --------------------
 * Geometric heuristics over the user's strokes:
 *  1. Find the head: the most circular closed loop near the top.
 *  2. Turn every other stroke into a graph (simplified polylines, split at
 *     crossings, endpoints snapped to nearby lines).
 *  3. Neck = graph node nearest the bottom of the head.
 *  4. Feet = lowest leaf nodes; hip = where the neck→foot paths diverge.
 *  5. Hands = remaining leaves; shoulder = where the hand path leaves the spine.
 *  6. Elbows / knees = sharpest bend near the middle of each limb path.
 * Anything missing falls back to proportional estimates, and the user can
 * drag joints to fix the result before the character awakens.
 */
import type { Item, JointId, Joints, Skeleton, Vec } from './types';
import {
  bboxOfPoints,
  bboxOverlap,
  centroid,
  clamp,
  dist,
  distToSegment,
  itemBBox,
  polyArea,
  polyLength,
  projectT,
  resample,
  segIntersect,
  shapePoints,
  simplify,
  type BBox,
} from './geom';

interface Poly {
  id: string;
  pts: Vec[];
}

function itemToPoly(it: Item): Poly | null {
  if (it.kind === 'stroke') return { id: it.id, pts: it.points.map((p) => ({ x: p.x, y: p.y })) };
  if (it.kind === 'shape') return { id: it.id, pts: shapePoints(it) };
  return null;
}

// ---------------------------------------------------------------------------
// Character selection: pick the cluster of items that looks most like a figure
// ---------------------------------------------------------------------------

function isGroundLike(b: BBox) {
  return b.w > 360 && b.h < b.w * 0.14;
}

export function clusterItems(items: Item[], margin = 22): Item[][] {
  const boxes = items.map(itemBBox);
  const parent = items.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < items.length; i++) {
    if (isGroundLike(boxes[i])) continue;
    for (let j = i + 1; j < items.length; j++) {
      if (isGroundLike(boxes[j])) continue;
      if (bboxOverlap(boxes[i], boxes[j], margin)) parent[find(i)] = find(j);
    }
  }
  const groups = new Map<number, Item[]>();
  items.forEach((it, i) => {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push(it);
  });
  return [...groups.values()];
}

interface HeadCandidate {
  polyId: string;
  center: Vec;
  r: number;
  score: number;
}

function findHeadCandidates(polys: Poly[], fig: BBox): HeadCandidate[] {
  const out: HeadCandidate[] = [];
  for (const p of polys) {
    if (p.pts.length < 4) continue;
    const len = polyLength(p.pts);
    if (len < 25) continue;
    const gap = dist(p.pts[0], p.pts[p.pts.length - 1]);
    // allow loops that overshoot: check closest approach of end to the start region
    let closed = gap < Math.max(14, len * 0.2);
    let loopPts = p.pts;
    if (!closed) {
      // the stroke may continue after closing the loop (e.g. head then body in one stroke)
      const start = p.pts[0];
      let acc = 0;
      for (let i = 1; i < p.pts.length; i++) {
        acc += dist(p.pts[i - 1], p.pts[i]);
        if (acc > len * 0.3 && dist(p.pts[i], start) < Math.max(12, acc * 0.12) && acc > 40) {
          closed = true;
          loopPts = p.pts.slice(0, i + 1);
          break;
        }
      }
    }
    if (!closed) continue;
    const per = polyLength(loopPts) + dist(loopPts[0], loopPts[loopPts.length - 1]);
    const area = polyArea(loopPts);
    const circ = (4 * Math.PI * area) / (per * per);
    if (circ < 0.42) continue;
    const c = centroid(resample(loopPts.map((q) => ({ ...q, p: 0.5 })), 3));
    let r = 0;
    for (const q of loopPts) r += dist(q, c);
    r /= loopPts.length;
    if (r < 4) continue;
    const topness = 1 - clamp((c.y - fig.y) / Math.max(1, fig.h), 0, 1);
    const sizeFit = 1 - Math.min(1, Math.abs(r * 2 / Math.max(1, fig.h) - 0.22) * 2);
    out.push({ polyId: p.id, center: c, r, score: circ * 0.9 + topness * 1.2 + sizeFit * 0.5 });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** Choose which items form the character. Selection wins if provided. */
export function pickCharacterItems(items: Item[]): Item[] {
  const usable = items.filter((i) => i.kind !== 'text' && !(i.kind === 'shape' && i.role));
  if (!usable.length) return [];
  const clusters = clusterItems(usable);
  let best: Item[] = [];
  let bestScore = -Infinity;
  for (const c of clusters) {
    const polys = c.map(itemToPoly).filter(Boolean) as Poly[];
    const fig = bboxOfPoints(polys.flatMap((p) => p.pts));
    if (fig.h < 30) continue;
    const heads = findHeadCandidates(polys, fig);
    const aspect = fig.h / Math.max(1, fig.w);
    let score = (heads.length ? 2 + heads[0].score : 0) + (aspect > 0.7 && aspect < 4.5 ? 1 : 0) + Math.min(1, c.length / 4);
    if (c.length === 1 && !heads.length) score -= 1;
    score += Math.min(1, fig.h / 200) * 0.5;
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Graph construction
// ---------------------------------------------------------------------------

interface GNode {
  id: number;
  p: Vec;
  adj: Map<number, number>; // neighbour -> length
}

class Graph {
  nodes: GNode[] = [];
  add(p: Vec) {
    const n: GNode = { id: this.nodes.length, p: { ...p }, adj: new Map() };
    this.nodes.push(n);
    return n.id;
  }
  link(a: number, b: number) {
    if (a === b) return;
    const l = Math.max(0.001, dist(this.nodes[a].p, this.nodes[b].p));
    this.nodes[a].adj.set(b, l);
    this.nodes[b].adj.set(a, l);
  }
  /** merge node b into node a */
  merge(a: number, b: number) {
    if (a === b) return;
    const nb = this.nodes[b];
    for (const [k] of nb.adj) {
      this.nodes[k].adj.delete(b);
      if (k !== a) this.link(a, k);
    }
    nb.adj.clear();
    (nb as GNode & { dead?: boolean }).dead = true;
  }
  alive() {
    return this.nodes.filter((n) => !(n as GNode & { dead?: boolean }).dead);
  }
  dijkstra(src: number) {
    const d = new Map<number, number>();
    const prev = new Map<number, number>();
    const done = new Set<number>();
    d.set(src, 0);
    for (;;) {
      let u = -1;
      let best = Infinity;
      for (const [k, v] of d) if (!done.has(k) && v < best) (best = v), (u = k);
      if (u < 0) break;
      done.add(u);
      for (const [v, w] of this.nodes[u].adj) {
        const nd = best + w;
        if (nd < (d.get(v) ?? Infinity)) {
          d.set(v, nd);
          prev.set(v, u);
        }
      }
    }
    return { d, prev };
  }
}

function pathTo(prev: Map<number, number>, src: number, dst: number): number[] {
  const out: number[] = [dst];
  let c = dst;
  let guard = 0;
  while (c !== src && guard++ < 10000) {
    const p = prev.get(c);
    if (p === undefined) return [];
    out.push(p);
    c = p;
  }
  return out.reverse();
}

function buildGraph(polys: Poly[], eps: number, tol: number) {
  const g = new Graph();
  // simplified polylines as chains of segments
  const chains: { poly: number; a: Vec; b: Vec; splits: { t: number; node: number }[] }[] = [];
  const endNodes: { node: number; poly: number; seg: number }[] = [];
  polys.forEach((p, pi) => {
    const s = simplify(p.pts, eps);
    if (s.length === 1) s.push({ x: s[0].x + 0.5, y: s[0].y });
    for (let i = 1; i < s.length; i++) chains.push({ poly: pi, a: s[i - 1], b: s[i], splits: [] });
  });
  // endpoints of each chain
  const chainStart = new Map<number, number>();
  chains.forEach((c, ci) => {
    if (!chainStart.has(c.poly)) chainStart.set(c.poly, ci);
  });
  // vertex nodes
  const vertexNode: number[] = []; // node at start of each chain segment
  const lastNode = new Map<number, number>();
  chains.forEach((c, ci) => {
    const prevSame = ci > 0 && chains[ci - 1].poly === c.poly;
    vertexNode[ci] = prevSame ? lastNode.get(c.poly)! : g.add(c.a);
    if (!prevSame) endNodes.push({ node: vertexNode[ci], poly: c.poly, seg: ci });
    const endN = g.add(c.b);
    lastNode.set(c.poly, endN);
    c.splits.push({ t: 0, node: vertexNode[ci] }, { t: 1, node: endN });
    const nextSame = ci + 1 < chains.length && chains[ci + 1].poly === c.poly;
    if (!nextSame) endNodes.push({ node: endN, poly: c.poly, seg: ci });
  });
  // crossings between segments (different polys, or same poly non-adjacent)
  for (let i = 0; i < chains.length; i++) {
    for (let j = i + 1; j < chains.length; j++) {
      const A = chains[i],
        B = chains[j];
      if (A.poly === B.poly && j - i <= 1) continue;
      const hit = segIntersect(A.a, A.b, B.a, B.b);
      if (!hit) continue;
      if ((hit.t < 0.02 || hit.t > 0.98) && (hit.u < 0.02 || hit.u > 0.98)) continue;
      const n = g.add(hit.p);
      A.splits.push({ t: hit.t, node: n });
      B.splits.push({ t: hit.u, node: n });
    }
  }
  // T-junctions: endpoints close to another segment
  const aliasMap = new Map<number, number>();
  const resolve = (n: number): number => {
    let c = n;
    let guard = 0;
    while (aliasMap.has(c) && guard++ < 100) c = aliasMap.get(c)!;
    return c;
  };
  const alias = (keep: number, drop: number) => {
    const k = resolve(keep),
      d = resolve(drop);
    if (k === d) return;
    aliasMap.set(d, k);
    (g.nodes[d] as GNode & { dead?: boolean }).dead = true;
  };
  for (const e of endNodes) {
    const ep = g.nodes[e.node].p;
    let best = -1;
    let bestD = tol;
    let bestT = 0;
    chains.forEach((c, ci) => {
      if (c.poly === e.poly && Math.abs(ci - e.seg) <= 1) return;
      const d = distToSegment(ep, c.a, c.b);
      if (d < bestD) {
        bestD = d;
        best = ci;
        bestT = clamp(projectT(ep, c.a, c.b), 0, 1);
      }
    });
    if (best >= 0) {
      const c = chains[best];
      if (bestT < 0.06) alias(c.splits[0].node, e.node);
      else if (bestT > 0.94) alias(c.splits[1].node, e.node);
      else {
        // move endpoint onto the line and split it there
        c.splits.push({ t: bestT, node: e.node });
      }
    }
  }
  // build edges along each chain in split order
  for (const c of chains) {
    const sp = c.splits.slice().sort((a, b) => a.t - b.t);
    for (let i = 1; i < sp.length; i++) g.link(resolve(sp[i - 1].node), resolve(sp[i].node));
  }
  // merge remaining near-coincident endpoints
  const alive = g.alive();
  for (const e of endNodes) {
    const n = g.nodes[resolve(e.node)] as GNode & { dead?: boolean };
    if (n.dead || n.adj.size > 1) continue;
    let best: GNode | null = null;
    let bestD = tol;
    for (const m of alive) {
      if (m.id === n.id || (m as GNode & { dead?: boolean }).dead || n.adj.has(m.id)) continue;
      const d = dist(n.p, m.p);
      if (d < bestD) {
        bestD = d;
        best = m;
      }
    }
    if (best) g.merge(best.id, n.id);
  }
  return g;
}

/** Pick an intermediate joint along a node path: sharpest bend near the middle, else midpoint. */
function midJoint(g: Graph, path: number[]): Vec {
  const pts = path.map((i) => g.nodes[i].p);
  const total = polyLength(pts);
  if (pts.length < 2 || total < 1) return pts[0] ?? { x: 0, y: 0 };
  let acc = 0;
  let bestTurn = 0;
  let bestP: Vec | null = null;
  for (let i = 1; i < pts.length - 1; i++) {
    acc += dist(pts[i - 1], pts[i]);
    const f = acc / total;
    if (f < 0.25 || f > 0.75) continue;
    const a1 = Math.atan2(pts[i].y - pts[i - 1].y, pts[i].x - pts[i - 1].x);
    const a2 = Math.atan2(pts[i + 1].y - pts[i].y, pts[i + 1].x - pts[i].x);
    let turn = Math.abs(a2 - a1);
    if (turn > Math.PI) turn = 2 * Math.PI - turn;
    if (turn > bestTurn) {
      bestTurn = turn;
      bestP = pts[i];
    }
  }
  if (bestP && bestTurn > 0.3) return { ...bestP };
  // midpoint by arc length
  acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = dist(pts[i - 1], pts[i]);
    if (acc + d >= total / 2) {
      const t = (total / 2 - acc) / Math.max(d, 0.001);
      return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t };
    }
    acc += d;
  }
  return { ...pts[pts.length - 1] };
}

export interface Recognition {
  skeleton: Skeleton;
  headPolyId: string | null;
  items: Item[];
}

export function recognize(items: Item[]): Recognition | null {
  const polys = items.map(itemToPoly).filter((p): p is Poly => !!p && p.pts.length > 0);
  if (!polys.length) return null;
  const allPts = polys.flatMap((p) => p.pts);
  const fig = bboxOfPoints(allPts);
  if (fig.h < 20 && fig.w < 20) return null;
  const H = Math.max(fig.h, 30);
  let confidence = 1;

  // ---- head
  const heads = findHeadCandidates(polys, fig);
  let head: { center: Vec; r: number };
  let headPolyId: string | null = null;
  if (heads.length) {
    head = { center: heads[0].center, r: heads[0].r };
    headPolyId = heads[0].polyId;
  } else {
    confidence -= 0.3;
    const topPts = allPts.filter((p) => p.y < fig.y + H * 0.2);
    const c = centroid(topPts.length ? topPts : allPts);
    head = { center: { x: c.x, y: fig.y + H * 0.1 }, r: H * 0.1 };
  }

  // body polylines = everything except the head loop
  const bodyPolys = polys.filter((p) => p.id !== headPolyId);
  const tol = clamp(H * 0.06, 6, 24);
  const eps = clamp(H * 0.02, 1.2, 7);
  const g = buildGraph(bodyPolys, eps, tol);
  const nodes = g.alive().filter((n) => n.adj.size > 0 || bodyPolys.length === 0);

  const figBottom = fig.y + fig.h;
  const j: Partial<Joints> = { head: head.center };
  const has = { armL: false, armR: false, legL: false, legR: false };

  if (!nodes.length) return fallbackSkeleton(fig, head, headPolyId, items, 0.2);

  // ---- neck: node closest to the head rim, preferring below the head
  let neckNode = nodes[0];
  let neckScore = Infinity;
  for (const n of nodes) {
    const d = Math.abs(dist(n.p, head.center) - head.r);
    const above = n.p.y < head.center.y ? head.r * 1.5 : 0;
    const s = d + above;
    if (s < neckScore) {
      neckScore = s;
      neckNode = n;
    }
  }
  if (neckScore > H * 0.22) confidence -= 0.2;
  const neckP = neckNode.p;
  // place the neck on the head rim toward the found node for a clean joint
  j.neck = { ...neckP };

  const { d: dn, prev } = g.dijkstra(neckNode.id);
  const comp = nodes.filter((n) => dn.has(n.id));
  const leaves = comp.filter((n) => n.adj.size === 1 && n.id !== neckNode.id && dist(n.p, neckP) > tol * 1.2);

  // ---- feet
  const lowLine = neckP.y + (figBottom - neckP.y) * 0.4;
  let feetCand = leaves.filter((n) => n.p.y > lowLine).sort((a, b) => b.p.y - a.p.y);
  if (!feetCand.length) {
    // nothing low: lowest nodes of the component
    feetCand = comp.filter((n) => n.id !== neckNode.id && n.p.y > lowLine).sort((a, b) => b.p.y - a.p.y).slice(0, 1);
  }
  let feet = feetCand.slice(0, 2);
  // ensure two feet are distinct enough
  if (feet.length === 2 && dist(feet[0].p, feet[1].p) < tol) feet = [feet[0]];

  let hipP: Vec;
  const legPaths: number[][] = [];
  if (feet.length === 2) {
    const p1 = pathTo(prev, neckNode.id, feet[0].id);
    const p2 = pathTo(prev, neckNode.id, feet[1].id);
    let k = 0;
    while (k < p1.length && k < p2.length && p1[k] === p2[k]) k++;
    const hipNode = p1[Math.max(0, k - 1)];
    hipP = { ...g.nodes[hipNode].p };
    legPaths.push(p1.slice(Math.max(0, k - 1)), p2.slice(Math.max(0, k - 1)));
    if (hipNode === neckNode.id) {
      confidence -= 0.15;
      hipP = { x: neckP.x, y: neckP.y + (figBottom - neckP.y) * 0.45 };
    }
  } else if (feet.length === 1) {
    confidence -= 0.15;
    const p1 = pathTo(prev, neckNode.id, feet[0].id);
    hipP = midJoint(g, p1);
    // split path at hip-ish node
    let best = 0;
    let bd = Infinity;
    p1.forEach((id, i) => {
      const d = dist(g.nodes[id].p, hipP);
      if (d < bd) (bd = d), (best = i);
    });
    legPaths.push(p1.slice(best));
  } else {
    confidence -= 0.35;
    hipP = { x: neckP.x, y: neckP.y + (figBottom - neckP.y) * 0.5 };
  }
  j.hip = hipP;

  // spine node set (neck → hip path)
  let hipNodeId = -1;
  let hd = Infinity;
  for (const n of comp) {
    const d = dist(n.p, hipP);
    if (d < hd) (hd = d), (hipNodeId = n.id);
  }
  const spinePath = hipNodeId >= 0 ? pathTo(prev, neckNode.id, hipNodeId) : [neckNode.id];
  const spineSet = new Set(spinePath);

  // ---- legs
  const legInfos = legPaths
    .filter((p) => p.length >= 2)
    .map((p) => ({ root: { ...g.nodes[p[0]].p }, knee: midJoint(g, p), foot: { ...g.nodes[p[p.length - 1]].p } }))
    .sort((a, b) => a.foot.x - b.foot.x);

  // ---- arms
  const footIds = new Set(feet.map((f) => f.id));
  const handCand = leaves
    .filter((n) => !footIds.has(n.id) && !spineSet.has(n.id))
    .map((n) => ({ n, path: pathTo(prev, neckNode.id, n.id) }))
    .filter((h) => h.path.length >= 2)
    .map((h) => {
      // shoulder = last spine node on the path
      let s = 0;
      for (let i = 0; i < h.path.length; i++) if (spineSet.has(h.path[i])) s = i;
      const limb = h.path.slice(s);
      return { ...h, limb, len: polyLength(limb.map((i) => g.nodes[i].p)) };
    })
    .filter((h) => h.len > H * 0.08)
    .sort((a, b) => b.len - a.len)
    .slice(0, 2);
  const armInfos = handCand
    .map((h) => ({ root: { ...g.nodes[h.limb[0]].p }, elbow: midJoint(g, h.limb), hand: { ...g.nodes[h.limb[h.limb.length - 1]].p } }))
    .sort((a, b) => a.hand.x - b.hand.x);

  // ---- orphan components (limbs drawn without touching the body)
  const inComp = new Set(comp.map((n) => n.id));
  const orphanNodes = nodes.filter((n) => !inComp.has(n.id));
  const visited = new Set<number>();
  for (const start of orphanNodes) {
    if (visited.has(start.id)) continue;
    const { d, prev: pv } = g.dijkstra(start.id);
    const compIds = [...d.keys()];
    compIds.forEach((k) => visited.add(k));
    const cp = compIds.map((k) => g.nodes[k]);
    const len = cp.reduce((s, n) => s + [...n.adj.values()].reduce((a, b) => a + b, 0), 0) / 2;
    if (len < H * 0.12) continue;
    // node nearest the spine
    let near = cp[0];
    let nd = Infinity;
    for (const n of cp) {
      const dd = distToSegment(n.p, neckP, hipP);
      if (dd < nd) (nd = dd), (near = n);
    }
    if (nd > H * 0.35) continue;
    const { d: d2, prev: p2 } = g.dijkstra(near.id);
    let far = near;
    let fd = -1;
    for (const [k, v] of d2) if (v > fd) (fd = v), (far = g.nodes[k]);
    const path = pathTo(p2, near.id, far.id);
    void pv;
    const t = clamp(projectT(near.p, neckP, hipP), 0, 1);
    const rootOnSpine = { x: neckP.x + (hipP.x - neckP.x) * t, y: neckP.y + (hipP.y - neckP.y) * t };
    const info = { root: rootOnSpine, mid: midJoint(g, path), end: { ...far.p } };
    if (far.p.y > hipP.y && legInfos.length < 2) legInfos.push({ root: info.root, knee: info.mid, foot: info.end });
    else if (armInfos.length < 2) armInfos.push({ root: info.root, elbow: info.mid, hand: info.end });
  }
  legInfos.sort((a, b) => a.foot.x - b.foot.x);
  armInfos.sort((a, b) => a.hand.x - b.hand.x);

  const torsoLen = Math.max(dist(neckP, hipP), H * 0.15);
  const legLen = Math.max(figBottom - hipP.y, H * 0.3);
  const down = { x: 0, y: 1 };
  const virtLimb = (root: Vec, len: number, side: -1 | 1, spread: number) => {
    const a = Math.atan2(down.y, down.x) - side * spread;
    const mid = { x: root.x + Math.cos(a) * len * 0.5, y: root.y + Math.sin(a) * len * 0.5 };
    const end = { x: root.x + Math.cos(a) * len, y: root.y + Math.sin(a) * len };
    return { mid, end };
  };

  // assign legs
  const assignLeg = (side: 'L' | 'R', info?: { root: Vec; knee: Vec; foot: Vec }) => {
    const sgn = side === 'L' ? -1 : 1;
    if (info) {
      j[`hip${side}` as JointId] = info.root;
      j[`knee${side}` as JointId] = info.knee;
      j[`foot${side}` as JointId] = info.foot;
      has[side === 'L' ? 'legL' : 'legR'] = true;
    } else {
      confidence -= 0.08;
      const v = virtLimb(hipP, legLen, sgn as -1 | 1, 0.25);
      j[`hip${side}` as JointId] = { ...hipP };
      j[`knee${side}` as JointId] = v.mid;
      j[`foot${side}` as JointId] = v.end;
    }
  };
  if (legInfos.length === 1) {
    // decide which side the single leg is on
    if (legInfos[0].foot.x < hipP.x) {
      assignLeg('L', legInfos[0]);
      assignLeg('R');
    } else {
      assignLeg('L');
      assignLeg('R', legInfos[0]);
    }
  } else {
    assignLeg('L', legInfos[0]);
    assignLeg('R', legInfos[1]);
  }

  const shoulderDefault = { x: neckP.x + (hipP.x - neckP.x) * 0.22, y: neckP.y + (hipP.y - neckP.y) * 0.22 };
  const assignArm = (side: 'L' | 'R', info?: { root: Vec; elbow: Vec; hand: Vec }) => {
    const sgn = side === 'L' ? -1 : 1;
    if (info) {
      j[`shoulder${side}` as JointId] = info.root;
      j[`elbow${side}` as JointId] = info.elbow;
      j[`hand${side}` as JointId] = info.hand;
      has[side === 'L' ? 'armL' : 'armR'] = true;
    } else {
      confidence -= 0.06;
      const v = virtLimb(shoulderDefault, torsoLen * 0.9, sgn as -1 | 1, 0.45);
      j[`shoulder${side}` as JointId] = { ...shoulderDefault };
      j[`elbow${side}` as JointId] = v.mid;
      j[`hand${side}` as JointId] = v.end;
    }
  };
  if (armInfos.length === 1) {
    if (armInfos[0].hand.x < neckP.x) {
      assignArm('L', armInfos[0]);
      assignArm('R');
    } else {
      assignArm('L');
      assignArm('R', armInfos[0]);
    }
  } else {
    assignArm('L', armInfos[0]);
    assignArm('R', armInfos[1]);
  }

  return {
    skeleton: { joints: j as Joints, headRadius: head.r, has, confidence: clamp(confidence, 0.05, 1) },
    headPolyId,
    items,
  };
}

function fallbackSkeleton(fig: BBox, head: { center: Vec; r: number }, headPolyId: string | null, items: Item[], confidence: number): Recognition {
  const cx = head.center.x;
  const top = head.center.y + head.r;
  const bottom = fig.y + fig.h;
  const h = bottom - top;
  const neck = { x: cx, y: top };
  const hip = { x: cx, y: top + h * 0.45 };
  const sh = { x: cx, y: top + h * 0.1 };
  const joints: Joints = {
    head: head.center,
    neck,
    hip,
    shoulderL: sh,
    elbowL: { x: cx - h * 0.12, y: top + h * 0.25 },
    handL: { x: cx - h * 0.2, y: top + h * 0.4 },
    shoulderR: { ...sh },
    elbowR: { x: cx + h * 0.12, y: top + h * 0.25 },
    handR: { x: cx + h * 0.2, y: top + h * 0.4 },
    hipL: { ...hip },
    kneeL: { x: cx - h * 0.08, y: top + h * 0.72 },
    footL: { x: cx - h * 0.15, y: bottom },
    hipR: { ...hip },
    kneeR: { x: cx + h * 0.08, y: top + h * 0.72 },
    footR: { x: cx + h * 0.15, y: bottom },
  };
  return { skeleton: { joints, headRadius: head.r, has: { armL: true, armR: true, legL: true, legR: true }, confidence }, headPolyId, items };
}
