/**
 * StickMind engine: owns the canvas, view transform, input/tools, the render
 * loop and the living simulation. React only renders chrome around it and
 * talks to the engine through zustand stores + a few methods.
 */
import type { CharacterProfile, Item, JointId, PropRole, ShapeItem, Skeleton, StrokeItem, StrokePoint, TextItem, Vec } from './types';
import { useDoc, visibleItems } from '../store/doc';
import { useUI, currentSize } from '../store/ui';
import { useCharacter } from '../store/character';
import { bboxOverlap, clamp, dist, distToSegment, hitItem, itemBBox, resample, simplify, translateItem, uid, unionBBox, type BBox } from './geom';
import { drawItem, drawShape, drawStrokePoints } from './render';
import { pickCharacterItems, recognize } from './recognition';
import { BONES, buildRig, drawRig, poseRig, type Rig } from './rig';
import { Animator } from './animation';
import { Simulation } from './sim';
import { FLOOR_Y, SCENE_H, SCENE_W } from './physics';
import { interpretName } from './personality';
import { storage } from '../storage/db';

const BG: Record<string, { fill: string; grid: string; gridMajor: string; floor: string }> = {
  white: { fill: '#ffffff', grid: 'rgba(30,20,60,0.05)', gridMajor: 'rgba(30,20,60,0.09)', floor: 'rgba(30,20,60,0.16)' },
  paper: { fill: '#fbf8f1', grid: 'rgba(90,70,40,0.06)', gridMajor: 'rgba(90,70,40,0.11)', floor: 'rgba(90,70,40,0.2)' },
  slate: { fill: '#191822', grid: 'rgba(255,255,255,0.04)', gridMajor: 'rgba(255,255,255,0.08)', floor: 'rgba(255,255,255,0.16)' },
  blueprint: { fill: '#10335f', grid: 'rgba(255,255,255,0.06)', gridMajor: 'rgba(255,255,255,0.13)', floor: 'rgba(255,255,255,0.25)' },
};

const BONE_COLOR: Record<string, string> = {
  head: '#8b5cf6',
  torso: '#475569',
  upperArmL: '#06b6d4',
  lowerArmL: '#22d3ee',
  upperArmR: '#06b6d4',
  lowerArmR: '#22d3ee',
  thighL: '#ec4899',
  shinL: '#f472b6',
  thighR: '#ec4899',
  shinR: '#f472b6',
};

type Op =
  | { kind: 'stroke'; pts: StrokePoint[]; smooth: Vec & { p: number }; tool: 'brush' | 'pencil'; downAt: number; downPt: Vec }
  | { kind: 'shape'; a: Vec; b: Vec }
  | { kind: 'erase'; last: Vec; removed: Set<string> }
  | { kind: 'pan'; sx: number; sy: number; ox: number; oy: number }
  | { kind: 'select-move'; start: Vec; originals: Map<string, Item>; moved: boolean }
  | { kind: 'marquee'; a: Vec; b: Vec; add: boolean }
  | { kind: 'joint'; id: JointId }
  | { kind: 'grab'; what: 'char' | 'prop'; downAt: number; downPt: Vec; moved: boolean }
  | { kind: 'char'; mode: 'grab' | 'pet' | 'tickle' | 'poke'; downAt: number; downPt: Vec; start: Vec; moved: boolean; grabbed: boolean; rub: number; last: Vec; dir: number; flips: number[] }
  | { kind: 'pinch' };

export interface RigDraft {
  items: Item[];
  skeleton: Skeleton;
  headPolyId: string | null;
}

class Engine {
  canvas: HTMLCanvasElement | null = null;
  ctx: CanvasRenderingContext2D | null = null;
  private cache = document.createElement('canvas');
  private cacheKey = '';
  dpr = 1;
  w = 0;
  h = 0;
  view = { ox: 0, oy: 0, s: 1 };
  sim = new Simulation();
  rig: Rig | null = null;
  rigDraft: RigDraft | null = null;
  private previewAnim: Animator | null = null;
  private previewCanvas: HTMLCanvasElement | null = null;
  private op: Op | null = null;
  private pointers = new Map<number, { x: number; y: number }>();
  private pinch: { d: number; cx: number; cy: number; s: number; ox: number; oy: number } | null = null;
  private spaceDown = false;
  private hoverWorld: Vec | null = null;
  private hoverJoint: JointId | null = null;
  private raf = 0;
  private last = 0;
  private dirty = true;
  private selfEditing = false;
  private self<T>(fn: () => T): T {
    this.selfEditing = true;
    try {
      return fn();
    } finally {
      this.selfEditing = false;
    }
  }
  private rebuildTimer = 0;
  private clickTimes: number[] = [];
  private ro: ResizeObserver | null = null;
  private unsubs: (() => void)[] = [];
  private frame = 0;
  private fitted = false;
  private userViewAt = 0;
  private lastTickle = 0;

  constructor() {
    this.sim.onHiddenChange = () => this.invalidate();
    // eaten treats are gone for good
    this.sim.onConsumed = (ids) => {
      if (!ids.length) return;
      const set = new Set(ids);
      const doc = useDoc.getState();
      this.self(() => doc.applyTx(doc.layers.map((l) => (l.items.some((i) => set.has(i.id)) ? { ...l, items: l.items.filter((i) => !set.has(i.id)) } : l))));
    };
  }

  /** material chosen in the Play dock ('auto' = inferred from shape and ink) */
  private withMaterial<T extends Item>(it: T): T {
    const m = useUI.getState().material;
    return m === 'auto' ? it : { ...it, material: m };
  }

  // ---------------------------------------------------------------- lifecycle
  attach(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas.parentElement ?? canvas);
    this.resize();
    canvas.addEventListener('pointerdown', this.onDown);
    canvas.addEventListener('pointermove', this.onMove);
    canvas.addEventListener('pointerup', this.onUp);
    canvas.addEventListener('pointercancel', this.onUp);
    canvas.addEventListener('pointerleave', this.onLeave);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    window.addEventListener('keydown', this.onKey);
    window.addEventListener('keyup', this.onKeyUp);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.unsubs.push(
      useDoc.subscribe((s, prev) => {
        if (s.version !== prev.version || s.selection !== prev.selection) this.invalidate();
        if (s.version !== prev.version && useUI.getState().stage === 'live' && !this.selfEditing) this.scheduleRebuild();
        if (s.selection !== prev.selection) useUI.getState().set({ selectionCount: s.selection.length });
      }),
      useUI.subscribe((s, prev) => {
        if (s.background !== prev.background || s.grid !== prev.grid || s.rigging !== prev.rigging || s.tool !== prev.tool) this.invalidate();
        if (s.stage !== prev.stage) this.onStageChange(s.stage);
      }),
    );
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.loop);
  }

  detach() {
    cancelAnimationFrame(this.raf);
    const c = this.canvas;
    if (c) {
      c.removeEventListener('pointerdown', this.onDown);
      c.removeEventListener('pointermove', this.onMove);
      c.removeEventListener('pointerup', this.onUp);
      c.removeEventListener('pointercancel', this.onUp);
      c.removeEventListener('pointerleave', this.onLeave);
      c.removeEventListener('wheel', this.onWheel);
    }
    window.removeEventListener('keydown', this.onKey);
    window.removeEventListener('keyup', this.onKeyUp);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.ro?.disconnect();
    this.unsubs.forEach((u) => u());
    this.unsubs = [];
    this.canvas = null;
  }

  private hiddenAt = 0;
  private onVisibility = () => {
    // rAF pauses automatically while hidden; avoid a giant dt on return
    this.last = performance.now();
    if (document.hidden) this.hiddenAt = Date.now();
    else if (this.hiddenAt) {
      this.sim.userReturned((Date.now() - this.hiddenAt) / 1000);
      this.hiddenAt = 0;
    }
  };

  invalidate() {
    this.cacheKey = '';
    this.dirty = true;
  }

  private resize() {
    const c = this.canvas;
    if (!c) return;
    const r = (c.parentElement ?? c).getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = Math.max(1, r.width);
    this.h = Math.max(1, r.height);
    c.width = Math.round(this.w * this.dpr);
    c.height = Math.round(this.h * this.dpr);
    c.style.width = `${this.w}px`;
    c.style.height = `${this.h}px`;
    this.cache.width = c.width;
    this.cache.height = c.height;
    if (!this.fitted) {
      this.fit();
      this.fitted = true;
    }
    this.invalidate();
  }

  // ---------------------------------------------------------------- view
  fit() {
    const pad = 0.96;
    let s = Math.min(this.w / SCENE_W, this.h / SCENE_H) * pad;
    // phones: show at least ~640 world units across instead of the whole 16:9 world
    if (this.w < 760) s = Math.max(s, Math.min((this.h / SCENE_H) * pad, this.w / 640));
    let ox = (this.w - SCENE_W * s) / 2;
    const c = this.sim.creature;
    if (SCENE_W * s > this.w) ox = clamp(this.w / 2 - (c ? c.center().x : SCENE_W / 2) * s, this.w - SCENE_W * s, 0);
    let oy = (this.h - SCENE_H * s) / 2;
    // keep the ground clear of the bottom overlay controls on small screens
    if (this.w < 760) oy = Math.min(oy, this.h - FLOOR_Y * s - 56);
    this.view = { s, ox, oy };
    this.userViewAt = 0;
    useUI.getState().set({ zoom: s });
    this.invalidate();
  }

  zoomAt(factor: number, sx = this.w / 2, sy = this.h / 2) {
    const s = clamp(this.view.s * factor, 0.1, 8);
    const k = s / this.view.s;
    this.view = { s, ox: sx - (sx - this.view.ox) * k, oy: sy - (sy - this.view.oy) * k };
    useUI.getState().set({ zoom: s });
    this.invalidate();
  }

  toWorld(sx: number, sy: number): Vec {
    return { x: (sx - this.view.ox) / this.view.s, y: (sy - this.view.oy) / this.view.s };
  }
  toScreen(p: Vec): Vec {
    return { x: p.x * this.view.s + this.view.ox, y: p.y * this.view.s + this.view.oy };
  }

  private local(e: PointerEvent | WheelEvent) {
    const r = this.canvas!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  // ---------------------------------------------------------------- stage
  private awakenNext = false;
  private onStageChange(stage: 'draw' | 'live') {
    if (stage === 'live') {
      this.enterLive(this.awakenNext);
      this.awakenNext = false;
    }
    else {
      this.sim.despawn();
      useCharacter.getState().setAlive(false);
      useCharacter.getState().setStatus({ activity: 'resting in the sketch' });
      this.invalidate();
    }
  }

  private scheduleRebuild() {
    clearTimeout(this.rebuildTimer);
    this.rebuildTimer = window.setTimeout(() => {
      if (useUI.getState().stage === 'live') this.sim.rebuildWorld(visibleItems());
      this.invalidate();
    }, 120);
  }

  /** Enter the living world (from the Play tab or after awakening). */
  enterLive(awaken: boolean) {
    const p = useCharacter.getState().profile;
    if (p && !this.rig) this.rig = this.rigFromProfile(p);
    if (p && this.rig) {
      this.sim.spawn(this.rig, p.skeleton.joints.hip, awaken);
      useCharacter.getState().setAlive(true);
    } else this.sim.despawn();
    this.sim.rebuildWorld(visibleItems());
    this.invalidate();
  }

  resetScene() {
    if (useUI.getState().stage !== 'live') {
      this.fit();
      return;
    }
    this.sim.particles.list = [];
    this.enterLive(false);
  }

  rigFromProfile(p: CharacterProfile): Rig | null {
    try {
      return buildRig(p.skeleton, p.strokes, p.headItemId);
    } catch (e) {
      console.error(e);
      return null;
    }
  }

  // ---------------------------------------------------------------- bring to life
  /** Step 1: recognise the drawing and show the rig for correction. */
  bringToLife(): boolean {
    const ui = useUI.getState();
    if (ui.stage === 'live') ui.set({ stage: 'draw', view: 'canvas' });
    const doc = useDoc.getState();
    const all = visibleItems();
    let items: Item[];
    if (doc.selection.length) {
      const sel = new Set(doc.selection);
      items = all.filter((i) => sel.has(i.id) && i.kind !== 'text');
    } else items = pickCharacterItems(all);
    if (!items.length) {
      ui.toast('Draw a stickman first — a head, a body, arms and legs.', 'warn');
      return false;
    }
    const rec = recognize(items);
    if (!rec) {
      ui.toast("Couldn't find a figure in that drawing. Try a clearer stickman.", 'warn');
      return false;
    }
    this.rigDraft = { items, skeleton: rec.skeleton, headPolyId: rec.headPolyId };
    ui.set({ rigging: true, view: 'canvas', settingsOpen: false, layersOpen: false });
    if (rec.skeleton.confidence < 0.6) ui.toast('Recognition is unsure — drag the joints to fix the skeleton.', 'info');
    this.invalidate();
    return true;
  }

  /** Screen-space bounds of the figure being rigged (for placing UI around it). */
  rigScreenBox(): { x: number; y: number; w: number; h: number; stageW: number; stageH: number } | null {
    const d = this.rigDraft;
    if (!d) return null;
    const b = d.items.map(itemBBox).reduce(unionBBox);
    const a = this.toScreen({ x: b.x, y: b.y });
    return { x: a.x, y: a.y, w: b.w * this.view.s, h: b.h * this.view.s, stageW: this.w, stageH: this.h };
  }

  redetect() {
    if (!this.rigDraft) return;
    const rec = recognize(this.rigDraft.items);
    if (rec) this.rigDraft = { ...this.rigDraft, skeleton: rec.skeleton, headPolyId: rec.headPolyId };
    this.invalidate();
  }

  cancelRig() {
    this.rigDraft = null;
    useUI.getState().set({ rigging: false });
    this.invalidate();
  }

  /** Step 2: build the character and wake it up. */
  async awaken(rawName: string) {
    const draft = this.rigDraft;
    if (!draft) return;
    const name = rawName.trim().slice(0, 24) || 'Stick';
    const cs = useCharacter.getState();
    let profile = cs.profile;
    let mems = cs.memories;
    let moments = cs.moments;
    let episodes = cs.episodes;
    let isNew = false;
    if (!profile || profile.name.toLowerCase() !== name.toLowerCase()) {
      const saved = (await storage.listCharacters()).find((c) => c.name.toLowerCase() === name.toLowerCase());
      if (saved) {
        profile = saved;
        mems = await storage.loadMemories(saved.id);
        moments = await storage.loadMoments(saved.id);
        episodes = await storage.loadEpisodes(saved.id);
      } else {
        const np = interpretName(name);
        isNew = true;
        profile = {
          id: uid('c'),
          name,
          createdAt: Date.now(),
          lastSeen: Date.now(),
          traits: np.traits,
          abilities: np.abilities,
          strokes: [],
          sourceItemIds: [],
          skeleton: draft.skeleton,
          headItemId: null,
          stats: { awakenings: 0, distance: 0, jumps: 0, praise: 0 },
        };
        mems = [];
        moments = [];
        episodes = [];
      }
    }
    const redrawn = !isNew && profile.sourceItemIds.join() !== draft.items.map((i) => i.id).join();
    profile = {
      ...profile,
      name,
      strokes: JSON.parse(JSON.stringify(draft.items)),
      sourceItemIds: draft.items.map((i) => i.id),
      skeleton: draft.skeleton,
      headItemId: draft.headPolyId,
      lastSeen: Date.now(),
      stats: { ...profile.stats, awakenings: profile.stats.awakenings + 1 },
    };
    if (cs.profile && cs.profile.id !== profile.id) this.sim.saveInnerState();
    cs.setProfile(profile, mems, moments, episodes);
    cs.refreshRoster();
    if (isNew) cs.addMoment(`${name} came to life.`, 'spark');
    else if (redrawn) cs.addMoment(`${name} got a fresh new look.`, 'brush');
    this.rig = buildRig(draft.skeleton, draft.items, draft.headPolyId);
    this.rigDraft = null;
    this.previewAnim = null;
    const ui = useUI.getState();
    ui.set({ rigging: false, view: 'play', awakeningFlash: Date.now(), playing: true });
    useDoc.getState().setSelection([]);
    // stage change triggers enterLive(false); we want the awakening effect
    if (ui.stage === 'live') this.enterLive(true);
    else {
      this.awakenNext = true;
      useUI.setState({ stage: 'live' });
    }
    if (isNew) setTimeout(() => useUI.getState().toast(`${name} is alive! Tap it to praise, draw things for it to explore.`, 'magic'), 2600);
  }

  /** Restore a saved character on load. */
  restore(profile: CharacterProfile) {
    this.rig = this.rigFromProfile(profile);
    this.previewAnim = null;
  }

  forgetCharacter() {
    this.rig = null;
    this.previewAnim = null;
    this.sim.despawn();
    this.invalidate();
  }

  setPreviewCanvas(c: HTMLCanvasElement | null) {
    this.previewCanvas = c;
  }

  // ---------------------------------------------------------------- objects
  spawnObject(role: PropRole) {
    const ui = useUI.getState();
    const doc = useDoc.getState();
    const layer = doc.layers.find((l) => l.id === doc.activeLayerId);
    if (layer?.locked) return ui.toast('The active layer is locked.', 'warn');
    const c = this.sim.creature;
    const cx = c ? c.center().x : SCENE_W / 2;
    const side = Math.random() < 0.5 ? -1 : 1;
    const rx = clamp(cx + side * (180 + Math.random() * 260), 80, SCENE_W - 80);
    let s: ShapeItem;
    const base = { id: uid('i'), kind: 'shape' as const, color: ui.color, opacity: 1, size: 4, fill: false, role, ...(ui.material !== 'auto' && role !== 'treat' ? { material: ui.material } : {}) };
    switch (role) {
      case 'box':
        s = { ...base, shape: 'rect', x1: rx - 36, y1: FLOOR_Y - 330, x2: rx + 36, y2: FLOOR_Y - 258 };
        break;
      case 'ball':
        s = { ...base, shape: 'ellipse', x1: rx - 28, y1: FLOOR_Y - 330, x2: rx + 28, y2: FLOOR_Y - 274 };
        break;
      case 'platform': {
        const y = FLOOR_Y - 150 - Math.random() * 160;
        s = { ...base, shape: 'rect', x1: rx - 110, y1: y, x2: rx + 110, y2: y + 14, fill: true };
        break;
      }
      case 'wall':
        s = { ...base, shape: 'rect', x1: rx - 12, y1: FLOOR_Y - 190, x2: rx + 12, y2: FLOOR_Y, fill: true };
        break;
      case 'obstacle':
        s = { ...base, shape: 'triangle', x1: rx - 36, y1: FLOOR_Y - 52, x2: rx + 36, y2: FLOOR_Y };
        break;
      case 'treat':
        s = { ...base, shape: 'ellipse', color: '#65a30d', x1: rx - 16, y1: FLOOR_Y - 300, x2: rx + 16, y2: FLOOR_Y - 268, material: 'food' };
        break;
    }
    this.self(() => doc.addItem(s));
    if (ui.stage === 'live') this.sim.spawnRole([s]);
  }

  // ---------------------------------------------------------------- text
  commitText(text: string) {
    const ui = useUI.getState();
    const te = ui.textEdit;
    ui.set({ textEdit: null });
    if (!te || !text.trim()) return;
    const item: TextItem = { id: uid('i'), kind: 'text', x: te.wx, y: te.wy, text: text.replace(/\s+$/, ''), size: te.size, color: ui.color, opacity: ui.opacity };
    this.self(() => useDoc.getState().addItem(item));
  }

  // ---------------------------------------------------------------- input
  private activeLayerWritable() {
    const d = useDoc.getState();
    const l = d.layers.find((x) => x.id === d.activeLayerId);
    if (!l) return false;
    if (l.locked || !l.visible) {
      useUI.getState().toast(l.locked ? 'This layer is locked — unlock it in Layers.' : 'This layer is hidden.', 'warn');
      return false;
    }
    return true;
  }

  private onDown = (e: PointerEvent) => {
    const c = this.canvas!;
    const ui = useUI.getState();
    if (ui.textEdit) {
      // clicking elsewhere commits text via blur
      return;
    }
    // suppress compatibility mouse events (prevents focus loss, e.g. for the text editor)
    e.preventDefault();
    c.setPointerCapture(e.pointerId);
    const sp = this.local(e);
    this.pointers.set(e.pointerId, sp);
    this.dirty = true;
    if (this.pointers.size === 2) {
      // start pinch: cancel any op (drop in-progress stroke)
      if (this.op?.kind === 'select-move' || this.op?.kind === 'erase') useDoc.getState().endTx();
      const [a, b] = [...this.pointers.values()];
      this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, s: this.view.s, ox: this.view.ox, oy: this.view.oy };
      this.op = { kind: 'pinch' };
      return;
    }
    if (this.pointers.size > 2) return;
    const wp = this.toWorld(sp.x, sp.y);
    const live = ui.stage === 'live';

    // panning: middle button, space, or hand tool on empty canvas
    if (e.button === 1 || this.spaceDown) {
      this.op = { kind: 'pan', sx: sp.x, sy: sp.y, ox: this.view.ox, oy: this.view.oy };
      return;
    }
    if (e.button === 2) return;

    if (ui.rigging) {
      const j = this.jointAt(sp);
      this.op = j ? { kind: 'joint', id: j } : { kind: 'pan', sx: sp.x, sy: sp.y, ox: this.view.ox, oy: this.view.oy };
      return;
    }

    if (live && (ui.tool === 'move' || ui.tool === 'select') && this.sim.hitCharacter(wp)) {
      this.op = { kind: 'char', mode: ui.handMode, downAt: performance.now(), downPt: sp, start: wp, moved: false, grabbed: false, rub: 0, last: wp, dir: 0, flips: [] };
      return;
    }
    if (live && (ui.tool === 'move' || ui.tool === 'select')) {
      const g = this.sim.grabAt(wp);
      if (g) {
        this.op = { kind: 'grab', what: g, downAt: performance.now(), downPt: sp, moved: false };
        return;
      }
      if (ui.tool === 'move') this.op = { kind: 'pan', sx: sp.x, sy: sp.y, ox: this.view.ox, oy: this.view.oy };
      return;
    }

    const pressure = e.pointerType === 'pen' ? e.pressure || 0.5 : 0.5;
    switch (ui.tool) {
      case 'move':
        this.op = { kind: 'pan', sx: sp.x, sy: sp.y, ox: this.view.ox, oy: this.view.oy };
        break;
      case 'brush':
      case 'pencil':
        if (!this.activeLayerWritable()) return;
        this.op = { kind: 'stroke', tool: ui.tool, pts: [{ ...wp, p: pressure }], smooth: { ...wp, p: pressure }, downAt: performance.now(), downPt: sp };
        break;
      case 'shape':
        if (!this.activeLayerWritable()) return;
        this.op = { kind: 'shape', a: wp, b: wp };
        break;
      case 'eraser':
        useDoc.getState().beginTx();
        this.op = { kind: 'erase', last: wp, removed: new Set() };
        this.eraseAt(wp, wp, this.op.removed);
        break;
      case 'text': {
        if (!this.activeLayerWritable()) return;
        const size = ui.sizes.text;
        ui.set({ textEdit: { wx: wp.x, wy: wp.y - size * 0.1, sx: sp.x, sy: sp.y, size } });
        break;
      }
      case 'select': {
        const doc = useDoc.getState();
        const hit = this.itemAt(wp);
        if (hit) {
          let sel = doc.selection;
          if (e.shiftKey) sel = sel.includes(hit.id) ? sel.filter((i) => i !== hit.id) : [...sel, hit.id];
          else if (!sel.includes(hit.id)) sel = [hit.id];
          doc.setSelection(sel);
          const originals = new Map<string, Item>();
          for (const l of doc.layers) for (const it of l.items) if (sel.includes(it.id) && !l.locked) originals.set(it.id, it);
          doc.beginTx();
          this.op = { kind: 'select-move', start: wp, originals, moved: false };
        } else {
          if (!e.shiftKey) doc.setSelection([]);
          this.op = { kind: 'marquee', a: wp, b: wp, add: e.shiftKey };
        }
        break;
      }
    }
  };

  private onMove = (e: PointerEvent) => {
    const sp = this.local(e);
    const wp = this.toWorld(sp.x, sp.y);
    this.hoverWorld = wp;
    const ui = useUI.getState();
    if (ui.stage === 'live') this.sim.setCursor(wp, this.sim.time);
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, sp);
    if (ui.rigging && !this.op) {
      const j = this.jointAt(sp);
      if (j !== this.hoverJoint) {
        this.hoverJoint = j;
        this.canvas!.style.cursor = j ? 'grab' : '';
      }
    }
    this.dirty = true;
    const op = this.op;
    if (!op) return;
    switch (op.kind) {
      case 'pinch': {
        if (this.pointers.size < 2 || !this.pinch) return;
        const [a, b] = [...this.pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const cx = (a.x + b.x) / 2,
          cy = (a.y + b.y) / 2;
        const P = this.pinch;
        const s = clamp((P.s * d) / Math.max(1, P.d), 0.1, 8);
        const k = s / P.s;
        this.view = { s, ox: cx - (P.cx - P.ox) * k, oy: cy - (P.cy - P.oy) * k };
        this.userViewAt = performance.now();
        useUI.getState().set({ zoom: s });
        this.invalidate();
        return;
      }
      case 'pan':
        this.userViewAt = performance.now();
        this.view.ox = op.ox + (sp.x - op.sx);
        this.view.oy = op.oy + (sp.y - op.sy);
        this.invalidate();
        return;
      case 'stroke': {
        const evs = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
        const list = evs.length ? evs : [e];
        const k = op.tool === 'pencil' ? 0.9 : 1 - ui.smoothing * 0.82;
        for (const ce of list) {
          const lp = this.local(ce);
          const w = this.toWorld(lp.x, lp.y);
          const pr = ce.pointerType === 'pen' ? ce.pressure || 0.5 : 0.5;
          op.smooth = { x: op.smooth.x + (w.x - op.smooth.x) * k, y: op.smooth.y + (w.y - op.smooth.y) * k, p: op.smooth.p + (pr - op.smooth.p) * 0.4 };
          const lastP = op.pts[op.pts.length - 1];
          if (dist(lastP, op.smooth) > 0.8 / this.view.s) op.pts.push({ ...op.smooth });
        }
        if (ui.stage === 'live') this.sim.penAt(wp);
        return;
      }
      case 'shape':
        op.b = wp;
        if (e.shiftKey) {
          const dx = wp.x - op.a.x,
            dy = wp.y - op.a.y;
          if (ui.shapeType === 'line') {
            const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
            const l = Math.hypot(dx, dy);
            op.b = { x: op.a.x + Math.cos(ang) * l, y: op.a.y + Math.sin(ang) * l };
          } else {
            const m = Math.max(Math.abs(dx), Math.abs(dy));
            op.b = { x: op.a.x + Math.sign(dx || 1) * m, y: op.a.y + Math.sign(dy || 1) * m };
          }
        }
        return;
      case 'erase':
        this.eraseAt(op.last, wp, op.removed);
        op.last = wp;
        return;
      case 'select-move': {
        const dx = wp.x - op.start.x,
          dy = wp.y - op.start.y;
        if (!op.moved && Math.hypot(dx, dy) * this.view.s < 3) return;
        op.moved = true;
        const doc = useDoc.getState();
        doc.applyTx(doc.layers.map((l) => (l.items.some((i) => op.originals.has(i.id)) ? { ...l, items: l.items.map((i) => (op.originals.has(i.id) ? translateItem(op.originals.get(i.id)!, dx, dy) : i)) } : l)));
        return;
      }
      case 'marquee':
        op.b = wp;
        return;
      case 'joint': {
        if (this.rigDraft) this.rigDraft.skeleton.joints[op.id] = wp;
        this.invalidate();
        return;
      }
      case 'grab': {
        if (Math.hypot(sp.x - op.downPt.x, sp.y - op.downPt.y) > 6) op.moved = true;
        this.sim.dragTo(wp);
        return;
      }
      case 'char': {
        if (Math.hypot(sp.x - op.downPt.x, sp.y - op.downPt.y) > 6) op.moved = true;
        const now = performance.now();
        if (op.mode === 'grab') {
          if (op.moved && !op.grabbed) op.grabbed = !!this.sim.grabAt(op.start);
          if (op.grabbed) this.sim.dragTo(wp);
        } else if (op.mode === 'pet' && this.sim.hitCharacter(wp)) {
          op.rub += dist(wp, op.last);
          if (op.rub > 70) {
            op.rub = 0;
            this.sim.pet();
          }
        } else if (op.mode === 'tickle' && this.sim.hitCharacter(wp)) {
          const d = Math.sign(wp.x - op.last.x);
          if (d && d !== op.dir) {
            if (op.dir) op.flips.push(now);
            op.dir = d;
          }
          op.flips = op.flips.filter((t) => now - t < 600);
          if (op.flips.length >= 3 && now - this.lastTickle > 450) {
            op.flips = [];
            this.lastTickle = now;
            this.sim.tickle();
          }
        }
        op.last = wp;
        return;
      }
    }
  };

  private onUp = (e: PointerEvent) => {
    this.pointers.delete(e.pointerId);
    const op = this.op;
    this.dirty = true;
    if (op?.kind === 'pinch') {
      if (this.pointers.size === 0) {
        this.op = null;
        this.pinch = null;
      }
      return;
    }
    this.op = null;
    if (!op) return;
    const ui = useUI.getState();
    const doc = useDoc.getState();
    switch (op.kind) {
      case 'stroke': {
        const isClick = performance.now() - op.downAt < 280 && op.pts.length < 6;
        if (ui.stage === 'live' && isClick && this.sim.hitCharacter(op.pts[0])) {
          this.clickCharacter();
          return;
        }
        let pts = op.pts;
        const lp = this.local(e);
        const end = this.toWorld(lp.x, lp.y);
        if (pts.length > 1 && dist(pts[pts.length - 1], end) < 20 / this.view.s) pts.push({ ...end, p: op.smooth.p });
        pts = resample(pts, 1.6);
        if (op.tool === 'pencil') pts = simplify(pts, 0.25);
        const item: StrokeItem = this.withMaterial<StrokeItem>({ id: uid('i'), kind: 'stroke', tool: op.tool, color: ui.color, size: ui.sizes[op.tool], opacity: ui.opacity, points: pts.map((p) => ({ x: +p.x.toFixed(2), y: +p.y.toFixed(2), p: +p.p.toFixed(2) })) });
        this.self(() => doc.addItem(item));
        if (ui.stage === 'live') this.sim.addDrawn([item]);
        return;
      }
      case 'shape': {
        if (dist(op.a, op.b) * this.view.s < 3) return;
        const item: ShapeItem = this.withMaterial<ShapeItem>({ id: uid('i'), kind: 'shape', shape: ui.shapeType, x1: op.a.x, y1: op.a.y, x2: op.b.x, y2: op.b.y, size: ui.sizes.shape, fill: ui.shapeFill, color: ui.color, opacity: ui.opacity });
        this.self(() => doc.addItem(item));
        if (ui.stage === 'live') this.sim.addDrawn([item]);
        return;
      }
      case 'erase':
        this.self(() => doc.endTx());
        return;
      case 'select-move':
        doc.endTx();
        return;
      case 'marquee': {
        const r = rectOf(op.a, op.b);
        if (r.w * this.view.s < 3 && r.h * this.view.s < 3) return;
        const ids: string[] = op.add ? [...doc.selection] : [];
        for (const l of doc.layers) {
          if (!l.visible || l.locked) continue;
          for (const it of l.items) if (bboxOverlap(itemBBox(it), r) && !ids.includes(it.id)) ids.push(it.id);
        }
        doc.setSelection(ids);
        return;
      }
      case 'grab': {
        this.sim.release();
        return;
      }
      case 'char': {
        if (op.grabbed) {
          this.sim.release();
          return;
        }
        const quick = !op.moved && performance.now() - op.downAt < 400;
        if (!quick) return;
        if (op.mode === 'poke') this.sim.poke();
        else this.clickCharacter();
        return;
      }
    }
  };

  private onLeave = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && !this.op) {
      this.hoverWorld = null;
      this.sim.setCursor(null, this.sim.time);
      this.dirty = true;
    }
  };

  /** tap = attention, double tap = praise, rapid repeated taps = poking */
  private clickCharacter() {
    const now = performance.now();
    this.clickTimes = this.clickTimes.filter((t) => now - t < 1200);
    this.clickTimes.push(now);
    const n = this.clickTimes.length;
    if (n >= 3) this.sim.poke(0.8);
    else if (n === 2 && now - this.clickTimes[0] < 420) this.sim.praise();
    else this.sim.tap();
  }

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const sp = this.local(e);
    this.userViewAt = performance.now();
    if (e.ctrlKey || e.metaKey) {
      this.zoomAt(Math.exp(-e.deltaY * 0.0045), sp.x, sp.y);
    } else {
      this.view.ox -= e.deltaX;
      this.view.oy -= e.deltaY;
      this.invalidate();
    }
  };

  private onKey = (e: KeyboardEvent) => {
    const tgt = e.target as HTMLElement;
    if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable)) return;
    const ui = useUI.getState();
    const doc = useDoc.getState();
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) doc.redo();
      else doc.undo();
      return;
    }
    if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      doc.redo();
      return;
    }
    if (e.key === ' ') {
      this.spaceDown = true;
      if (this.canvas) this.canvas.style.cursor = 'grab';
      e.preventDefault();
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && doc.selection.length) {
      doc.removeItems(doc.selection);
      return;
    }
    if (e.key === 'Escape') {
      if (ui.rigging) this.cancelRig();
      doc.setSelection([]);
      ui.set({ settingsOpen: false, layersOpen: false });
      return;
    }
    if (mod) return;
    const map: Record<string, Parameters<typeof ui.setTool>[0]> = { b: 'brush', p: 'pencil', e: 'eraser', u: 'shape', r: 'shape', t: 'text', v: 'select', h: 'move' };
    const k = e.key.toLowerCase();
    if (map[k]) {
      useUI.setState({ tool: map[k], layersOpen: false });
      return;
    }
    if (k === 'g') ui.set({ grid: !ui.grid });
    if (k === '[') ui.setSize(Math.max(1, currentSize() - 1));
    if (k === ']') ui.setSize(Math.min(80, currentSize() + 1));
    if (k === '0') this.fit();
    if (k === '=' || k === '+') this.zoomAt(1.2);
    if (k === '-') this.zoomAt(1 / 1.2);
  };

  private onKeyUp = (e: KeyboardEvent) => {
    if (e.key === ' ') {
      this.spaceDown = false;
      if (this.canvas) this.canvas.style.cursor = '';
    }
  };

  private itemAt(p: Vec): Item | null {
    const tol = 6 / this.view.s;
    const layers = useDoc.getState().layers;
    for (let li = layers.length - 1; li >= 0; li--) {
      const l = layers[li];
      if (!l.visible || l.locked) continue;
      for (let i = l.items.length - 1; i >= 0; i--) if (hitItem(l.items[i], p, tol)) return l.items[i];
    }
    return null;
  }

  private eraseAt(a: Vec, b: Vec, removed: Set<string>) {
    const ui = useUI.getState();
    const r = ui.sizes.eraser / 2 / Math.max(0.35, this.view.s) + 1;
    const live = ui.stage === 'live';
    const samples: Vec[] = [];
    const d = dist(a, b);
    const n = Math.max(1, Math.ceil(d / (r * 0.5)));
    for (let i = 0; i <= n; i++) samples.push({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n });
    const doc = useDoc.getState();
    if (live) return this.liveErase(samples, r, removed);
    let changed = false;
    const layers = doc.layers.map((l) => {
      if (!l.visible || l.locked) return l;
      let touched = false;
      const out: Item[] = [];
      for (const it of l.items) {
        const box = itemBBox(it);
        const near = samples.some((s) => s.x > box.x - r && s.x < box.x + box.w + r && s.y > box.y - r && s.y < box.y + box.h + r);
        if (!near) {
          out.push(it);
          continue;
        }
        if (it.kind === 'stroke' && !live) {
          // split the stroke around erased points
          const keep = it.points.map((p) => !samples.some((s) => dist(p, s) <= r + it.size / 2));
          if (keep.every(Boolean)) {
            out.push(it);
            continue;
          }
          touched = true;
          let run: StrokePoint[] = [];
          let first = true;
          const flush = () => {
            if (run.length >= 2) {
              out.push({ ...it, id: first ? it.id : uid('i'), points: run });
              first = false;
            }
            run = [];
          };
          it.points.forEach((p, i) => (keep[i] ? run.push(p) : flush()));
          flush();
          if (first) removed.add(it.id);
        } else {
          const hit = samples.some((s) => hitItem(it, s, r));
          if (hit) {
            touched = true;
            removed.add(it.id);
          } else out.push(it);
        }
      }
      if (!touched) return l;
      changed = true;
      return { ...l, items: out };
    });
    if (changed) doc.applyTx(layers);
  }

  /** In Play the eraser removes whole objects where they are *now*. */
  private liveErase(samples: Vec[], r: number, removed: Set<string>) {
    const ids = new Set<string>();
    for (const p of this.sim.physics.props) {
      const bb = this.sim.physics.aabb(p);
      if (samples.some((s) => s.x > bb.x - r && s.x < bb.x + bb.w + r && s.y > bb.y - r && s.y < bb.y + bb.h + r)) {
        // static props: require a real hit on the drawing, not just the bounding box
        if (p.isStatic && !p.items.some((it) => samples.some((s) => hitItem(it, s, r)))) continue;
        p.itemIds.forEach((id) => ids.add(id));
      }
    }
    const charIds = new Set(useCharacter.getState().profile?.sourceItemIds ?? []);
    const doc = useDoc.getState();
    for (const l of doc.layers) {
      if (!l.visible || l.locked) continue;
      for (const it of l.items) if (it.kind === 'text' && samples.some((s) => hitItem(it, s, r))) ids.add(it.id);
    }
    for (const id of charIds) ids.delete(id);
    const locked = new Set(doc.layers.filter((l) => l.locked).flatMap((l) => l.items.map((i) => i.id)));
    const fresh = [...ids].filter((id) => !removed.has(id) && !locked.has(id));
    if (!fresh.length) return;
    fresh.forEach((id) => removed.add(id));
    const set = new Set(fresh);
    this.self(() => doc.applyTx(doc.layers.map((l) => (l.items.some((i) => set.has(i.id)) ? { ...l, items: l.items.filter((i) => !set.has(i.id)) } : l))));
    this.sim.removeItems(set);
  }

  private jointAt(sp: Vec): JointId | null {
    const d = this.rigDraft;
    if (!d) return null;
    let best: JointId | null = null;
    let bd = 16;
    for (const [k, v] of Object.entries(d.skeleton.joints) as [JointId, Vec][]) {
      const s = this.toScreen(v);
      const dd = Math.hypot(s.x - sp.x, s.y - sp.y);
      if (dd < bd) {
        bd = dd;
        best = k;
      }
    }
    return best;
  }

  // ---------------------------------------------------------------- loop
  private loop = (now: number) => {
    this.raf = requestAnimationFrame(this.loop);
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.frame++;
    const ui = useUI.getState();
    const live = ui.stage === 'live';
    if (live && ui.playing && !document.hidden) {
      this.sim.update(dt * ui.speed);
      this.dirty = true;
      this.followCamera(dt, now);
    }
    const op = this.op;
    if (op?.kind === 'char' && op.mode === 'grab' && !op.grabbed && !op.moved && performance.now() - op.downAt > 550) op.grabbed = !!this.sim.grabAt(op.start);
    if (this.dirty) {
      this.render();
      this.dirty = live && ui.playing;
    }
    // sidebar preview (~30fps)
    if (this.previewCanvas && this.frame % 2 === 0) this.renderPreview(dt * 2);
  };

  /** When the world is wider than the screen (phones), keep the character in view. */
  private followCamera(dt: number, now: number) {
    const c = this.sim.creature;
    const s = this.view.s;
    if (!c || SCENE_W * s <= this.w + 2 || this.op || now - this.userViewAt < 3500) return;
    const target = clamp(this.w / 2 - c.center().x * s, this.w - SCENE_W * s, 0);
    const d = target - this.view.ox;
    if (Math.abs(d) < 0.5) return;
    this.view.ox += d * Math.min(1, dt * 2.5);
    this.cacheKey = '';
  }

  private renderCache(hidden: Set<string>, dimIds?: Set<string>) {
    const c = this.cache.getContext('2d')!;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.cache.width, this.cache.height);
    c.setTransform(this.dpr * this.view.s, 0, 0, this.dpr * this.view.s, this.dpr * this.view.ox, this.dpr * this.view.oy);
    const vis = this.visibleWorldRect();
    for (const l of useDoc.getState().layers) {
      if (!l.visible) continue;
      for (const it of l.items) {
        if (hidden.has(it.id)) continue;
        if (!bboxOverlap(itemBBox(it), vis, 20)) continue;
        drawItem(c, it, dimIds && !dimIds.has(it.id) ? 0.25 : 1);
      }
    }
  }

  private visibleWorldRect(): BBox {
    const a = this.toWorld(0, 0),
      b = this.toWorld(this.w, this.h);
    return { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
  }

  private render() {
    const ctx = this.ctx;
    if (!ctx) return;
    const ui = useUI.getState();
    const live = ui.stage === 'live';
    const bg = BG[ui.background] ?? BG.white;
    const { s, ox, oy } = this.view;
    const dpr = this.dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = bg.fill;
    ctx.fillRect(0, 0, this.w, this.h);
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * ox, dpr * oy);

    // outside-the-world tint while living
    if (live) {
      ctx.fillStyle = ui.background === 'slate' || ui.background === 'blueprint' ? 'rgba(0,0,0,0.18)' : 'rgba(40,30,80,0.035)';
      const v = this.visibleWorldRect();
      ctx.fillRect(v.x, v.y, -v.x, v.h);
      ctx.fillRect(SCENE_W, v.y, v.x + v.w - SCENE_W, v.h);
      ctx.fillRect(0, FLOOR_Y, SCENE_W, v.y + v.h - FLOOR_Y);
    }
    if (ui.grid) this.drawGrid(ctx, bg.grid, bg.gridMajor);
    // ground line
    ctx.save();
    ctx.strokeStyle = bg.floor;
    ctx.lineWidth = 1.5 / s;
    if (!live) ctx.setLineDash([6 / s, 8 / s]);
    ctx.beginPath();
    ctx.moveTo(0, FLOOR_Y);
    ctx.lineTo(SCENE_W, FLOOR_Y);
    ctx.stroke();
    ctx.restore();

    // cached document layer
    const rigging = ui.rigging && this.rigDraft;
    const hidden = live ? this.sim.hidden : rigging ? new Set(this.rigDraft!.items.map((i) => i.id)) : EMPTY;
    const key = `${useDoc.getState().version}|${s}|${ox}|${oy}|${this.w}|${this.h}|${[...hidden].length}|${live}|${!!rigging}`;
    if (key !== this.cacheKey) {
      this.renderCache(hidden, rigging ? new Set() : undefined);
      this.cacheKey = key;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.cache, 0, 0);
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * ox, dpr * oy);

    if (live) this.sim.render(ctx);
    if (rigging) this.drawRigOverlay(ctx);

    // in-progress operations
    const op = this.op;
    if (op?.kind === 'stroke') drawStrokePoints(ctx, op.pts, { color: ui.color, size: ui.sizes[op.tool], opacity: ui.opacity, tool: op.tool });
    if (op?.kind === 'shape')
      drawShape(ctx, { id: '', kind: 'shape', shape: ui.shapeType, x1: op.a.x, y1: op.a.y, x2: op.b.x, y2: op.b.y, size: ui.sizes.shape, fill: ui.shapeFill, color: ui.color, opacity: ui.opacity });
    if (op?.kind === 'marquee') {
      const r = rectOf(op.a, op.b);
      ctx.fillStyle = 'rgba(139,92,246,0.08)';
      ctx.strokeStyle = 'rgba(139,92,246,0.8)';
      ctx.lineWidth = 1 / s;
      ctx.setLineDash([4 / s, 4 / s]);
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.strokeRect(r.x, r.y, r.w, r.h);
      ctx.setLineDash([]);
    }

    // selection outline
    const sel = useDoc.getState().selection;
    if (sel.length && !live) {
      const set = new Set(sel);
      let box: BBox | null = null;
      for (const l of useDoc.getState().layers) for (const it of l.items) if (set.has(it.id)) box = box ? unionBBox(box, itemBBox(it)) : itemBBox(it);
      if (box) {
        const p = 6 / s;
        ctx.strokeStyle = '#8b5cf6';
        ctx.lineWidth = 1.5 / s;
        ctx.setLineDash([5 / s, 4 / s]);
        ctx.strokeRect(box.x - p, box.y - p, box.w + p * 2, box.h + p * 2);
        ctx.setLineDash([]);
        ctx.fillStyle = '#fff';
        for (const [cx, cy] of [
          [box.x - p, box.y - p],
          [box.x + box.w + p, box.y - p],
          [box.x - p, box.y + box.h + p],
          [box.x + box.w + p, box.y + box.h + p],
        ]) {
          ctx.beginPath();
          ctx.arc(cx, cy, 3.5 / s, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    }

    // eraser cursor
    if (ui.tool === 'eraser' && this.hoverWorld && !ui.rigging) {
      const r = ui.sizes.eraser / 2 / Math.max(0.35, s) + 1;
      ctx.strokeStyle = 'rgba(139,92,246,0.7)';
      ctx.lineWidth = 1.2 / s;
      ctx.beginPath();
      ctx.arc(this.hoverWorld.x, this.hoverWorld.y, r, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  private drawGrid(ctx: CanvasRenderingContext2D, minor: string, major: string) {
    const v = this.visibleWorldRect();
    const step = this.view.s < 0.35 ? 80 : 40;
    ctx.lineWidth = 1 / this.view.s;
    const x0 = Math.floor(v.x / step) * step,
      y0 = Math.floor(v.y / step) * step;
    for (const pass of [0, 1]) {
      ctx.strokeStyle = pass ? major : minor;
      ctx.beginPath();
      for (let x = x0; x < v.x + v.w; x += step) {
        if ((Math.round(x / step) % 5 === 0) !== !!pass) continue;
        ctx.moveTo(x, v.y);
        ctx.lineTo(x, v.y + v.h);
      }
      for (let y = y0; y < v.y + v.h; y += step) {
        if ((Math.round(y / step) % 5 === 0) !== !!pass) continue;
        ctx.moveTo(v.x, y);
        ctx.lineTo(v.x + v.w, y);
      }
      ctx.stroke();
    }
  }

  private drawRigOverlay(ctx: CanvasRenderingContext2D) {
    const d = this.rigDraft!;
    const j = d.skeleton.joints;
    const s = this.view.s;
    // colour the drawing by the bone each part will follow
    const segs = BONES.map((b) => ({ id: b.id, a: j[b.a], b: j[b.b], ok: !b.limb || d.skeleton.has[b.limb] }));
    const head = j.head;
    for (const it of d.items) {
      const pts = it.kind === 'stroke' ? it.points : resample(itemPointsSimple(it), 3);
      const isHead = it.id === d.headPolyId;
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(2, (it.kind === 'text' ? 2 : it.size) + 1);
      for (let i = 1; i < pts.length; i++) {
        const p = pts[i];
        let bone = 'head';
        if (!isHead && dist(p, head) > d.skeleton.headRadius * 1.15) {
          let bd = Infinity;
          for (const sg of segs) {
            if (!sg.ok || sg.id === 'head') continue;
            const dd = distToSegment(p, sg.a, sg.b);
            if (dd < bd) {
              bd = dd;
              bone = sg.id;
            }
          }
        }
        ctx.strokeStyle = BONE_COLOR[bone];
        ctx.beginPath();
        ctx.moveTo(pts[i - 1].x, pts[i - 1].y);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
      }
    }
    // bones
    ctx.lineCap = 'round';
    for (const sg of segs) {
      ctx.strokeStyle = sg.ok ? 'rgba(124,58,237,0.55)' : 'rgba(124,58,237,0.25)';
      ctx.lineWidth = 3 / s;
      ctx.setLineDash(sg.ok ? [] : [4 / s, 5 / s]);
      ctx.beginPath();
      ctx.moveTo(sg.a.x, sg.a.y);
      ctx.lineTo(sg.b.x, sg.b.y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.strokeStyle = 'rgba(124,58,237,0.5)';
    ctx.lineWidth = 1.5 / s;
    ctx.beginPath();
    ctx.arc(head.x, head.y, d.skeleton.headRadius, 0, Math.PI * 2);
    ctx.stroke();
    // joints
    for (const [k, v] of Object.entries(j) as [JointId, Vec][]) {
      const hov = this.hoverJoint === k || (this.op?.kind === 'joint' && this.op.id === k);
      const r = (hov ? 8 : 5.5) / s;
      ctx.fillStyle = hov ? '#7c3aed' : '#ffffff';
      ctx.strokeStyle = '#7c3aed';
      ctx.lineWidth = 2 / s;
      ctx.beginPath();
      ctx.arc(v.x, v.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (hov) {
        ctx.font = `${12 / s}px Inter Variable, system-ui, sans-serif`;
        ctx.fillStyle = '#4c1d95';
        ctx.fillText(JOINT_LABEL[k], v.x + 12 / s, v.y - 10 / s);
      }
    }
  }

  private renderPreview(dt: number) {
    const cv = this.previewCanvas!;
    const g = cv.getContext('2d');
    if (!g) return;
    const w = cv.clientWidth,
      h = cv.clientHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (cv.width !== Math.round(w * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const ui = useUI.getState();
    if (ui.stage === 'live' && this.sim.creature) {
      this.sim.renderPreview(g, w, h);
      return;
    }
    const rig = this.rig;
    if (!rig || !useCharacter.getState().profile) return;
    if (!this.previewAnim) this.previewAnim = new Animator(rig);
    const pose = this.previewAnim.update(dt, { vx: 0, vy: 0, grounded: true, look: 0, energy: 1 }, 0);
    poseRig(rig, pose, { x: 0, y: 0 }, 1);
    const sc = Math.min((h * 0.78) / rig.height, (w * 0.5) / Math.max(rig.width * 2, 1));
    g.save();
    g.translate(w / 2, h * 0.9);
    g.scale(sc, sc);
    g.translate(0, -rig.ground);
    drawRig(g, rig, 0.9, '#ece8ff');
    g.restore();
  }
}

const EMPTY = new Set<string>();

const JOINT_LABEL: Record<JointId, string> = {
  head: 'Head',
  neck: 'Neck',
  hip: 'Hip',
  shoulderL: 'Shoulder',
  elbowL: 'Elbow',
  handL: 'Hand',
  shoulderR: 'Shoulder',
  elbowR: 'Elbow',
  handR: 'Hand',
  hipL: 'Hip (leg)',
  kneeL: 'Knee',
  footL: 'Foot',
  hipR: 'Hip (leg)',
  kneeR: 'Knee',
  footR: 'Foot',
};

function rectOf(a: Vec, b: Vec): BBox {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

function itemPointsSimple(it: Item): StrokePoint[] {
  if (it.kind === 'shape') {
    const s = it;
    const x0 = Math.min(s.x1, s.x2),
      x1 = Math.max(s.x1, s.x2),
      y0 = Math.min(s.y1, s.y2),
      y1 = Math.max(s.y1, s.y2);
    if (s.shape === 'ellipse') {
      const out: StrokePoint[] = [];
      for (let i = 0; i <= 32; i++) {
        const a = (i / 32) * Math.PI * 2;
        out.push({ x: (x0 + x1) / 2 + (Math.cos(a) * (x1 - x0)) / 2, y: (y0 + y1) / 2 + (Math.sin(a) * (y1 - y0)) / 2, p: 0.5 });
      }
      return out;
    }
    if (s.shape === 'line') return [{ x: s.x1, y: s.y1, p: 0.5 }, { x: s.x2, y: s.y2, p: 0.5 }];
    return [
      { x: x0, y: y0, p: 0.5 },
      { x: x1, y: y0, p: 0.5 },
      { x: x1, y: y1, p: 0.5 },
      { x: x0, y: y1, p: 0.5 },
      { x: x0, y: y0, p: 0.5 },
    ];
  }
  return [];
}

export const engine = new Engine();
