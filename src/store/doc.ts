import { create } from 'zustand';
import type { DocState, Item, Layer } from '../engine/types';
import { uid } from '../engine/geom';

const MAX_HISTORY = 120;

export function defaultDoc(): DocState {
  const id = uid('L');
  return { layers: [{ id, name: 'Layer 1', visible: true, locked: false, items: [] }], activeLayerId: id };
}

interface DocStore extends DocState {
  past: Layer[][];
  future: Layer[][];
  selection: string[];
  /** bumps whenever drawable content changes; engine uses it to invalidate caches */
  version: number;
  commit: (layers: Layer[]) => void;
  addItem: (item: Item, layerId?: string) => void;
  addItems: (items: Item[], layerId?: string) => void;
  removeItems: (ids: string[]) => void;
  replaceItems: (changes: Map<string, Item[]>) => void;
  undo: () => void;
  redo: () => void;
  setSelection: (ids: string[]) => void;
  addLayer: () => void;
  deleteLayer: (id: string) => void;
  updateLayer: (id: string, patch: Partial<Omit<Layer, 'items' | 'id'>>) => void;
  setActiveLayer: (id: string) => void;
  moveLayer: (id: string, dir: -1 | 1) => void;
  clearLayer: (id: string) => void;
  load: (doc: DocState) => void;
  /** transactions: many live edits, one undo step */
  beginTx: () => void;
  applyTx: (layers: Layer[]) => void;
  endTx: () => void;
}

let txBase: Layer[] | null = null;

export const useDoc = create<DocStore>((set, get) => ({
  ...defaultDoc(),
  past: [],
  future: [],
  selection: [],
  version: 0,

  commit: (layers) => {
    const { layers: cur, past, version } = get();
    const np = past.length >= MAX_HISTORY ? past.slice(past.length - MAX_HISTORY + 1) : past.slice();
    np.push(cur);
    set({ layers, past: np, future: [], version: version + 1 });
  },

  addItem: (item, layerId) => get().addItems([item], layerId),

  addItems: (items, layerId) => {
    const { layers, activeLayerId } = get();
    const lid = layerId ?? activeLayerId;
    get().commit(layers.map((l) => (l.id === lid ? { ...l, items: [...l.items, ...items] } : l)));
  },

  removeItems: (ids) => {
    if (!ids.length) return;
    const s = new Set(ids);
    const { layers, selection } = get();
    get().commit(layers.map((l) => (l.items.some((i) => s.has(i.id)) ? { ...l, items: l.items.filter((i) => !s.has(i.id)) } : l)));
    set({ selection: selection.filter((id) => !s.has(id)) });
  },

  replaceItems: (changes) => {
    if (!changes.size) return;
    const { layers } = get();
    get().commit(
      layers.map((l) => {
        if (!l.items.some((i) => changes.has(i.id))) return l;
        const items: Item[] = [];
        for (const it of l.items) {
          const c = changes.get(it.id);
          if (c) items.push(...c);
          else if (!changes.has(it.id)) items.push(it);
        }
        return { ...l, items };
      }),
    );
  },

  undo: () => {
    const { past, future, layers, version, activeLayerId } = get();
    if (!past.length) return;
    const prev = past[past.length - 1];
    set({
      layers: prev,
      past: past.slice(0, -1),
      future: [...future, layers],
      version: version + 1,
      selection: [],
      activeLayerId: prev.some((l) => l.id === activeLayerId) ? activeLayerId : prev[prev.length - 1].id,
    });
  },

  redo: () => {
    const { past, future, layers, version, activeLayerId } = get();
    if (!future.length) return;
    const next = future[future.length - 1];
    set({
      layers: next,
      future: future.slice(0, -1),
      past: [...past, layers],
      version: version + 1,
      selection: [],
      activeLayerId: next.some((l) => l.id === activeLayerId) ? activeLayerId : next[next.length - 1].id,
    });
  },

  setSelection: (ids) => set({ selection: ids }),

  addLayer: () => {
    const { layers } = get();
    const id = uid('L');
    get().commit([...layers, { id, name: `Layer ${layers.length + 1}`, visible: true, locked: false, items: [] }]);
    set({ activeLayerId: id });
  },

  deleteLayer: (id) => {
    const { layers, activeLayerId } = get();
    if (layers.length <= 1) return;
    const next = layers.filter((l) => l.id !== id);
    get().commit(next);
    if (activeLayerId === id) set({ activeLayerId: next[next.length - 1].id });
  },

  updateLayer: (id, patch) => {
    // visibility / lock / rename are view-state; not part of undo history
    set((s) => ({ layers: s.layers.map((l) => (l.id === id ? { ...l, ...patch } : l)), version: s.version + 1 }));
  },

  setActiveLayer: (id) => set({ activeLayerId: id }),

  moveLayer: (id, dir) => {
    const layers = get().layers.slice();
    const i = layers.findIndex((l) => l.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= layers.length) return;
    [layers[i], layers[j]] = [layers[j], layers[i]];
    get().commit(layers);
  },

  clearLayer: (id) => {
    const { layers } = get();
    get().commit(layers.map((l) => (l.id === id ? { ...l, items: [] } : l)));
    set({ selection: [] });
  },

  beginTx: () => {
    txBase = get().layers;
  },
  applyTx: (layers) => set((s) => ({ layers, version: s.version + 1 })),
  endTx: () => {
    if (!txBase) return;
    const base = txBase;
    txBase = null;
    const { layers, past } = get();
    if (layers === base) return;
    const np = past.length >= MAX_HISTORY ? past.slice(past.length - MAX_HISTORY + 1) : past.slice();
    np.push(base);
    set({ past: np, future: [] });
  },

  load: (doc) => set({ layers: doc.layers, activeLayerId: doc.activeLayerId, past: [], future: [], selection: [], version: get().version + 1 }),
}));

export function findItem(id: string): { item: Item; layer: Layer } | null {
  for (const layer of useDoc.getState().layers) {
    const item = layer.items.find((i) => i.id === id);
    if (item) return { item, layer };
  }
  return null;
}

export function visibleItems(exclude?: Set<string>): Item[] {
  const out: Item[] = [];
  for (const l of useDoc.getState().layers) {
    if (!l.visible) continue;
    for (const it of l.items) if (!exclude || !exclude.has(it.id)) out.push(it);
  }
  return out;
}
