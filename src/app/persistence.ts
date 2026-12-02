import { useDoc } from '../store/doc';
import { useUI } from '../store/ui';
import { flushCharacterSaves, useCharacter } from '../store/character';
import { requestPersistence, storage } from '../storage/db';
import { engine } from '../engine/engine';

let docTimer: number | undefined;
let started = false;

function saveDocNow() {
  const d = useDoc.getState();
  storage.saveDoc({ layers: d.layers, activeLayerId: d.activeLayerId }).catch(console.error);
}

export async function loadCharacter(id: string) {
  const p = await storage.getCharacter(id);
  if (!p) return;
  const [mems, moments, eps] = await Promise.all([storage.loadMemories(id), storage.loadMoments(id), storage.loadEpisodes(id)]);
  const cs = useCharacter.getState();
  engine.sim.saveInnerState();
  cs.setProfile({ ...p, lastSeen: Date.now() }, mems, moments, eps);
  engine.restore(p);
  const ui = useUI.getState();
  if (ui.stage === 'live') engine.enterLive(false);
  else ui.set({ view: 'play', stage: 'live' });
}

/** Load the document and current character from IndexedDB. */
export async function reloadEverything() {
  const doc = await storage.loadDoc();
  if (doc && doc.layers?.length) useDoc.getState().load(doc);
  const cs = useCharacter.getState();
  await cs.refreshRoster();
  const id = await storage.getMeta<string | null>('currentCharacterId');
  if (id) {
    const p = await storage.getCharacter(id);
    if (p) {
      const [mems, moments, eps] = await Promise.all([storage.loadMemories(id), storage.loadMoments(id), storage.loadEpisodes(id)]);
      const away = Date.now() - p.lastSeen;
      // keep the real lastSeen until the mind has applied the time away (sim.spawn)
      cs.setProfile(p, mems, moments, eps);
      engine.restore(p);
      const ui = useUI.getState();
      ui.set({ view: 'play', stage: 'live' });
      if (ui.stage === 'live') engine.enterLive(false);
      if (away > 60_000) {
        engine.sim.bus.emit({ type: 'user.returned', away: away / 1000 });
        const n = mems.length;
        ui.toast(n ? `Welcome back! ${p.name} still remembers ${n} thing${n === 1 ? '' : 's'}.` : `Welcome back! ${p.name} missed you.`, 'magic');
        cs.addMoment(`${p.name} woke up again.`, 'spark');
      }
      return;
    }
  }
  engine.forgetCharacter();
  cs.setProfile(null);
}

export async function boot() {
  if (started) return;
  started = true;
  requestPersistence();
  try {
    await reloadEverything();
  } catch (e) {
    console.error('Failed to load saved data', e);
    useUI.getState().toast('Could not read saved data from this browser.', 'warn');
  }
  // autosave the drawing
  useDoc.subscribe((s, prev) => {
    if (s.layers === prev.layers && s.activeLayerId === prev.activeLayerId) return;
    clearTimeout(docTimer);
    docTimer = window.setTimeout(saveDocNow, 700);
  });
  const flush = () => {
    clearTimeout(docTimer);
    saveDocNow();
    engine.sim.saveInnerState();
    flushCharacterSaves();
  };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush());
}
