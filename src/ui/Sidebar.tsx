import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { ChevronDown, ChevronUp, Sparkles, X } from 'lucide-react';
import { useCharacter } from '../store/character';
import { useUI } from '../store/ui';
import { engine } from '../engine/engine';
import { ABILITY_INFO, interpretName, topTraits, TRAIT_LABEL } from '../engine/personality';
import { describeMemory, memoryIcon, salience } from '../engine/memory';
import { ABILITY_ICON, MemIcon, Toggle } from './common';
import { EMOTIONS, EMOTION_LABEL } from '../engine/mind/emotion';
import { RELATION_LABEL } from '../engine/mind/relationship';
import { NEEDS, NEED_LABEL } from '../engine/mind/needs';
import type { Relationship } from '../engine/types';
import { goTo } from './TopBar';

export function Sidebar() {
  const profile = useCharacter((s) => s.profile);
  const memories = useCharacter((s) => s.memories);
  const status = useCharacter((s) => s.status);
  const alive = useCharacter((s) => s.alive);
  const stage = useUI((s) => s.stage);
  const inspect = useUI((s) => s.inspect);
  const showFace = useUI((s) => s.showFace);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [draft, setDraft] = useState('');

  useEffect(() => {
    engine.setPreviewCanvas(canvasRef.current);
    return () => engine.setPreviewCanvas(null);
  }, [profile?.id]);

  const traits = useMemo(() => {
    if (profile) return topTraits(profile.traits, 3);
    if (draft.trim()) return topTraits(interpretName(draft).traits, 3);
    return [];
  }, [profile, draft]);

  const top = useMemo(() => {
    const now = Date.now();
    return memories
      .slice()
      .sort((a, b) => salience(b, now) - salience(a, now))
      .slice(0, 3);
  }, [memories]);

  const found = profile?.abilities.filter((a) => a.discovered) ?? [];
  const hidden = profile ? profile.abilities.filter((a) => !a.discovered && a.affinity >= 0.5).length : 0;

  return (
    <motion.aside className="sidebar glass" initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 24 }} transition={{ type: 'spring', stiffness: 360, damping: 34 }} aria-label="Character">
      <div className="side-head">
        <div className="side-title">
          <Sparkles size={17} color="#c4b5fd" /> Character
        </div>
        <button className="icon-btn sm" aria-label="Close panel" onClick={() => useUI.getState().set({ sidebarOpen: false })}>
          <X size={16} />
        </button>
      </div>

      <div className="preview">
        <canvas ref={canvasRef} />
        {!profile && <div className="empty">Draw a stickman on the canvas, then press Bring to Life.</div>}
      </div>

      {profile ? (
        <input
          className="name-input"
          aria-label="Character name"
          value={profile.name}
          maxLength={24}
          onChange={(e) => useCharacter.getState().patchProfile((p) => ({ ...p, name: e.target.value }))}
          onBlur={(e) => !e.target.value.trim() && useCharacter.getState().patchProfile((p) => ({ ...p, name: 'Stick' }))}
        />
      ) : (
        <input className="name-input" placeholder="Name…" aria-label="Name for your character" value={draft} maxLength={24} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && engine.bringToLife()} />
      )}

      {profile && (
        <div className="activity">
          {alive && stage === 'live' ? <span className="pulse-dot" /> : <span className="pulse-dot" style={{ animation: 'none', background: '#6b6585' }} />}
          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{alive && stage === 'live' ? status.activity : 'resting in the sketch'}</span>
          {alive && stage === 'live' && <span className="mood-chip" title="Current mood"><i style={{ background: moodColor(status.moodId) }} />{status.mood}</span>}
        </div>
      )}
      {profile && alive && stage === 'live' && (
        <div className="vitals">
          <span>Health</span>
          <Vital v={status.health / 100} c="linear-gradient(to right,#22c55e,#86efac)" />
          <span>Pain</span>
          <Vital v={status.pain} c="linear-gradient(to right,#f472b6,#ef4444)" />
          <span>Stamina</span>
          <Vital v={status.stamina} c="linear-gradient(to right,#38bdf8,#a5f3fc)" />
          <span>Energy</span>
          <Vital v={status.energy} c="linear-gradient(to right,#a78bfa,#f0abfc)" />
        </div>
      )}
      {profile && alive && stage === 'live' && (
        <div className="section" style={{ paddingTop: 10 }}>
          <button className="section-head" style={{ width: '100%', marginBottom: inspect ? 10 : 0 }} onClick={() => useUI.getState().set({ inspect: !inspect })} aria-expanded={inspect}>
            <span>Inner life</span>
            {inspect ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {inspect && status.emotions && (
            <div className="mini-bars">
              {EMOTIONS.map((id) => (
                <Bar key={id} label={EMOTION_LABEL[id]} v={status.emotions![id]} />
              ))}
              <div className="section-head" style={{ marginTop: 10 }}>
                <span>With you</span>
              </div>
              {status.relationship &&
                (Object.keys(RELATION_LABEL) as (keyof Relationship)[]).map((k) => <Bar key={k} label={RELATION_LABEL[k]} v={status.relationship![k]} />)}
              <div className="section-head" style={{ marginTop: 10 }}>
                <span>Needs</span>
                {status.goal && <span style={{ color: 'var(--faint)' }}>wants: {status.goal}</span>}
              </div>
              {status.needs && NEEDS.map((k) => <Bar key={k} label={NEED_LABEL[k]} v={status.needs![k]} />)}
            </div>
          )}
          <div className="toggle-row">
            <span>Show face</span>
            <Toggle label="Show face" on={showFace} onChange={(v) => useUI.getState().set({ showFace: v })} />
          </div>
        </div>
      )}

      {traits.length > 0 && (
        <div className="section">
          <div className="section-head">
            <span>Personality</span>
            {!profile && <span style={{ color: 'var(--faint)' }}>from the name</span>}
          </div>
          <div className="traits">
            {traits.map((t, i) => (
              <span key={t.id} className={`trait ${i === 0 ? 'lead' : ''}`} title={`${Math.round(t.v * 100)}%`}>
                {TRAIT_LABEL[t.id]}
              </span>
            ))}
          </div>
        </div>
      )}

      {profile && (
        <div className="section">
          <div className="section-head">
            <span>Abilities</span>
            <span style={{ color: 'var(--faint)' }}>{found.length ? `${found.length} discovered` : 'none discovered yet'}</span>
          </div>
          <div className="powers">
            {found.map((a) => (
              <span
                key={a.id}
                className="power found"
                style={{ '--c': ABILITY_INFO[a.id].hue, opacity: status.cooldowns?.[a.id] ? 0.55 : 1 } as React.CSSProperties}
                title={`${ABILITY_INFO[a.id].label} — ${ABILITY_INFO[a.id].short}\nSkill ${Math.round((a.proficiency ?? 0) * 100)}%${status.cooldowns?.[a.id] ? ` · recharging ${status.cooldowns[a.id]}s` : ' · ready'}`}
              >
                {ABILITY_ICON[a.id]({})}
              </span>
            ))}
            {Array.from({ length: hidden }).map((_, i) => (
              <span key={i} className="power unknown" title="A power waiting to be discovered">
                ?
              </span>
            ))}
          </div>
        </div>
      )}

      {profile && (
        <div className="section">
          <div className="section-head">
            <span>Memory</span>
            <span className="badge">
              {memories.length} {memories.length === 1 ? 'memory' : 'memories'}
            </span>
          </div>
          <div className="mem-list">
            {top.length ? (
              top.map((m) => (
                <div className="mem" key={m.id}>
                  <MemIcon kind={memoryIcon(m)} size={15} />
                  <span>{describeMemory(m)}</span>
                </div>
              ))
            ) : (
              <div className="hint">Nothing learned yet. Give it things to explore.</div>
            )}
          </div>
          {memories.length > 3 && (
            <button className="link" style={{ marginTop: 10 }} onClick={() => goTo('memory')}>
              See everything it remembers →
            </button>
          )}
        </div>
      )}
    </motion.aside>
  );
}

function Vital({ v, c }: { v: number; c: string }) {
  return (
    <span className="vital-bar">
      <i style={{ width: `${Math.max(0, Math.min(1, v)) * 100}%`, background: c }} />
    </span>
  );
}

function Bar({ label, v }: { label: string; v: number }) {
  return (
    <div className="bar-row">
      <span>{label}</span>
      <span className="bar">
        <i style={{ width: `${Math.max(0, Math.min(1, v)) * 100}%` }} />
      </span>
      <span style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{Math.round(v * 100)}</span>
    </div>
  );
}

const MOODS: Record<string, string> = {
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
};
function moodColor(id: string) {
  return MOODS[id] ?? '#a78bfa';
}
