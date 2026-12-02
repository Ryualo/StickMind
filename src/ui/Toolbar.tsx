import { AnimatePresence, motion } from 'framer-motion';
import { Brush, ChevronDown, ChevronUp, Circle, Copy, Eraser, Eye, EyeOff, Hand, Layers, Lock, LockOpen, Minus, Pencil, Plus, Shapes, Square, SquareDashedMousePointer, Trash2, Triangle, Type } from 'lucide-react';
import { useUI } from '../store/ui';
import { useDoc } from '../store/doc';
import type { ShapeType, ToolId } from '../engine/types';
import { Range, Toggle } from './common';
import { translateItem, uid } from '../engine/geom';

const TOOLS: { id: ToolId; label: string; key: string; icon: typeof Brush }[] = [
  { id: 'brush', label: 'Brush', key: 'B', icon: Brush },
  { id: 'pencil', label: 'Pencil', key: 'P', icon: Pencil },
  { id: 'eraser', label: 'Eraser', key: 'E', icon: Eraser },
  { id: 'shape', label: 'Shape', key: 'U', icon: Shapes },
  { id: 'text', label: 'Text', key: 'T', icon: Type },
  { id: 'select', label: 'Selection', key: 'V', icon: SquareDashedMousePointer },
  { id: 'move', label: 'Move / Pan', key: 'H', icon: Hand },
];

const pop = { initial: { opacity: 0, x: -6, scale: 0.98 }, animate: { opacity: 1, x: 0, scale: 1 }, exit: { opacity: 0, x: -6, scale: 0.98 }, transition: { duration: 0.16 } };

export function Toolbar() {
  const tool = useUI((s) => s.tool);
  const settingsOpen = useUI((s) => s.settingsOpen);
  const layersOpen = useUI((s) => s.layersOpen);
  const setTool = useUI((s) => s.setTool);
  return (
    <aside className="toolbar glass" aria-label="Tools">
      {TOOLS.map((t) => (
        <button key={t.id} className={`icon-btn ${tool === t.id ? 'active' : ''}`} title={`${t.label} (${t.key})`} aria-label={t.label} onClick={() => setTool(t.id)}>
          <t.icon size={19} />
        </button>
      ))}
      <div className="sep" />
      <button className={`icon-btn ${layersOpen ? 'active' : ''}`} title="Layers" aria-label="Layers" onClick={() => useUI.getState().set({ layersOpen: !layersOpen, settingsOpen: false })}>
        <Layers size={19} />
      </button>
      <AnimatePresence>
        {settingsOpen && !layersOpen && (
          <motion.div key={tool} className="popover" {...pop}>
            <ToolSettings tool={tool} />
          </motion.div>
        )}
        {layersOpen && (
          <motion.div key="layers" className="popover" {...pop}>
            <LayersPanel />
          </motion.div>
        )}
      </AnimatePresence>
    </aside>
  );
}

const SHAPES: { id: ShapeType; icon: typeof Square; label: string }[] = [
  { id: 'rect', icon: Square, label: 'Rectangle' },
  { id: 'ellipse', icon: Circle, label: 'Ellipse' },
  { id: 'line', icon: Minus, label: 'Line' },
  { id: 'triangle', icon: Triangle, label: 'Triangle' },
];

function ToolSettings({ tool }: { tool: ToolId }) {
  const ui = useUI();
  const stage = ui.stage;
  const sizeKey = tool === 'select' || tool === 'move' ? null : tool;
  const title = TOOLS.find((t) => t.id === tool)?.label;
  return (
    <div>
      <div className="pop-title">{title}</div>
      {sizeKey && (
        <div className="field">
          <div className="field-row">
            <span>{tool === 'text' ? 'Font size' : 'Size'}</span>
            <b>{ui.sizes[sizeKey]}px</b>
          </div>
          <Range label="Size" min={1} max={tool === 'text' ? 120 : tool === 'eraser' ? 100 : 60} value={ui.sizes[sizeKey]} onChange={(v) => ui.setSize(v)} />
        </div>
      )}
      {(tool === 'brush' || tool === 'pencil' || tool === 'shape' || tool === 'text') && (
        <div className="field">
          <div className="field-row">
            <span>Opacity</span>
            <b>{Math.round(ui.opacity * 100)}%</b>
          </div>
          <Range label="Opacity" min={0.1} max={1} step={0.05} value={ui.opacity} onChange={(v) => ui.set({ opacity: v })} />
        </div>
      )}
      {tool === 'brush' && (
        <div className="field">
          <div className="field-row">
            <span>Smoothing</span>
            <b>{Math.round(ui.smoothing * 100)}%</b>
          </div>
          <Range label="Smoothing" min={0} max={1} step={0.05} value={ui.smoothing} onChange={(v) => ui.set({ smoothing: v })} />
        </div>
      )}
      {tool === 'shape' && (
        <>
          <div className="field">
            <div className="seg">
              {SHAPES.map((s) => (
                <button key={s.id} className={ui.shapeType === s.id ? 'on' : ''} title={s.label} aria-label={s.label} onClick={() => ui.set({ shapeType: s.id })}>
                  <s.icon size={16} />
                </button>
              ))}
            </div>
          </div>
          <div className="field-row" style={{ alignItems: 'center' }}>
            <span>Fill</span>
            <Toggle label="Fill" on={ui.shapeFill} onChange={(v) => ui.set({ shapeFill: v })} />
          </div>
        </>
      )}
      {tool === 'select' && <SelectionActions />}
      {tool === 'move' && <p className="hint">Drag to pan the canvas. {stage === 'live' ? 'Grab objects or your character to carry them — tap your character to praise it.' : 'Pinch or ⌘/Ctrl + scroll to zoom.'}</p>}
      {tool === 'eraser' && stage === 'live' && <p className="hint" style={{ marginTop: 8 }}>In Play, the eraser removes whole objects.</p>}
      {(tool === 'brush' || tool === 'pencil' || tool === 'shape') && stage === 'live' && <p className="hint" style={{ marginTop: 10 }}>Anything you draw now becomes a physical object.</p>}
    </div>
  );
}

function SelectionActions() {
  const selection = useDoc((s) => s.selection);
  const n = selection.length;
  const duplicate = () => {
    const d = useDoc.getState();
    const set = new Set(d.selection);
    const copies = d.layers.flatMap((l) => l.items.filter((i) => set.has(i.id))).map((i) => ({ ...translateItem(i, 24, 24), id: uid('i') }));
    d.addItems(copies);
    d.setSelection(copies.map((c) => c.id));
  };
  return (
    <div>
      <p className="hint" style={{ marginTop: 0 }}>{n ? `${n} item${n > 1 ? 's' : ''} selected. Drag to move.` : 'Click or drag a box to select. Shift adds.'}</p>
      {n > 0 && (
        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          <button className="btn" onClick={duplicate}>
            <Copy size={14} /> Duplicate
          </button>
          <button className="btn danger" onClick={() => useDoc.getState().removeItems(useDoc.getState().selection)}>
            <Trash2 size={14} /> Delete
          </button>
        </div>
      )}
      {n > 0 && <p className="hint" style={{ marginTop: 10 }}>Tip: Bring to Life uses the selection as your character.</p>}
    </div>
  );
}

function LayersPanel() {
  const layers = useDoc((s) => s.layers);
  const active = useDoc((s) => s.activeLayerId);
  const d = useDoc.getState();
  const ordered = layers.map((l, i) => ({ l, i })).reverse();
  return (
    <div style={{ width: 250 }}>
      <div className="pop-title">Layers</div>
      <div className="layers-list">
        {ordered.map(({ l, i }) => (
          <div key={l.id} className={`layer-row ${l.id === active ? 'on' : ''}`} onClick={() => d.setActiveLayer(l.id)}>
            <button className="icon-btn sm" title={l.visible ? 'Hide' : 'Show'} onClick={(e) => (e.stopPropagation(), d.updateLayer(l.id, { visible: !l.visible }))}>
              {l.visible ? <Eye size={15} /> : <EyeOff size={15} />}
            </button>
            <input value={l.name} aria-label="Layer name" onChange={(e) => d.updateLayer(l.id, { name: e.target.value })} />
            <span className="count">{l.items.length}</span>
            <button className="icon-btn sm" title={l.locked ? 'Unlock' : 'Lock'} onClick={(e) => (e.stopPropagation(), d.updateLayer(l.id, { locked: !l.locked }))}>
              {l.locked ? <Lock size={14} /> : <LockOpen size={14} />}
            </button>
            <div style={{ display: 'grid' }}>
              <button className="icon-btn sm" style={{ height: 15 }} title="Move up" disabled={i === layers.length - 1} onClick={(e) => (e.stopPropagation(), d.moveLayer(l.id, 1))}>
                <ChevronUp size={13} />
              </button>
              <button className="icon-btn sm" style={{ height: 15 }} title="Move down" disabled={i === 0} onClick={(e) => (e.stopPropagation(), d.moveLayer(l.id, -1))}>
                <ChevronDown size={13} />
              </button>
            </div>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 6 }}>
        <button className="btn" onClick={() => d.addLayer()}>
          <Plus size={14} /> Add
        </button>
        <button className="btn danger" title="Clear the active layer" onClick={() => d.clearLayer(active)}>
          Clear
        </button>
        <button className="btn danger" title="Delete the active layer" disabled={layers.length <= 1} onClick={() => d.deleteLayer(active)}>
          <Trash2 size={14} />
        </button>
      </div>
    </div>
  );
}
