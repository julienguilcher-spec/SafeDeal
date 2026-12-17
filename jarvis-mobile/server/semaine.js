// Point du lundi : ce qui tombe dans les quinze prochains jours.
// Rien ici n'appelle Claude — c'est du formatage, donc aucun jeton consommé.
//
// Deux sources se complètent. L'agenda, que Jarvis remplit au fil des
// conversations, ne porte bien que le court terme : le brief du matin ne
// regarde que trois jours. Les échéances scolaires, elles, se connaissent des
// semaines à l'avance et doivent être vues venir de loin. D'où cette liste,
// tenue à part, et ce rapport hebdomadaire qui ouvre la fenêtre à quinze jours.
import fs from 'node:fs';
import path from 'node:path';
import * as agenda from './agenda.js';
import { sendMail, mailConfigured } from './mail.js';
import * as etat from './etat.js';

const DATA_DIR = process.env.JARVIS_DATA_DIR || path.join(process.cwd(), 'data');
const FILE = path.join(DATA_DIR, 'semaine.json');
const ECHEANCES_FILE = path.join(DATA_DIR, 'echeances.json');
const TZ = process.env.JARVIS_TIMEZONE || 'Europe/Paris';

const HEURE_RAPPORT = Number(process.env.JARVIS_HEURE_SEMAINE || 8);
const JOURS = Number(process.env.JARVIS_JOURS_SEMAINE || 15);
const actif = () => String(process.env.JARVIS_SEMAINE || 'on').toLowerCase() !== 'off';

/* Échéances de repli, relevées dans les propres dossiers de Julien le
   17 décembre 2026 — la fiche de chaque module et « ~/Desktop/Révision
   examens », qui porte un dossier par échéance. Chacune cite sa source, pour
   qu'on puisse la vérifier plutôt que me croire sur parole.
   Dès que DATA_DIR/echeances.json existe, il remplace cette liste : Julien ou
   Jarvis peuvent la tenir à jour sans toucher au code. */
const ECHEANCES_PAR_DEFAUT = [
  { date: '2027-01-05', heure: '15:00', module: 'Stats', quoi: 'Notes du problem set publiées', source: 'Z - Fiche module (FR).md' },
  { date: '2027-01-07', module: 'Maths', quoi: 'Research paper', source: 'Révision examens/2027-01-07 Maths research paper' },
  { date: '2027-01-08', module: 'Stats', quoi: 'Licence STATA à renouveler sur kcl.onthehub.com, avant l\'examen', source: 'Z - Fiche module (FR).md' },
  { date: '2027-01-12', heure: '14:00', module: 'Globalization', quoi: 'Essai 2 500 mots — 100 % de la note', source: 'Z - Fiche module (FR).md' },
  { date: '2027-01-14', heure: '14:00', module: 'WPI', quoi: 'Essai 2 500 mots — 100 % de la note', source: 'Z - Fiche module (FR).md' },
  { date: '2027-01-31', module: 'Stats', quoi: 'Examen écrit — date encore non publiée par KCL', source: 'Révision examens/2027-01-XX Stats examen écrit', imprecise: true },
];

function echeances() {
  try {
    const lu = JSON.parse(fs.readFileSync(ECHEANCES_FILE, 'utf8'));
    if (Array.isArray(lu)) return lu.filter((e) => e && e.date);
  } catch (_) { /* pas de fichier : on garde la liste de repli */ }
  return ECHEANCES_PAR_DEFAUT;
}

/* Date et jour locaux. Le fuseau compte : sur un serveur en UTC, un lundi
   00h30 à Paris est encore dimanche 23h30 en UTC, et le rapport sauterait. */
function local(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false, weekday: 'short',
  }).formatToParts(now).map((x) => [x.type, x.value]));
  return { jour: `${p.year}-${p.month}-${p.day}`, heure: Number(p.hour), nomJour: p.weekday };
}
const estLundi = (now = new Date()) => local(now).nomJour === 'Mon';

/* Semaine ISO, pour que le marqueur change le lundi et pas en milieu de
   semaine. Jeudi décide de l'année : c'est la règle ISO 8601. */
function semaineISO(now = new Date()) {
  const l = local(now);
  const d = new Date(`${l.jour}T00:00:00Z`);
  const jourSem = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - jourSem + 3);
  const jeudi = d.getTime();
  const premierJanvier = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const semaine = 1 + Math.round((jeudi - premierJanvier) / 604800000);
  return `${d.getUTCFullYear()}-S${String(semaine).padStart(2, '0')}`;
}

function marques() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch (_) { return {}; } }
function marquer(semaine, info = {}) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify({ semaine, ...info }, null, 1));
  } catch (_) { /* le marqueur est un confort, pas une condition */ }
}
const dejaFait = (now = new Date()) => marques().semaine === semaineISO(now);

/* ------------------------------------------------------------- assemblage */

/* Jours entiers qui séparent deux dates, comptés de minuit à minuit à Paris :
   une échéance « demain à 9h » doit dire 1, pas 0, même s'il reste 15 heures. */
function joursRestants(dateISO, now = new Date()) {
  const a = new Date(`${local(now).jour}T00:00:00Z`).getTime();
  const b = new Date(`${dateISO}T00:00:00Z`).getTime();
  return Math.round((b - a) / 86400000);
}

function prochainesEcheances(now = new Date(), jours = JOURS) {
  return echeances()
    .map((e) => ({ ...e, dans: joursRestants(e.date, now) }))
    .filter((e) => e.dans >= 0 && e.dans <= jours)
    .sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? -1 : 1));
}

function prochainsEvenements(now = new Date(), jours = JOURS) {
  const limite = now.getTime() + jours * 86400000;
  return agenda.upcoming(60).filter((e) => new Date(e.start).getTime() <= limite);
}

/* Compte à rebours en français, parce que « dans 26 jours » parle plus qu'une
   date seule quand l'échéance pèse 100 % d'une note. */
function delai(n) {
  if (n === 0) return "aujourd'hui";
  if (n === 1) return 'demain';
  if (n <= 7) return `dans ${n} jours`;
  return `dans ${n} jours`;
}

function texteRapport(now = new Date(), jours = JOURS) {
  const l = local(now);
  const ech = prochainesEcheances(now, jours);
  const evs = prochainsEvenements(now, jours);
  const lignes = [`Point du lundi ${l.jour.split('-').reverse().join('/')}. Voici tes quinze prochains jours.`, ''];

  if (ech.length) {
    lignes.push('ÉCHÉANCES');
    for (const e of ech) {
      const quand = e.imprecise ? `${e.module} — date non publiée` : `${e.date.split('-').reverse().join('/')}${e.heure ? ` à ${e.heure}` : ''}, ${delai(e.dans)}`;
      lignes.push(`  - ${quand}`);
      lignes.push(`    ${e.module} : ${e.quoi}`);
    }
  } else {
    lignes.push("ÉCHÉANCES : rien dans les quinze prochains jours.");
  }

  if (evs.length) {
    lignes.push('', 'AGENDA');
    for (const e of evs) lignes.push(`  - ${agenda.formatEvent(e)}`);
  }

  /* Ce qui n'est pas renseigné doit se voir, sinon une date manquante passe
     pour une absence d'échéance. */
  const floues = echeances().filter((e) => e.imprecise);
  if (floues.length) {
    lignes.push('', 'À FAIRE PRÉCISER');
    for (const e of floues) lignes.push(`  - ${e.module} : ${e.quoi}`);
  }

  lignes.push('', 'Jarvis');
  return lignes.join('\n');
}

/* ------------------------------------------------------------------- envoi */
const destinataire = () => process.env.MAIL_DEFAULT_TO || process.env.SMTP_USER || '';

async function envoyerRapport(now = new Date()) {
  const to = destinataire();
  if (!mailConfigured() || !to) return { envoye: false, raison: 'courriel non configuré' };
  const texte = texteRapport(now);
  const l = local(now);
  await sendMail({ to, subject: `Jarvis : ton point du lundi ${l.jour.split('-').reverse().join('/')}`, text: texte });
  const n = prochainesEcheances(now).length;
  etat.addLog(null, `Point du lundi envoyé — ${n} échéance(s) dans les ${JOURS} jours`, 'semaine');
  return { envoye: true, to, echeances: n };
}

const peutPartir = (now = new Date()) => actif() && estLundi(now) && local(now).heure === HEURE_RAPPORT && !dejaFait(now);

async function tick(now = new Date()) {
  if (!peutPartir(now)) return null;
  /* Marqué avant l'envoi : un échec ne doit pas relancer une tentative chaque
     minute pendant toute l'heure. */
  marquer(semaineISO(now), { tente: now.toISOString() });
  const r = await envoyerRapport(now);
  marquer(semaineISO(now), { fait: now.toISOString(), envoye: r.envoye });
  return r;
}

export {
  ECHEANCES_PAR_DEFAUT, HEURE_RAPPORT, JOURS, actif, echeances, local, estLundi,
  semaineISO, joursRestants, prochainesEcheances, prochainsEvenements, delai,
  texteRapport, envoyerRapport, peutPartir, tick, dejaFait, marquer, marques, destinataire,
};
