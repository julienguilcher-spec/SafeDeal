// Travaux réguliers : brief du matin, sauvegarde, repérage des relances,
// journal de presse de 15h et point du lundi.
// Tout est du formatage et ne consomme aucun jeton, à une exception près :
// le journal de 15h fait appel à Claude pour rédiger, soit quelques centimes
// par jour. Il se coupe avec JARVIS_JOURNAL=off.
import fs from 'node:fs';
import path from 'node:path';
import * as agenda from './agenda.js';
import * as deals from './deals.js';
import * as etat from './etat.js';
import { sendMail, mailConfigured } from './mail.js';
import * as notifications from './notifications.js';
import * as courrier from './courrier.js';
import * as journal from './journal.js';
import * as semaine from './semaine.js';
import { ask } from './brain.js';

const DATA_DIR = process.env.JARVIS_DATA_DIR || path.join(process.cwd(), 'data');
const FILE = path.join(DATA_DIR, 'planificateur.json');
const TZ = process.env.JARVIS_TIMEZONE || 'Europe/Paris';

/* Heures locales, modifiables par variable d'environnement. */
const HEURE_BRIEF = Number(process.env.JARVIS_HEURE_BRIEF || 7);
const HEURE_SAUVEGARDE = Number(process.env.JARVIS_HEURE_SAUVEGARDE || 3);

/* On retient le jour du dernier passage : après un redémarrage, le brief
   ne doit pas repartir une seconde fois. */
let marques = {};
try { marques = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch (_) { marques = {}; }
function marquer(cle, jour) {
  marques[cle] = jour;
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(marques, null, 1)); } catch (_) {}
}

/* Date et heure locales, sans dépendance : Intl fait la conversion de fuseau. */
function local(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('fr-FR', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'long',
  }).formatToParts(now).map((x) => [x.type, x.value]));
  return { jour: `${p.year}-${p.month}-${p.day}`, heure: Number(p.hour), minute: Number(p.minute), nomJour: p.weekday };
}

const destinataire = () => process.env.MAIL_DEFAULT_TO || process.env.SMTP_USER || '';

/* ------------------------------------------------------------------ brief */
function texteBrief(now = new Date()) {
  const l = local(now);
  const lignes = [`Bonjour. Voici ta journée du ${l.nomJour} ${l.jour.split('-').reverse().join('/')}.`, ''];

  const tous = agenda.upcoming(40);
  const debutJour = new Date(now); debutJour.setHours(0, 0, 0, 0);
  const auJour = (e) => local(new Date(e.start)).jour;
  const aujourdhui = tous.filter((e) => auJour(e) === l.jour);
  const troisJours = tous.filter((e) => auJour(e) !== l.jour && (new Date(e.start) - now) / 86400000 <= 3);

  lignes.push(aujourdhui.length ? 'AUJOURD’HUI' : 'AUJOURD’HUI : rien de prévu.');
  for (const e of aujourdhui) lignes.push(`  • ${agenda.formatEvent(e)}`);
  if (troisJours.length) {
    lignes.push('', 'DANS LES TROIS JOURS');
    for (const e of troisJours) lignes.push(`  • ${agenda.formatEvent(e)}`);
  }

  const ouverts = deals.list({ ouverts: true });
  if (ouverts.length) {
    const t = deals.totaux();
    lignes.push('', `DEALS EN COURS : ${ouverts.length}, soit ${deals.euros(t.ouvert)} en jeu`);
    for (const d of ouverts.slice(0, 8)) lignes.push(`  • ${deals.formatDeal(d)}`);
  }

  const dorm = deals.dormants(now);
  if (dorm.length) {
    lignes.push('', 'À RELANCER');
    for (const x of dorm.slice(0, 8)) lignes.push(`  • ${x.deal.nom}${x.deal.client ? ` (${x.deal.client})` : ''} : sans nouvelles depuis ${x.depuis} jours`);
  }

  lignes.push('', 'Jarvis');
  return lignes.join('\n');
}

async function envoyerBrief(now = new Date()) {
  const to = destinataire();
  if (!mailConfigured() || !to) return { envoye: false, raison: 'courriel non configuré' };
  const l = local(now);
  await sendMail({ to, subject: `Jarvis : ta journée du ${l.jour.split('-').reverse().join('/')}`, text: texteBrief(now) });
  etat.addLog(null, 'Brief du matin envoyé', 'planificateur');
  return { envoye: true, to };
}

/* ------------------------------------------------------------- sauvegarde */
function archive() {
  /* Les écritures sont groupées de quelques dizaines de millisecondes : on les
     force d'abord, sinon la sauvegarde manquerait les tout derniers changements. */
  try { agenda.saveNow(); deals.saveNow(); etat.saveNow(); } catch (_) {}
  const lire = (nom) => { try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, nom), 'utf8')); } catch (_) { return null; } };
  return JSON.stringify({
    date: new Date().toISOString(),
    agenda: lire('agenda.json'),
    deals: lire('deals.json'),
    etat: lire('etat.json'),
  }, null, 1);
}

async function envoyerSauvegarde(now = new Date()) {
  const to = destinataire();
  if (!mailConfigured() || !to) return { envoye: false, raison: 'courriel non configuré' };
  const l = local(now);
  const contenu = archive();
  await sendMail({
    to,
    subject: `Jarvis : sauvegarde du ${l.jour}`,
    text: "Sauvegarde quotidienne de l'agenda, des deals et du journal. Garde ce message : il permet de tout restaurer.",
    attachments: [{ filename: `jarvis-${l.jour}.json`, content: contenu, contentType: 'application/json' }],
  });
  return { envoye: true, to, octets: Buffer.byteLength(contenu) };
}

/* ---------------------------------------------------------- rappels
   Un rappel part une demi-heure avant le rendez-vous. On retient les
   événements déjà annoncés pour ne pas sonner deux fois. */
const AVANCE_MIN = Number(process.env.JARVIS_RAPPEL_MINUTES || 30);
let annonces = new Set(Array.isArray(marques.rappels) ? marques.rappels : []);

async function rappels(now = new Date()) {
  if (!notifications.actif()) return 0;
  const envoyes = [];
  for (const e of agenda.upcoming(30)) {
    const minutes = (new Date(e.start) - now) / 60000;
    if (minutes <= AVANCE_MIN && minutes > 0 && !annonces.has(e.id)) {
      annonces.add(e.id);
      envoyes.push(e);
    }
  }
  for (const e of envoyes) {
    await notifications.envoyer({
      titre: e.title,
      corps: `Dans ${Math.max(1, Math.round((new Date(e.start) - now) / 60000))} minutes${e.location ? ` · ${e.location}` : ''}`,
      url: '/', tag: `rdv-${e.id}`,
    }).catch(() => {});
  }
  if (envoyes.length) {
    /* On ne garde que les cent derniers identifiants : au-delà, l'événement
       est passé depuis longtemps et ne peut plus déclencher de rappel. */
    const liste = [...annonces].slice(-100);
    annonces = new Set(liste);
    marquer('rappels', liste);
  }
  return envoyes.length;
}

/* --------------------------------------------------------- courrier entrant
   Relevé toutes les quelques minutes. Inactif tant qu'aucun mot de passage
   n'est défini, et le module refuse de lui-même tout message qui n'en porte pas. */
const MINUTES_COURRIER = Math.max(2, Number(process.env.JARVIS_MINUTES_COURRIER || 3));
let compteurCourrier = 0;

/* ------------------------------------------------------------------ boucle */
async function tick(now = new Date()) {
  const l = local(now);
  const faits = [];
  try { const n = await rappels(now); if (n) faits.push(`${n} rappel(s)`); }
  catch (e) { console.error('rappels : échec', e.message); }

  if (courrier.actif() && ++compteurCourrier >= MINUTES_COURRIER) {
    compteurCourrier = 0;
    try { const r = await courrier.relever({ ask }); if (r.traites) faits.push(`${r.traites} courriel(s) traité(s)`); }
    catch (e) { console.error('courriel entrant : échec', e.message); }
  }
  if (l.heure === HEURE_BRIEF && marques.brief !== l.jour) {
    marquer('brief', l.jour);
    try { const r = await envoyerBrief(now); faits.push(`brief ${r.envoye ? 'envoyé' : r.raison}`); }
    catch (e) { console.error('brief : échec', e.message); }
  }
  if (l.heure === HEURE_SAUVEGARDE && marques.sauvegarde !== l.jour) {
    marquer('sauvegarde', l.jour);
    try { const r = await envoyerSauvegarde(now); faits.push(`sauvegarde ${r.envoye ? 'envoyée' : r.raison}`); }
    catch (e) { console.error('sauvegarde : échec', e.message); }
  }
  /* Le journal tient son propre marqueur et sa propre heure : il sait seul
     s'il doit partir, et il ne part qu'une fois par jour. */
  try { const r = await journal.tick(now); if (r) faits.push(`journal ${r.envoye ? `envoyé (${r.total} dépêches)` : r.raison}`); }
  catch (e) { console.error('journal : échec', e.message); }
  /* Le point du lundi tient lui aussi son marqueur, à la semaine ISO. */
  try { const r = await semaine.tick(now); if (r) faits.push(`point du lundi ${r.envoye ? 'envoyé' : r.raison}`); }
  catch (e) { console.error('point du lundi : échec', e.message); }
  return faits;
}

let boucle = null;
function demarrer() {
  if (boucle) return;
  /* Une vérification par minute suffit, et ne coûte rien. */
  boucle = setInterval(() => { tick().catch(() => {}); }, 60000);
  boucle.unref();
}
function arreter() { clearInterval(boucle); boucle = null; }

export { demarrer, arreter, tick, rappels, texteBrief, envoyerBrief, envoyerSauvegarde, archive, local, HEURE_BRIEF, HEURE_SAUVEGARDE, AVANCE_MIN, MINUTES_COURRIER };
