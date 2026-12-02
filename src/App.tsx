import { useEffect } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { TopBar } from './ui/TopBar';
import { Toolbar } from './ui/Toolbar';
import { Stage } from './ui/Stage';
import { BottomBar } from './ui/BottomBar';
import { Sidebar } from './ui/Sidebar';
import { useUI } from './store/ui';
import { boot } from './app/persistence';

export default function App() {
  const sidebarOpen = useUI((s) => s.sidebarOpen);
  useEffect(() => {
    boot();
  }, []);
  return (
    <>
      <div className="ambient" aria-hidden>
        <div className="streak" />
      </div>
      <div className="app">
        <TopBar />
        <Toolbar />
        <Stage />
        <AnimatePresence>{sidebarOpen && <Sidebar key="side" />}</AnimatePresence>
        <BottomBar />
      </div>
      <Toasts />
    </>
  );
}

function Toasts() {
  const toasts = useUI((s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite">
      <AnimatePresence>
        {toasts.map((t) => (
          <motion.div key={t.id} className={`toast ${t.tone ?? ''}`} layout initial={{ opacity: 0, y: -10, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -10, scale: 0.96 }}>
            {t.text}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
