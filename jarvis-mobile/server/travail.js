// Travail réel des agents. Un agent ne consomme rien tant qu'aucune tâche ne lui est
// confiée : il n'y a ni boucle de fond, ni réveil périodique. Au repos, coût nul.
import fs from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { byId, ECOSYSTEMS } from './agents.js';
import * as etat from './etat.js';
import * as notifications from './notifications.js';

const DATA_DIR = process.env.JARVIS_DATA_DIR || path.join(process.cwd(), 'data');
const FILE = path.join(DATA_DIR, 'travaux.json');
const MODEL = process.env.JARVIS_MODEL || 'claude-haiku-5-5';
/* Un rendu d'agent est un livrable court : plafonner protège la facture
   autant que la lisibilité. */
const MAX_JETONS = Number(process.env.JARVIS_MAX_JETONS_AGENT || 1200);
/* Garde-fou : jamais plus de tâches en parallèle que ça. */
const MAX_SIMULTANE = Number(process.env.JARVIS_MAX_AGENTS_ACTIFS || 3);

let state = { travaux: [], seq: 1 };
let timer = null;
function load() {
  try { const p = JSON.parse(fs.readFileSync(FILE, 'utf8')); if (p && Array.isArray(p.travaux)) state = { travaux: p.travaux, seq: Number(p.seq) || p.travaux.length + 1 }; }
  catch (_) { /* premier démarrage */ }
}
function save() { clearTimeout(timer); timer = setTimeout(saveNow, 80); }
function saveNow() {
  clearTimeout(timer);
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(FILE + '.tmp', JSON.stringify(state, null, 1));
    fs.renameSync(FILE + '.tmp', FILE);
  } catch (e) { console.error('travaux : écriture impossible', e.message); }
}
load();

/* Au redémarrage, une tâche restée « en cours » ne reprendra jamais seule :
   elle est marquée interrompue plutôt que de laisser un agent allumé pour rien. */
/* Le travail se fait dans ce processus : après un redémarrage, plus rien ne
   tourne. Tout agent encore marqué « working » est donc un reste, qu'il ait
   laissé une tâche derrière lui ou non, et il doit repasser en veille sans
   condition : sinon il resterait allumé pour toujours dans la console. */
function reprendre() {
  let n = 0;
  for (const t of state.travaux) if (t.etat === 'en_cours') { t.etat = 'interrompu'; t.fin = new Date().toISOString(); n++; }
  if (n) save();
  for (const [id, a] of Object.entries(etat.state.agents)) {
    if (a && a.state !== 'idle') etat.setAgent(id, { state: 'idle', task: '' });
  }
  return n;
}
reprendre();

let client = null;
function getClient() {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  if (!client) client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 120000, ...(process.env.ANTHROPIC_BASE_URL ? { baseURL: process.env.ANTHROPIC_BASE_URL } : {}) });
  return client;
}
function resetClient() { client = null; }

const enCours = () => state.travaux.filter((t) => t.etat === 'en_cours');
function liste({ agent = '', limite = 20 } = {}) {
  const l = agent ? state.travaux.filter((t) => t.agent === agent) : state.travaux;
  return l.slice(-limite).reverse();
}
const parId = (id) => state.travaux.find((t) => t.id === id) || null;

function consigne(agent) {
  const eco = ECOSYSTEMS[agent.eco];
  return [
    agent.prompt,
    '',
    `Tu fais partie de l'écosystème ${eco.name}. Jarvis vient de te confier la tâche ci-dessous.`,
    'Tu produis le livrable lui-même, pas un plan pour le produire, et tu réponds en français.',
    "Tu restes bref : l'essentiel tient en quinze lignes au plus.",
    "Tu n'as aucun outil et aucun accès au réseau : si la tâche exige une information que tu n'as pas, tu dis en une ligne ce qu'il te manque, puis tu livres ce que tu peux.",
  ].join('\n');
}

/* Lance une tâche sans bloquer la réponse à l'utilisateur. La promesse rendue
   sert aux tests ; en production personne ne l'attend. */
function lancer(agentId, tache) {
  const agent = byId(agentId);
  if (!agent) return { ok: false, raison: `Agent inconnu : ${agentId}` };
  if (!getClient()) return { ok: false, raison: "Aucune clé API : l'agent ne peut pas travailler" };
  if (enCours().length >= MAX_SIMULTANE) return { ok: false, raison: `Déjà ${MAX_SIMULTANE} tâches en cours, celle-ci attendra` };

  const t = {
    id: `t${state.seq++}-${Math.random().toString(36).slice(2, 7)}`,
    agent: agent.id, agentNom: agent.name, tache: String(tache || '').trim(),
    etat: 'en_cours', debut: new Date().toISOString(), fin: null, rendu: '', erreur: '',
  };
  state.travaux.push(t);
  if (state.travaux.length > 200) state.travaux.splice(0, state.travaux.length - 200);
  save();
  etat.setAgent(agent.id, { state: 'working', task: t.tache });

  const promesse = (async () => {
    try {
      const res = await getClient().messages.create({
        model: MODEL, max_tokens: MAX_JETONS,
        system: consigne(agent),
        messages: [{ role: 'user', content: t.tache }],
        output_config: { effort: 'low' },
      });
      const texte = (res.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
      t.rendu = texte || '(aucun rendu)';
      t.etat = 'fini';
      etat.addLog(agent.id, `${agent.name} a rendu : ${t.rendu.slice(0, 140)}${t.rendu.length > 140 ? '…' : ''}`, 'agent');
      notifications.envoyer({ titre: `${agent.name} a terminé`, corps: t.rendu.slice(0, 120), url: '/', tag: `travail-${t.id}` }).catch(() => {});
    } catch (e) {
      t.etat = 'echec';
      t.erreur = String((e && e.message) || e).slice(0, 200);
      etat.addLog(agent.id, `${agent.name} a échoué : ${t.erreur}`, 'agent');
    } finally {
      t.fin = new Date().toISOString();
      save();
      /* Retour en veille : l'agent ne consomme plus rien. */
      etat.setAgent(agent.id, { state: 'idle', task: '' });
    }
    return t;
  })();

  return { ok: true, travail: t, promesse };
}

export { lancer, liste, parId, enCours, reprendre, saveNow, resetClient, MAX_SIMULTANE, state };
