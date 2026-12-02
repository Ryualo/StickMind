import { motion } from 'framer-motion';
import { Brain, PanelRightClose, PanelRightOpen, PenLine, Play } from 'lucide-react';
import { useUI, type View } from '../store/ui';
import { useCharacter } from '../store/character';
import { Logo } from './common';

const NAV: { id: View; label: string; icon: typeof PenLine }[] = [
  { id: 'canvas', label: 'Canvas', icon: PenLine },
  { id: 'memory', label: 'Memory', icon: Brain },
  { id: 'play', label: 'Play', icon: Play },
];

export function goTo(v: View) {
  const ui = useUI.getState();
  if (v === 'canvas') ui.set({ view: 'canvas', stage: 'draw' });
  else if (v === 'play') {
    if (ui.rigging) return ui.toast('Finish awakening your character first.', 'info');
    ui.set({ view: 'play', stage: 'live' });
    if (!useCharacter.getState().profile) ui.toast('No character yet — draw a stickman and press Bring to Life. Objects you draw will still have physics.', 'info');
  } else ui.set({ view: ui.view === 'memory' ? (ui.stage === 'live' ? 'play' : 'canvas') : 'memory' });
}

export function TopBar() {
  const view = useUI((s) => s.view);
  const sidebarOpen = useUI((s) => s.sidebarOpen);
  return (
    <header className="topbar">
      <div className="brand">
        <Logo />
        <div>
          <div className="brand-name">StickMind</div>
          <div className="brand-sub">Draw · Animate · Let it Live</div>
        </div>
      </div>
      <nav className="nav glass" aria-label="Main">
        {NAV.map((n) => (
          <button key={n.id} className={`nav-btn ${view === n.id ? 'active' : ''}`} onClick={() => goTo(n.id)} aria-current={view === n.id}>
            {view === n.id && <motion.div layoutId="navpill" className="nav-pill" transition={{ type: 'spring', stiffness: 420, damping: 34 }} />}
            <n.icon size={16} />
            <span className="lbl">{n.label}</span>
          </button>
        ))}
      </nav>
      <div className="top-right">
        <button className="icon-btn" title={sidebarOpen ? 'Hide character panel' : 'Show character panel'} onClick={() => useUI.getState().set({ sidebarOpen: !sidebarOpen })}>
          {sidebarOpen ? <PanelRightClose size={19} /> : <PanelRightOpen size={19} />}
        </button>
      </div>
    </header>
  );
}
