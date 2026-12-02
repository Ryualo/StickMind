import { create } from 'zustand';
import type { Background, ShapeType, ToolId } from '../engine/types';

export type View = 'canvas' | 'memory' | 'play';
export type Stage = 'draw' | 'live';

export interface Prefs {
  tool: ToolId;
  color: string;
  sizes: Record<'brush' | 'pencil' | 'eraser' | 'shape' | 'text', number>;
  opacity: number;
  smoothing: number;
  shapeType: ShapeType;
  shapeFill: boolean;
  grid: boolean;
  background: Background;
  sidebarOpen: boolean;
  speed: number;
  customColors: string[];
  showFace: boolean;
  material: import('../engine/types').Material | 'auto';
  handMode: 'grab' | 'pet' | 'tickle' | 'poke';
  inspect: boolean;
}

const PREF_KEY = 'stickmind.prefs.v1';

const defaultPrefs: Prefs = {
  tool: 'brush',
  color: '#15131c',
  sizes: { brush: 5, pencil: 2, eraser: 22, shape: 4, text: 34 },
  opacity: 1,
  smoothing: 0.55,
  shapeType: 'rect',
  shapeFill: false,
  grid: false,
  background: 'white',
  sidebarOpen: typeof window !== 'undefined' ? window.innerWidth > 1100 : true,
  speed: 1,
  customColors: [],
  showFace: true,
  material: 'auto',
  handMode: 'grab',
  inspect: false,
};

function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(PREF_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      return { ...defaultPrefs, ...p, sizes: { ...defaultPrefs.sizes, ...(p.sizes || {}) } };
    }
  } catch {
    /* ignore */
  }
  return defaultPrefs;
}

export interface Toast {
  id: number;
  text: string;
  tone?: 'info' | 'magic' | 'warn';
}

interface UIStore extends Prefs {
  view: View;
  stage: Stage;
  textEdit: { wx: number; wy: number; sx: number; sy: number; size: number } | null;
  selectionCount: number;
  awakeningFlash: number;
  playing: boolean;
  layersOpen: boolean;
  settingsOpen: boolean;
  /** rigging = joint correction + naming step before awakening */
  rigging: boolean;
  zoom: number;
  toasts: Toast[];
  set: (p: Partial<UIStore>) => void;
  setTool: (t: ToolId) => void;
  setSize: (n: number) => void;
  toast: (text: string, tone?: Toast['tone']) => void;
  dismissToast: (id: number) => void;
}

let toastId = 1;

export const useUI = create<UIStore>((set, get) => ({
  ...loadPrefs(),
  view: 'canvas',
  stage: 'draw',
  textEdit: null,
  selectionCount: 0,
  awakeningFlash: 0,
  playing: true,
  layersOpen: false,
  settingsOpen: false,
  rigging: false,
  zoom: 1,
  toasts: [],
  set: (p) => set(p),
  setTool: (t) => {
    const same = get().tool === t;
    set({ tool: t, settingsOpen: same ? !get().settingsOpen : true, layersOpen: false });
  },
  setSize: (n) => {
    const t = get().tool;
    const key = t === 'select' || t === 'move' ? 'brush' : t;
    set({ sizes: { ...get().sizes, [key]: n } });
  },
  toast: (text, tone = 'info') => {
    const id = toastId++;
    set({ toasts: [...get().toasts.slice(-2), { id, text, tone }] });
    setTimeout(() => get().dismissToast(id), 3600);
  },
  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
}));

// Persist lightweight preferences to localStorage (debounced).
let prefTimer: ReturnType<typeof setTimeout> | undefined;
useUI.subscribe((s) => {
  clearTimeout(prefTimer);
  prefTimer = setTimeout(() => {
    const p: Prefs = {
      tool: s.tool,
      color: s.color,
      sizes: s.sizes,
      opacity: s.opacity,
      smoothing: s.smoothing,
      shapeType: s.shapeType,
      shapeFill: s.shapeFill,
      grid: s.grid,
      background: s.background,
      sidebarOpen: s.sidebarOpen,
      speed: s.speed,
      customColors: s.customColors,
      showFace: s.showFace,
      material: s.material,
      handMode: s.handMode,
      inspect: s.inspect,
    };
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify(p));
    } catch {
      /* ignore quota */
    }
  }, 400);
});

export function currentSize() {
  const s = useUI.getState();
  const t = s.tool;
  const key = t === 'select' || t === 'move' ? 'brush' : t;
  return s.sizes[key];
}
