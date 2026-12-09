// État partagé : ce que font les agents, et le journal des actions.
// C'est la mémoire commune du téléphone et de la console 3D.
import fs from 'node:fs';
import path from 'node:path';
import { AGENTS } from './agents.js';

const DATA_DIR = process.env.JARVIS_DATA_DIR || path.join(process.cwd(), 'data');
const FILE = path.join(DATA_DIR, 'etat.json');

const vide = () => ({
  agents: Object.fromEntries(AGENTS.map((a) => [a.id, { state: 'idle', task: '', updated: new Date().toISOString() }])),
  log: [],
  mission: { project: '', progress: 0, step: '' },
  revision: 1,
});
let state = vide();
let timer = null;

function load() {
  try {
    const parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (parsed && parsed.agents) {
      state = { ...vide(), ...parsed };
      // un agent ajouté depuis la dernière sauvegarde doit exister malgré tout
      for (const a of AGENTS) if (!state.agents[a.id]) state.agents[a.id] = { state: 'idle', task: '', updated: new Date().toISOString() };
    }
  } catch (_) { /* premier démarrage */ }
}
function save() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(FILE + '.tmp', JSON.stringify(state, null, 1));
      fs.renameSync(FILE + '.tmp', FILE);
    } catch (e) { console.error('état : écriture impossible', e.message); }
  }, 80);
}
function saveNow() { clearTimeout(timer); try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(state, null, 1)); } catch (_) {} }
load();

/* La révision augmente à chaque changement : la console sait ainsi s'il y a du neuf
   sans tout relire. */
function touch() { state.revision++; save(); }

function setAgent(id, patch = {}) {
  const cur = state.agents[id];
  if (!cur) return null;
  if (patch.state !== undefined) cur.state = patch.state;
  if (patch.task !== undefined) cur.task = String(patch.task || '');
  cur.updated = new Date().toISOString();
  touch();
  return cur;
}
function addLog(agentId, text, source = 'mobile') {
  state.log.push({ agent: agentId || null, text: String(text || ''), source, at: new Date().toISOString() });
  if (state.log.length > 200) state.log.splice(0, state.log.length - 200);
  touch();
}
function setMission(patch = {}) { Object.assign(state.mission, patch); touch(); }
function snapshot(limitLog = 25) {
  return { agents: state.agents, log: state.log.slice(-limitLog), mission: state.mission, revision: state.revision };
}
function workingCount() { return Object.values(state.agents).filter((a) => a.state === 'working').length; }

export { setAgent, addLog, setMission, snapshot, workingCount, saveNow, state };
