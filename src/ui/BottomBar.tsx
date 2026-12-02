import { motion } from 'framer-motion';
import { Pause, Play, Plus, RotateCcw, Sparkles } from 'lucide-react';
import { useUI } from '../store/ui';
import { useCharacter } from '../store/character';
import { engine } from '../engine/engine';
import { Range } from './common';
import { goTo } from './TopBar';

const PALETTE = ['#15131c', '#ffffff', '#8b5cf6', '#ec4899', '#22d3ee', '#84cc16', '#f59e0b'];

export function BottomBar() {
  const color = useUI((s) => s.color);
  const custom = useUI((s) => s.customColors);
  const tool = useUI((s) => s.tool);
  const sizes = useUI((s) => s.sizes);
  const playing = useUI((s) => s.playing);
  const speed = useUI((s) => s.speed);
  const stage = useUI((s) => s.stage);
  const rigging = useUI((s) => s.rigging);
  const hasChar = useCharacter((s) => !!s.profile);
  const set = useUI((s) => s.set);
  const sizeKey = tool === 'select' || tool === 'move' ? 'brush' : tool;
  const size = sizes[sizeKey];
  const colors = [...PALETTE, ...custom.filter((c) => !PALETTE.includes(c))].slice(0, 10);

  const togglePlay = () => {
    if (stage !== 'live') {
      if (!hasChar) return useUI.getState().toast('Draw a stickman and press Bring to Life first.', 'info');
      goTo('play');
      set({ playing: true });
      return;
    }
    set({ playing: !playing });
  };

  return (
    <footer className="bottombar">
      <div className="palette glass" role="radiogroup" aria-label="Colour">
        {colors.map((c) => (
          <button key={c} role="radio" aria-checked={color === c} aria-label={c} className={`swatch ${color === c ? 'on' : ''}`} style={{ background: c }} onClick={() => set({ color: c })} />
        ))}
        <label className="swatch-add" title="Custom colour">
          <Plus size={13} />
          <input
            type="color"
            value={color}
            onChange={(e) => {
              const c = e.target.value;
              set({ color: c, customColors: [c, ...custom.filter((x) => x !== c)].slice(0, 3) });
            }}
          />
        </label>
      </div>

      <div className="controls glass">
        <div className="size-ctl" title={`${sizeKey} size`}>
          <span className="size-dot" style={{ width: Math.max(4, Math.min(16, size / 2.5)), height: Math.max(4, Math.min(16, size / 2.5)), background: color === '#15131c' ? '#ece9f6' : color }} />
          <Range label="Brush size" min={1} max={sizeKey === 'text' ? 120 : sizeKey === 'eraser' ? 100 : 60} value={size} onChange={(v) => useUI.getState().setSize(v)} />
        </div>
        <div className="divider" />
        <button className={`icon-btn play-btn ${stage === 'live' && playing ? '' : 'active'}`} title={stage === 'live' && playing ? 'Pause' : 'Play'} aria-label={stage === 'live' && playing ? 'Pause' : 'Play'} onClick={togglePlay}>
          {stage === 'live' && playing ? <Pause size={18} /> : <Play size={18} />}
        </button>
        <div className="speed-ctl" title="Animation speed">
          <Range label="Animation speed" min={0.25} max={2} step={0.25} value={speed} onChange={(v) => set({ speed: v })} />
          <span>{speed.toFixed(2).replace(/0$/, '')}×</span>
        </div>
        <button className="icon-btn" title={stage === 'live' ? 'Reset scene' : 'Reset view'} aria-label="Reset" onClick={() => engine.resetScene()}>
          <RotateCcw size={18} />
        </button>
      </div>

      <motion.button
        className="life-btn"
        whileHover={{ scale: 1.03 }}
        whileTap={{ scale: 0.96 }}
        disabled={rigging}
        style={{ opacity: rigging ? 0.5 : 1 }}
        onClick={() => engine.bringToLife()}
      >
        <motion.span animate={{ rotate: [0, 15, -10, 0], scale: [1, 1.15, 1] }} transition={{ duration: 2.4, repeat: Infinity, repeatDelay: 1.2 }} style={{ display: 'grid' }}>
          <Sparkles size={20} />
        </motion.span>
        Bring to Life
        <span aria-hidden style={{ fontSize: 18, marginLeft: 2 }}>→</span>
      </motion.button>
    </footer>
  );
}
