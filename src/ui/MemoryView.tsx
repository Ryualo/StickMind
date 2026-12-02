import { useMemo, useRef, useState } from 'react';
import { Download, Trash2, Upload, X } from 'lucide-react';
import { useCharacter } from '../store/character';
import { useUI } from '../store/ui';
import { useDoc } from '../store/doc';
import { ABILITY_INFO, TRAITS, TRAIT_LABEL } from '../engine/personality';
import { describeExperience, describeMemory, memoryIcon, salience } from '../engine/memory';
import { RELATION_LABEL, defaultRelationship } from '../engine/mind/relationship';
import { sensitivityOf, halfLifeOf } from '../engine/mind/emotion';
import type { Relationship } from '../engine/types';
import { buildBackup, restoreBackup, storage } from '../storage/db';
import { engine } from '../engine/engine';
import { ABILITY_ICON, MemIcon, timeAgo } from './common';
import { goTo } from './TopBar';
import { loadCharacter, reloadEverything } from '../app/persistence';

export function MemoryView() {
  const profile = useCharacter((s) => s.profile);
  const memories = useCharacter((s) => s.memories);
  const moments = useCharacter((s) => s.moments);
  const episodes = useCharacter((s) => s.episodes);
  const liveRel = useCharacter((s) => s.status.relationship);
  const roster = useCharacter((s) => s.roster);
  const fileRef = useRef<HTMLInputElement>(null);
  const [confirm, setConfirm] = useState(false);

  const sorted = useMemo(() => {
    const now = Date.now();
    return memories.slice().sort((a, b) => salience(b, now) - salience(a, now));
  }, [memories]);

  const important = useMemo(() => episodes.slice().sort((a, b) => b.importance - a.importance || b.t - a.t).slice(0, 10), [episodes]);
  const favourites = useMemo(() => memories.filter((m) => (m.event === 'played_with' || m.event === 'user_petted' || m.event === 'ate' || m.event === 'user_gift') && m.preference > 0.2 && m.confidence > 0.15), [memories]);
  const aversions = useMemo(() => memories.filter((m) => m.preference < -0.2 && m.confidence > 0.15), [memories]);
  const rel: Relationship = liveRel ?? profile?.relationship ?? defaultRelationship();
  const tendencies = useMemo(() => {
    if (!profile) return [];
    const s = sensitivityOf(profile.traits);
    const h = halfLifeOf(profile.traits);
    const out: string[] = [];
    if (s.anger > 0.8) out.push('Quick to get annoyed');
    else if (s.anger < 0.4) out.push('Hard to annoy');
    if (s.fear > 0.8) out.push('Easily startled');
    else if (s.fear < 0.35) out.push('Fearless');
    if (h.anger < 22) out.push('Forgives quickly');
    else if (h.anger > 40) out.push('Holds a grudge');
    if (s.happiness > 1) out.push('Easily delighted');
    if (s.curiosity > 1) out.push('Endlessly curious');
    if (s.sadness > 0.75) out.push('Sensitive');
    if (s.excitement > 1) out.push('Gets excited easily');
    return out;
  }, [profile]);

  const exportData = async () => {
    const d = useDoc.getState();
    const b = await buildBackup({ layers: d.layers, activeLayerId: d.activeLayerId }, profile?.id ?? null);
    const blob = new Blob([JSON.stringify(b)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `stickmind-${(profile?.name ?? 'backup').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    useUI.getState().toast('Backup downloaded.', 'info');
  };

  const importData = async (f: File) => {
    try {
      const b = JSON.parse(await f.text());
      await restoreBackup(b);
      await reloadEverything();
      useUI.getState().toast('Backup restored.', 'magic');
    } catch (e) {
      useUI.getState().toast(`Import failed: ${(e as Error).message}`, 'warn');
    }
  };

  const forget = async () => {
    if (!profile) return;
    await storage.deleteCharacter(profile.id);
    await storage.setMeta('currentCharacterId', null);
    engine.forgetCharacter();
    useCharacter.getState().setProfile(null);
    useCharacter.setState({ memories: [], moments: [], alive: false });
    await useCharacter.getState().refreshRoster();
    setConfirm(false);
    useUI.getState().set({ view: 'canvas', stage: 'draw' });
    useUI.getState().toast('Character released. Draw someone new!', 'info');
  };

  const age = profile ? timeAgo(profile.createdAt).replace(' ago', '') : '';
  const others = roster.filter((r) => r.id !== profile?.id);

  return (
    <div className="memory-view">
      <button className="icon-btn" style={{ position: 'absolute', top: 16, right: 16 }} aria-label="Close memory" onClick={() => goTo('memory')}>
        <X size={18} />
      </button>
      <div className="mv-grid">
        <div>
          {profile ? (
            <>
              <div className="mv-title">What {profile.name} remembers</div>
              <div className="mv-sub">
                Alive for {age === 'just now' ? 'a moment' : age} · woke up {profile.stats.awakenings}× · praised {profile.stats.praise}×
              </div>
              <div className="mv-h">Learned</div>
              {sorted.length ? (
                <div className="mem-list">
                  {sorted.map((m) => (
                    <div className="mem" key={m.id} title={`Seen ${Math.round(m.count)}× · last ${timeAgo(m.timestamp)} · preference ${m.preference.toFixed(2)}`}>
                      <MemIcon kind={memoryIcon(m)} size={15} />
                      <span>{describeMemory(m)}</span>
                      <span className="conf" title={`Confidence ${Math.round(m.confidence * 100)}%`}>
                        <i style={{ width: `${m.confidence * 100}%` }} />
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="hint">Nothing yet. Memories form as it explores, plays with objects, and reacts to you.</p>
              )}
              <div className="mv-h">Important experiences</div>
              {important.length ? (
                important.map((x) => (
                  <div className="ep" key={x.id}>
                    <span className="val" style={{ background: x.valence > 0.15 ? '#4ade80' : x.valence < -0.15 ? '#f87171' : '#a78bfa', opacity: 0.4 + x.importance * 0.6 }} />
                    <span style={{ flex: 1 }}>{describeExperience(x)}</span>
                    <span className="hint" style={{ fontSize: 11 }}>
                      {timeAgo(x.t)}
                    </span>
                  </div>
                ))
              ) : (
                <p className="hint">No significant experiences yet.</p>
              )}
              {favourites.length > 0 && (
                <>
                  <div className="mv-h">Loves</div>
                  <div className="mem-list">
                    {favourites.map((m) => (
                      <div className="mem" key={m.id}>
                        <MemIcon kind="heart" size={15} />
                        <span>{describeMemory(m)}</span>
                      </div>
                    ))}
                  </div>
                </>
              )}
              {aversions.length > 0 && (
                <>
                  <div className="mv-h">Dislikes</div>
                  <div className="mem-list">
                    {aversions.map((m) => (
                      <div className="mem" key={m.id}>
                        <MemIcon kind="alert" size={15} />
                        <span>{describeMemory(m)}</span>
                      </div>
                    ))}
                  </div>
                </>
              )}
              <div className="mv-h">Recent moments</div>
              {moments.length ? (
                moments.slice(0, 14).map((m) => (
                  <div className="moment" key={m.id}>
                    <time>{timeAgo(m.timestamp)}</time>
                    <span>{m.text}</span>
                  </div>
                ))
              ) : (
                <p className="hint">No moments recorded yet.</p>
              )}
            </>
          ) : (
            <>
              <div className="mv-title">No character yet</div>
              <p className="hint" style={{ fontSize: 14, maxWidth: 460 }}>
                Draw a stickman on the canvas and press <b>Bring to Life</b>. Everything it learns is stored only in this browser — no account, no server.
              </p>
            </>
          )}
        </div>
        <div>
          {profile && (
            <>
              <div className="mv-h" style={{ marginTop: 6 }}>
                Personality
              </div>
              {TRAITS.map((t) => (
                <div className="bar-row" key={t}>
                  <span>{TRAIT_LABEL[t]}</span>
                  <span className="bar">
                    <i style={{ width: `${profile.traits[t] * 100}%` }} />
                  </span>
                  <span style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{Math.round(profile.traits[t] * 100)}</span>
                </div>
              ))}
              <p className="hint" style={{ fontSize: 11.5 }}>
                Traits started from the name and drift slowly with experience.
              </p>
              {tendencies.length > 0 && (
                <div className="traits" style={{ marginTop: 6 }}>
                  {tendencies.map((t) => (
                    <span key={t} className="trait" style={{ fontSize: 11.5, padding: '4px 10px' }}>
                      {t}
                    </span>
                  ))}
                </div>
              )}
              <div className="mv-h">Relationship with you</div>
              {(Object.keys(RELATION_LABEL) as (keyof Relationship)[]).map((k) => (
                <div className="bar-row" key={k}>
                  <span>{RELATION_LABEL[k]}</span>
                  <span className="bar">
                    <i style={{ width: `${rel[k] * 100}%`, background: k === 'annoyance' || k === 'fearOfUser' ? 'linear-gradient(to right,#f87171,#fda4af)' : undefined }} />
                  </span>
                  <span style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{Math.round(rel[k] * 100)}</span>
                </div>
              ))}
              <p className="hint" style={{ fontSize: 11.5 }}>
                Built slowly through many interactions — one click never makes a friend.
              </p>
              <div className="mv-h">Powers</div>
              {profile.abilities
                .filter((a) => a.discovered)
                .map((a) => (
                  <div className="ability-row" key={a.id} style={{ color: ABILITY_INFO[a.id].hue }}>
                    {ABILITY_ICON[a.id]({ size: 18 })}
                    <div style={{ color: 'var(--text)' }}>
                      <div className="name">{ABILITY_INFO[a.id].label}</div>
                      <div className="desc">
                        {ABILITY_INFO[a.id].short} · used {a.uses}× · skill {Math.round((a.proficiency ?? 0) * 100)}%
                      </div>
                    </div>
                  </div>
                ))}
              {profile.abilities.filter((a) => !a.discovered && a.affinity >= 0.5).length > 0 && (
                <p className="hint">
                  {profile.abilities.filter((a) => !a.discovered && a.affinity >= 0.5).length} undiscovered power(s) are waiting. Keep playing — the right situation will reveal them.
                </p>
              )}
              {!profile.abilities.some((a) => a.discovered || a.affinity >= 0.5) && <p className="hint">No powers yet. Experiences can awaken them.</p>}
            </>
          )}

          <div className="mv-h">Data</div>
          <p className="hint" style={{ marginTop: 0 }}>
            Saved locally in this browser (IndexedDB). Export a backup to keep it safe or move it to another device.
          </p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn" onClick={exportData}>
              <Download size={14} /> Export
            </button>
            <button className="btn" onClick={() => fileRef.current?.click()}>
              <Upload size={14} /> Import
            </button>
            <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => e.target.files?.[0] && importData(e.target.files[0])} />
            {profile &&
              (confirm ? (
                <button className="btn danger" onClick={forget}>
                  Really forget {profile.name}?
                </button>
              ) : (
                <button className="btn danger" onClick={() => setConfirm(true)}>
                  <Trash2 size={14} /> Forget
                </button>
              ))}
          </div>
          {others.length > 0 && (
            <>
              <div className="mv-h">Other characters</div>
              <div className="mem-list">
                {others.map((r) => (
                  <button key={r.id} className="mem" style={{ textAlign: 'left' }} onClick={() => loadCharacter(r.id)}>
                    <span style={{ fontWeight: 600 }}>{r.name}</span>
                    <span className="hint" style={{ marginLeft: 'auto' }}>
                      seen {timeAgo(r.lastSeen)}
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
