// Suivi des deals : montant, étape, prochaine action, relance.
// Même forme que l'agenda : un fichier JSON dans le dossier persistant, écriture atomique.
import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = process.env.JARVIS_DATA_DIR || path.join(process.cwd(), 'data');
const FILE = path.join(DATA_DIR, 'deals.json');

/* Les étapes vont de la piste à la signature. L'ordre compte : il sert au tri
   et à décider quand une relance s'impose. */
const ETAPES = ['piste', 'contact', 'proposition', 'negociation', 'gagne', 'perdu'];
const ETAPE_LABEL = {
  piste: 'piste', contact: 'en contact', proposition: 'proposition envoyée',
  negociation: 'en négociation', gagne: 'gagné', perdu: 'perdu',
};
/* Délai au bout duquel un deal sans nouvelles mérite une relance, par étape. */
const DELAI_RELANCE = { piste: 14, contact: 10, proposition: 7, negociation: 5, gagne: 0, perdu: 0 };

const ferme = (etape) => etape === 'gagne' || etape === 'perdu';

let state = { deals: [], seq: 1 };
let timer = null;

function load() {
  try {
    const p = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (p && Array.isArray(p.deals)) state = { deals: p.deals, seq: Number(p.seq) || p.deals.length + 1 };
  } catch (_) { /* premier démarrage */ }
}
function save() {
  clearTimeout(timer);
  timer = setTimeout(saveNow, 80);
}
function saveNow() {
  clearTimeout(timer);
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(FILE + '.tmp', JSON.stringify(state, null, 1));
    fs.renameSync(FILE + '.tmp', FILE);
  } catch (e) { console.error('deals : écriture impossible', e.message); }
}
load();

const strip = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const jours = (depuis, jusqu = new Date()) => Math.floor((jusqu - new Date(depuis)) / 86400000);

function normEtape(v) {
  const t = strip(v);
  if (!t) return 'piste';
  if (ETAPES.includes(t)) return t;
  if (/gagn|sign|clos|remport/.test(t)) return 'gagne';
  if (/perdu|refus|abandon/.test(t)) return 'perdu';
  if (/negoc/.test(t)) return 'negociation';
  if (/propos|devis|offre/.test(t)) return 'proposition';
  if (/contact|echange|appel|rdv/.test(t)) return 'contact';
  return 'piste';
}

/* Ce qui est encore en jeu passe devant, du plus avancé au moins avancé, puis
   les gros montants. Le gagné suit, le perdu ferme la marche. */
function rang(d) { return d.etape === 'perdu' ? 2 : d.etape === 'gagne' ? 1 : 0; }
function list({ ouverts = false } = {}) {
  const l = state.deals.filter((d) => (ouverts ? !ferme(d.etape) : true));
  return l.slice().sort((a, b) =>
    (rang(a) - rang(b))
    || (ETAPES.indexOf(b.etape) - ETAPES.indexOf(a.etape))
    || ((b.montant || 0) - (a.montant || 0)));
}

function find(query) {
  const q = strip(query);
  if (!q) return null;
  const candidats = state.deals.filter((d) => strip(`${d.nom} ${d.client}`).includes(q));
  if (!candidats.length) return null;
  /* À égalité, on préfère un deal encore ouvert : c'est celui dont on parle. */
  return candidats.sort((a, b) => Number(ferme(a.etape)) - Number(ferme(b.etape)))[0];
}

function create({ nom, client = '', montant = 0, etape = 'piste', prochaine_action = '', echeance = '', notes = '', agent = null }) {
  const now = new Date().toISOString();
  const d = {
    id: `d${state.seq++}-${Math.random().toString(36).slice(2, 7)}`,
    nom: String(nom || '').trim() || 'Deal sans nom',
    client: String(client || '').trim(),
    montant: Number(montant) || 0,
    etape: normEtape(etape),
    prochaine_action: String(prochaine_action || '').trim(),
    echeance: echeance || '',
    notes: String(notes || '').trim(),
    agent: agent || null,
    cree: now,
    maj: now,
    historique: [{ at: now, texte: `Créé à l'étape « ${ETAPE_LABEL[normEtape(etape)]} »` }],
  };
  state.deals.push(d);
  save();
  return d;
}

function update(id, patch = {}) {
  const d = state.deals.find((x) => x.id === id);
  if (!d) return null;
  const avant = d.etape;
  if (patch.nom !== undefined) d.nom = String(patch.nom).trim() || d.nom;
  if (patch.client !== undefined) d.client = String(patch.client).trim();
  if (patch.montant !== undefined) d.montant = Number(patch.montant) || 0;
  if (patch.etape !== undefined) d.etape = normEtape(patch.etape);
  if (patch.prochaine_action !== undefined) d.prochaine_action = String(patch.prochaine_action).trim();
  if (patch.echeance !== undefined) d.echeance = patch.echeance || '';
  if (patch.notes !== undefined) d.notes = String(patch.notes).trim();
  if (patch.agent !== undefined) d.agent = patch.agent || null;
  d.maj = new Date().toISOString();
  const texte = patch.journal || (avant !== d.etape ? `Passé de « ${ETAPE_LABEL[avant]} » à « ${ETAPE_LABEL[d.etape]} »` : 'Mis à jour');
  d.historique.push({ at: d.maj, texte });
  if (d.historique.length > 50) d.historique.splice(0, d.historique.length - 50);
  save();
  return d;
}

function remove(id) {
  const i = state.deals.findIndex((x) => x.id === id);
  if (i < 0) return false;
  state.deals.splice(i, 1);
  save();
  return true;
}

/* Deals ouverts sans mouvement depuis plus longtemps que le délai de leur étape. */
function dormants(maintenant = new Date()) {
  return list({ ouverts: true })
    .map((d) => ({ deal: d, depuis: jours(d.maj, maintenant), seuil: DELAI_RELANCE[d.etape] || 7 }))
    .filter((x) => x.seuil > 0 && x.depuis >= x.seuil)
    .sort((a, b) => b.depuis - a.depuis);
}

/* Somme des montants encore en jeu, et ce qui est déjà signé. */
function totaux() {
  let ouvert = 0, gagne = 0, perdu = 0;
  for (const d of state.deals) {
    if (d.etape === 'gagne') gagne += d.montant || 0;
    else if (d.etape === 'perdu') perdu += d.montant || 0;
    else ouvert += d.montant || 0;
  }
  return { ouvert, gagne, perdu, nombre: state.deals.length, ouverts: list({ ouverts: true }).length };
}

const euros = (n) => (Number(n) || 0).toLocaleString('fr-FR', { maximumFractionDigits: 0 }).replace(/ | /g, ' ') + ' €';

function formatDeal(d) {
  const bouts = [d.nom];
  if (d.client && !strip(d.nom).includes(strip(d.client))) bouts.push(`chez ${d.client}`);
  if (d.montant) bouts.push(euros(d.montant));
  bouts.push(ETAPE_LABEL[d.etape]);
  if (d.prochaine_action && !ferme(d.etape)) bouts.push(`à faire : ${d.prochaine_action}`);
  return bouts.join(', ');
}

export { list, find, create, update, remove, dormants, totaux, formatDeal, normEtape, euros, saveNow, ETAPES, ETAPE_LABEL, DELAI_RELANCE, state };
