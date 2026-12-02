import { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { RefreshCw, Sparkles } from 'lucide-react';
import { engine } from '../engine/engine';
import { useCharacter } from '../store/character';
import { interpretName, topTraits, TRAIT_LABEL } from '../engine/personality';

export function RigCard() {
  const profile = useCharacter((s) => s.profile);
  const [name, setName] = useState(profile?.name ?? '');
  const [busy, setBusy] = useState(false);
  const known = profile && profile.name.toLowerCase() === name.trim().toLowerCase();
  const preview = useMemo(() => (name.trim() && !known ? interpretName(name) : null), [name, known]);
  const conf = engine.rigDraft?.skeleton.confidence ?? 1;
  const place = useMemo(() => {
    const b = engine.rigScreenBox();
    if (!b) return { left: 18 };
    const narrow = b.stageW < 820;
    if (narrow) return b.y + b.h / 2 > b.stageH / 2 ? { top: 60, left: 12, right: 12 } : { bottom: 12, left: 12, right: 12 };
    return b.x + b.w / 2 < b.stageW / 2 ? { right: 18, bottom: 18 } : { left: 18, bottom: 18 };
  }, []);

  const go = async () => {
    if (busy) return;
    setBusy(true);
    await engine.awaken(name || 'Stick');
    setBusy(false);
  };

  return (
    <motion.div className="rig-card" style={place} initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 20 }} transition={{ type: 'spring', stiffness: 380, damping: 32 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ fontWeight: 600, fontSize: 15 }}>Who is this?</div>
        <span className="badge" title="How confident the recognition is">
          {conf > 0.8 ? 'Skeleton found' : conf > 0.5 ? 'Mostly found' : 'Please check joints'}
        </span>
      </div>
      <input
        className="name-input"
        autoFocus
        placeholder="Give it a name…"
        maxLength={24}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && go()}
      />
      <div className="hint" style={{ marginTop: 10, minHeight: 36 }}>
        {known ? (
          <>
            Welcome back, <b style={{ color: '#ddd6fe' }}>{profile!.name}</b> — it keeps everything it remembers.
          </>
        ) : preview ? (
          <>
            {name.trim()} seems{' '}
            <b style={{ color: '#ddd6fe' }}>
              {topTraits(preview.traits, 2)
                .map((t) => TRAIT_LABEL[t.id].toLowerCase())
                .join(' & ')}
            </b>
            … and something about it feels <i style={{ color: '#c4b5fd' }}>{preview.aura}</i>.
          </>
        ) : (
          'The name shapes its personality and hidden powers.'
        )}
      </div>
      <div className="legend">
        <span>
          <i style={{ background: '#8b5cf6' }} />
          Head
        </span>
        <span>
          <i style={{ background: '#475569' }} />
          Body
        </span>
        <span>
          <i style={{ background: '#22d3ee' }} />
          Arms
        </span>
        <span>
          <i style={{ background: '#f472b6' }} />
          Legs
        </span>
        <span style={{ marginLeft: 'auto' }}>Drag dots to fix joints</span>
      </div>
      <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
        <button className="btn" title="Detect the skeleton again" onClick={() => engine.redetect()}>
          <RefreshCw size={14} /> Re-detect
        </button>
        <button className="btn" onClick={() => engine.cancelRig()}>
          Cancel
        </button>
        <button className="btn primary" style={{ marginLeft: 'auto' }} onClick={go} disabled={busy}>
          <Sparkles size={15} /> Awaken
        </button>
      </div>
    </motion.div>
  );
}
