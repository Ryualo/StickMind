import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Apple, Box, BrickWall, Circle, Frown, Grab, Grid3x3, Hand, HandHeart, Heart, Laugh, Megaphone, Minus, MousePointerClick, Redo2, Triangle, Undo2, ZoomIn, ZoomOut } from 'lucide-react';
import { MATERIAL_LIST, MATERIAL_SWATCH, MATERIALS } from '../engine/world/materials';
import { engine } from '../engine/engine';
import { useUI } from '../store/ui';
import { useDoc } from '../store/doc';
import { useCharacter } from '../store/character';
import type { Background, PropRole } from '../engine/types';
import { RigCard } from './RigCard';
import { MemoryView } from './MemoryView';

const BGS: { id: Background; color: string; label: string }[] = [
  { id: 'white', color: '#ffffff', label: 'White' },
  { id: 'paper', color: '#f6f0e2', label: 'Paper' },
  { id: 'slate', color: '#1c1b24', label: 'Slate' },
  { id: 'blueprint', color: '#123a6b', label: 'Blueprint' },
];

const OBJECTS: { role: PropRole; label: string; icon: typeof Box }[] = [
  { role: 'box', label: 'Box', icon: Box },
  { role: 'ball', label: 'Ball', icon: Circle },
  { role: 'platform', label: 'Platform', icon: Minus },
  { role: 'wall', label: 'Wall', icon: BrickWall },
  { role: 'obstacle', label: 'Obstacle', icon: Triangle },
  { role: 'treat', label: 'Treat', icon: Apple },
];

const HAND_MODES = [
  { id: 'grab', label: 'Grab — drag to carry, hold to pick up, fling to throw', icon: Grab },
  { id: 'pet', label: 'Pet — press and rub over your character', icon: HandHeart },
  { id: 'tickle', label: 'Tickle — wiggle quickly over your character', icon: Laugh },
  { id: 'poke', label: 'Poke — tap your character', icon: MousePointerClick },
] as const;

const MOOD_COLOR: Record<string, string> = {
  happy: '#4ade80',
  content: '#86efac',
  excited: '#facc15',
  laughing: '#facc15',
  proud: '#c084fc',
  curious: '#38bdf8',
  angry: '#f87171',
  frustrated: '#fb923c',
  sad: '#60a5fa',
  frightened: '#a78bfa',
  hurt: '#f472b6',
  exhausted: '#94a3b8',
  sleepy: '#94a3b8',
  suspicious: '#fbbf24',
  mischievous: '#e879f9',
  confused: '#fde68a',
  neutral: '#a78bfa',
};

export function Stage() {
  const ref = useRef<HTMLCanvasElement>(null);
  const tool = useUI((s) => s.tool);
  const stage = useUI((s) => s.stage);
  const view = useUI((s) => s.view);
  const bg = useUI((s) => s.background);
  const rigging = useUI((s) => s.rigging);
  const flash = useUI((s) => s.awakeningFlash);

  useEffect(() => {
    const c = ref.current!;
    engine.attach(c);
    return () => engine.detach();
  }, []);

  const dark = bg === 'slate' || bg === 'blueprint';
  return (
    <main className={`stage-wrap ${stage === 'live' ? 'live' : ''} ${dark ? 'dark-bg' : ''}`}>
      <canvas ref={ref} className={`stage-canvas tool-${rigging ? 'select' : tool}`} aria-label="Drawing canvas" />
      <CanvasChips />
      {stage === 'live' && !rigging && <LiveOverlay />}
      <TextEditor />
      <AnimatePresence>{rigging && <RigCard key="rig" />}</AnimatePresence>
      <AnimatePresence>
        {flash > 0 && Date.now() - flash < 3000 && (
          <motion.div key={flash} className="flash" initial={{ opacity: 0 }} animate={{ opacity: [0, 1, 0.6, 0] }} transition={{ duration: 2.6, times: [0, 0.15, 0.5, 1] }} exit={{ opacity: 0 }} />
        )}
      </AnimatePresence>
      <AnimatePresence>
        {view === 'memory' && (
          <motion.div key="mem" style={{ position: 'absolute', inset: 0, zIndex: 20 }} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 12 }} transition={{ duration: 0.25 }}>
            <MemoryView />
          </motion.div>
        )}
      </AnimatePresence>
    </main>
  );
}

function CanvasChips() {
  const canUndo = useDoc((s) => s.past.length > 0);
  const canRedo = useDoc((s) => s.future.length > 0);
  const zoom = useUI((s) => s.zoom);
  const grid = useUI((s) => s.grid);
  const bg = useUI((s) => s.background);
  const [bgOpen, setBgOpen] = useState(false);
  return (
    <>
      <div className="chip-group" style={{ top: 14, left: 14 }}>
        <button className="chip" title="Undo (Ctrl+Z)" aria-label="Undo" disabled={!canUndo} onClick={() => useDoc.getState().undo()}>
          <Undo2 size={17} />
        </button>
        <button className="chip" title="Redo (Ctrl+Shift+Z)" aria-label="Redo" disabled={!canRedo} onClick={() => useDoc.getState().redo()}>
          <Redo2 size={17} />
        </button>
      </div>
      <div className="chip-group" style={{ top: 14, right: 14 }}>
        <button className="chip" title="Zoom out" aria-label="Zoom out" onClick={() => engine.zoomAt(1 / 1.2)}>
          <ZoomOut size={16} />
        </button>
        <button className="chip" title="Fit to screen (0)" onClick={() => engine.fit()} style={{ minWidth: 52, fontVariantNumeric: 'tabular-nums' }}>
          {Math.round(zoom * 100)}%
        </button>
        <button className="chip" title="Zoom in" aria-label="Zoom in" onClick={() => engine.zoomAt(1.2)}>
          <ZoomIn size={16} />
        </button>
        <button className={`chip ${grid ? 'on' : ''}`} title="Grid (G)" aria-label="Toggle grid" onClick={() => useUI.getState().set({ grid: !grid })}>
          <Grid3x3 size={16} />
        </button>
        <div style={{ position: 'relative' }}>
          <button className="chip" title="Canvas background" aria-label="Canvas background" onClick={() => setBgOpen(!bgOpen)}>
            <span className="bg-swatch" style={{ background: BGS.find((b) => b.id === bg)?.color, width: 16, height: 16 }} />
          </button>
          <AnimatePresence>
            {bgOpen && (
              <motion.div className="popover" style={{ right: 0, top: 44, minWidth: 0, display: 'flex', gap: 8, padding: 10 }} initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }}>
                {BGS.map((b) => (
                  <button
                    key={b.id}
                    className={`bg-swatch ${bg === b.id ? 'on' : ''}`}
                    title={b.label}
                    aria-label={b.label}
                    style={{ background: b.color }}
                    onClick={() => {
                      useUI.getState().set({ background: b.id, color: b.id === 'slate' || b.id === 'blueprint' ? '#ffffff' : useUI.getState().color === '#ffffff' ? '#15131c' : useUI.getState().color });
                      setBgOpen(false);
                    }}
                  />
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </>
  );
}

function LiveOverlay() {
  const status = useCharacter((s) => s.status);
  const name = useCharacter((s) => s.profile?.name);
  const alive = useCharacter((s) => s.alive);
  const playing = useUI((s) => s.playing);
  const handMode = useUI((s) => s.handMode);
  const tool = useUI((s) => s.tool);
  const material = useUI((s) => s.material);
  const [matOpen, setMatOpen] = useState(false);
  const [tip, setTip] = useState(() => !localStorage.getItem('stickmind.tip.v2'));
  useEffect(() => {
    if (!tip) return;
    const t = setTimeout(() => {
      setTip(false);
      localStorage.setItem('stickmind.tip.v2', '1');
    }, 10000);
    return () => clearTimeout(t);
  }, [tip]);
  const handActive = tool === 'move' || tool === 'select';
  const sim = engine.sim;
  return (
    <>
      {alive && name && (
        <div className="status-pill" aria-live="polite">
          <span className="pulse-dot" style={{ animationPlayState: playing ? 'running' : 'paused', background: MOOD_COLOR[status.moodId] ?? '#a78bfa' }} />
          <b style={{ fontWeight: 600 }}>{name}</b>
          <span style={{ opacity: 0.7 }}>· {playing ? status.activity : 'paused'}</span>
        </div>
      )}
      <div className="chip-group live-dock" aria-label="Add objects">
        {OBJECTS.map((o) => (
          <button key={o.role} className="chip" title={`Drop a ${o.label.toLowerCase()}`} aria-label={`Add ${o.label}`} onClick={() => engine.spawnObject(o.role)}>
            <o.icon size={16} />
          </button>
        ))}
        <div style={{ position: 'relative' }}>
          <button className="chip" title="Material for new objects" aria-label="Material" onClick={() => setMatOpen(!matOpen)} style={{ gap: 6 }}>
            <span className="bg-swatch" style={{ width: 14, height: 14, borderRadius: 4, background: material === 'auto' ? 'conic-gradient(#a16207,#94a3b8,#67e8f9,#f472b6,#a16207)' : MATERIAL_SWATCH[material] }} />
            <span className="mat-label">{material === 'auto' ? 'Auto' : MATERIALS[material].label}</span>
          </button>
          <AnimatePresence>
            {matOpen && (
              <motion.div className="popover mat-pop" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 4 }}>
                <div className="pop-title">Material</div>
                {(['auto', ...MATERIAL_LIST] as const).map((m) => (
                  <button
                    key={m}
                    className={`mat-row ${material === m ? 'on' : ''}`}
                    onClick={() => {
                      useUI.getState().set({ material: m });
                      setMatOpen(false);
                    }}
                  >
                    <span className="bg-swatch" style={{ width: 14, height: 14, borderRadius: 4, background: m === 'auto' ? 'conic-gradient(#a16207,#94a3b8,#67e8f9,#f472b6,#a16207)' : MATERIAL_SWATCH[m] }} />
                    {m === 'auto' ? 'Auto (from shape & colour)' : MATERIALS[m].label}
                  </button>
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
      {alive && (
        <div className="chip-group interact-bar" aria-label="Interact">
          {HAND_MODES.map((h) => (
            <button
              key={h.id}
              className={`chip ${handActive && handMode === h.id ? 'on' : ''}`}
              title={h.label}
              aria-label={h.label.split(' —')[0]}
              onClick={() => useUI.setState({ handMode: h.id, tool: 'move', settingsOpen: false, layersOpen: false })}
            >
              <h.icon size={16} />
            </button>
          ))}
          <span className="chip-sep" />
          <button className="chip" title="Praise (or double-tap your character)" aria-label="Praise" onClick={() => sim.praise()}>
            <Heart size={16} />
          </button>
          <button className="chip" title="Scold" aria-label="Scold" onClick={() => sim.scold()}>
            <Frown size={16} />
          </button>
          <button className="chip" title="Call your character" aria-label="Call" onClick={() => sim.call()}>
            <Megaphone size={16} />
          </button>
        </div>
      )}
      <AnimatePresence>
        {tip && alive && (
          <motion.div className="chip-group tip-chip" style={{ top: 58, right: 14 }} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <span className="chip" style={{ pointerEvents: 'none' }}>
              <Hand size={14} /> Tap to say hi · double-tap to praise · use the hand modes to pet, tickle or carry it
            </span>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

function TextEditor() {
  const te = useUI((s) => s.textEdit);
  const zoom = useUI((s) => s.zoom);
  const color = useUI((s) => s.color);
  const ref = useRef<HTMLTextAreaElement>(null);
  const [val, setVal] = useState('');
  useLayoutEffect(() => {
    if (te) {
      setVal('');
      ref.current?.focus();
    }
  }, [te]);
  if (!te) return null;
  const fs = te.size * zoom;
  const lines = val.split('\n');
  return (
    <textarea
      ref={ref}
      autoFocus
      className="text-editor"
      value={val}
      placeholder="Type…"
      onChange={(e) => setVal(e.target.value)}
      onBlur={() => engine.commitText(val)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') useUI.getState().set({ textEdit: null });
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          engine.commitText(val);
        }
      }}
      style={{
        left: te.sx - 4,
        top: te.sy - fs * 0.1,
        fontSize: fs,
        color,
        width: Math.max(80, Math.max(...lines.map((l) => l.length)) * fs * 0.5 + 24),
        height: lines.length * fs * 1.15 + 6,
      }}
    />
  );
}
