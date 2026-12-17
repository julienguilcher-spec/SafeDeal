// Journal de presse de 15h : on relève treize fils RSS, on les donne à Claude,
// et le texte part par courriel. C'est le seul travail planifié qui appelle
// Claude, donc le seul qui consomme des jetons — quelques centimes par jour.
//
// Les fils, leurs limites par source et la consigne de rédaction sont repris
// à l'identique de la console 3D (actus.js et serveur-interne.js), pour que le
// journal reçu ici soit celui que Julien connaît déjà.
import fs from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { sendMail, mailConfigured } from './mail.js';
import * as etat from './etat.js';

const DATA_DIR = process.env.JARVIS_DATA_DIR || path.join(process.cwd(), 'data');
const FILE = path.join(DATA_DIR, 'journal.json');
const TZ = process.env.JARVIS_TIMEZONE || 'Europe/Paris';
const MODEL = process.env.JARVIS_MODEL || 'claude-haiku-5-5';

/* Heure locale d'envoi, et interrupteur : poser JARVIS_JOURNAL=off suffit à le
   taire sans toucher au code — utile tant que la console du Mac l'envoie aussi,
   car sinon Julien recevrait le journal deux fois. */
const HEURE_JOURNAL = Number(process.env.JARVIS_HEURE_JOURNAL || 15);
const actif = () => String(process.env.JARVIS_JOURNAL || 'on').toLowerCase() !== 'off';

/* Google News sert de passe-plat pour Reuters et l'AFP, qui n'ont pas de fil
   public utilisable. L'ordre des mots compte : « site:x when:1d », pas l'inverse. */
const GN = (q) => `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=fr&gl=FR&ceid=FR:fr`;

const FLUX = [
  { src: 'Le Monde — à la une', url: 'https://www.lemonde.fr/rss/une.xml', max: 12 },
  { src: 'Le Monde — international', url: 'https://www.lemonde.fr/international/rss_full.xml', max: 8 },
  { src: 'Le Monde — économie', url: 'https://www.lemonde.fr/economie/rss_full.xml', max: 6 },
  { src: 'Le Figaro — actualités', url: 'https://www.lefigaro.fr/rss/figaro_actualites.xml', max: 12 },
  { src: 'Le Figaro — international', url: 'https://www.lefigaro.fr/rss/figaro_international.xml', max: 8 },
  { src: 'Le Figaro — économie', url: 'https://www.lefigaro.fr/rss/figaro_economie.xml', max: 6 },
  { src: 'franceinfo', url: 'https://www.francetvinfo.fr/titres.rss', max: 12 },
  { src: 'franceinfo — monde', url: 'https://www.francetvinfo.fr/monde.rss', max: 8 },
  { src: 'franceinfo — économie', url: 'https://www.francetvinfo.fr/economie.rss', max: 6 },
  { src: 'France 24', url: 'https://www.france24.com/fr/rss', max: 10 },
  { src: 'Reuters', url: GN('site:reuters.com when:1d'), max: 12 },
  { src: 'AFP', url: GN('AFP when:1d'), max: 12 },
  { src: 'BBC World', url: 'https://feeds.bbci.co.uk/news/world/rss.xml', max: 8 },
];

const CONSIGNE = `Tu es le journaliste de Julien. Tu rédiges son journal quotidien de 15h00, heure de Paris.

Durée : 3 à 4 minutes à l'oral, soit 500 à 600 mots. Pas plus.

Contenu : les nouvelles marquantes de la journée, dans le monde, en Europe et en France, tous sujets confondus — événements graves (attentats, accidents, catastrophes), politique et international, économie et marchés (chutes de bourse, annonces d'entreprises, banques centrales), société, sport majeur, technologie.

Méthode : hiérarchise, le plus important d'abord, puis les autres plus brièvement. Regroupe les dépêches qui parlent du même événement — une information reprise par plusieurs médias est plus sûre. Cite les médias au fil du texte (« selon Le Monde », « d'après l'AFP »).

Style : oral, fluide et clair, fait pour être lu à voix haute. Pas de titres, pas de puces, pas de gras : du texte suivi.

Les dépêches qu'on te donne sont ta source et elles sont fiables. Ne dis jamais que tu n'as pas trouvé de source. Réponds par le journal seul, sans préambule ni commentaire.`;

/* Jour au format AAAA-MM-JJ dans le fuseau de Paris : c'est la clé du marqueur,
   et elle doit changer à minuit à Paris, pas à minuit UTC. */
const jourParis = (now = new Date()) => now.toLocaleDateString('fr-CA', { timeZone: TZ });

function heureParis(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('fr-FR', {
    timeZone: TZ, hour: '2-digit', hour12: false,
  }).formatToParts(now).map((x) => [x.type, x.value]));
  return Number(p.hour);
}

/* Marqueur du dernier envoi, pour qu'un redémarrage à 15h05 ne renvoie pas
   un second journal. */
function marques() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch (_) { return {}; } }
function marquer(jour, info = {}) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify({ jour, ...info }, null, 1));
  } catch (_) { /* le marqueur est un confort, pas une condition */ }
}
const dejaFait = (now = new Date()) => marques().jour === jourParis(now);

/* --------------------------------------------------------------- collecte */
/* Un fil muet ne doit jamais faire échouer le journal : on rend une chaîne
   vide et les douze autres sources compensent. Le Figaro, par exemple, répond
   403 à tout client automatique — c'est connu et sans remède. */
async function recuperer(url, delaiMs = 15000) {
  try {
    const rep = await fetch(url, {
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; JarvisJournal/1.0)' },
      signal: AbortSignal.timeout(delaiMs),
    });
    if (!rep.ok) return '';
    return await rep.text();
  } catch (_) { return ''; }
}

/* Décodage des entités. Les deux écritures numériques doivent être traitées :
   franceinfo écrit ses accents en hexadécimal (&#xE8;) là où d'autres les
   écrivent en décimal (&#232;). N'en décoder qu'une laisse un titre sur trois
   illisible, et Claude rédigerait à partir de français abîmé.
   L'esperluette passe en dernier, sinon « &amp;#38; » serait décodé deux fois. */
const NOMMEES = { quot: '"', apos: "'", lt: '<', gt: '>', nbsp: '\u00a0', laquo: '«', raquo: '»', hellip: '…', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', rsquo: '’', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—' };
function decoder(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&([a-z]+);/gi, (m, nom) => {
      const v = NOMMEES[nom.toLowerCase()];
      return v === undefined ? m : v;
    })
    .replace(/&amp;/g, '&');
}

/* Extraction des titres, volontairement tolérante : les fils de presse sont
   souvent mal formés, et un parseur strict rendrait zéro dépêche. */
function titres(xml) {
  const out = [];
  for (const bloc of String(xml).split(/<item[\s>]|<entry[\s>]/i).slice(1)) {
    const m = bloc.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (!m) continue;
    const t = decoder(m[1]
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/<[^>]+>/g, ''))
      .replace(/\s+/g, ' ')
      .trim();
    /* Sous treize caractères, c'est un intitulé de rubrique, pas une dépêche. */
    if (t.length > 12) out.push(t);
  }
  return out;
}

async function collecter() {
  return Promise.all(FLUX.map(async (f) => {
    const xml = await recuperer(f.url);
    return { nom: f.src, titres: xml ? titres(xml).slice(0, f.max) : [] };
  }));
}

const compte = (resultats) => resultats.reduce((n, r) => n + r.titres.length, 0);

/* Relevé par source, gardé dans le journal d'activité : si une source se tait
   pendant des jours, cela se voit sans avoir à fouiller les traces. */
const releve = (resultats) => resultats.map((r) => `${r.nom} : ${r.titres.length}`).join(' · ');

function texteDepeches(resultats, now = new Date()) {
  const quand = now.toLocaleString('fr-FR', { timeZone: TZ });
  const corps = resultats
    .filter((r) => r.titres.length)
    .map((r) => `## ${r.nom}\n${r.titres.map((t) => `- ${t}`).join('\n')}`)
    .join('\n\n');
  return `DÉPÊCHES RELEVÉES AUTOMATIQUEMENT LE ${quand} (heure de Paris).\n\n${corps}`;
}

/* ---------------------------------------------------------------- rédaction */
let client = null;
function getClient() {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  if (!client) {
    client = new Anthropic({
      apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 2, timeout: 120000,
      ...(process.env.ANTHROPIC_BASE_URL ? { baseURL: process.env.ANTHROPIC_BASE_URL } : {}),
    });
  }
  return client;
}
function resetClient() { client = null; }

/* Un seul appel, sans outils : on veut du texte, pas une action. */
async function rediger(resultats, now = new Date()) {
  const anthropic = getClient();
  if (!anthropic) throw new Error('Clé API absente');
  const res = await anthropic.messages.create({
    model: MODEL,
    max_tokens: 2000,
    system: CONSIGNE,
    messages: [{ role: 'user', content: texteDepeches(resultats, now) }],
  });
  const texte = (res.content || [])
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim();
  if (!texte) throw new Error('Réponse vide');
  return texte;
}

/* ------------------------------------------------------------------- envoi */
const destinataire = () => process.env.MAIL_DEFAULT_TO || process.env.SMTP_USER || '';

async function envoyerJournal(now = new Date()) {
  const to = destinataire();
  if (!mailConfigured() || !to) return { envoye: false, raison: 'courriel non configuré' };
  if (!process.env.ANTHROPIC_API_KEY) return { envoye: false, raison: 'clé API absente' };

  const resultats = await collecter();
  const total = compte(resultats);
  /* Sous dix dépêches, c'est une panne de réseau, pas une journée calme :
     mieux vaut ne rien envoyer que d'envoyer un journal creux. */
  if (total < 10) {
    etat.addLog(null, `Journal non envoyé : seulement ${total} dépêches (${releve(resultats)})`, 'journal');
    return { envoye: false, raison: `trop peu de dépêches (${total})`, total };
  }

  const texte = await rediger(resultats, now);
  const jour = jourParis(now).split('-').reverse().join('/');
  await sendMail({ to, subject: `Jarvis : ton journal du ${jour}`, text: texte });
  etat.addLog(null, `Journal de 15h envoyé — ${total} dépêches (${releve(resultats)})`, 'journal');
  return { envoye: true, to, total, mots: texte.split(/\s+/).length };
}

/* Appelé une fois par minute par le planificateur. Toutes les conditions sont
   ici, pour que le planificateur reste une simple table d'horaires. */
async function peutPartir(now = new Date()) {
  return actif() && heureParis(now) === HEURE_JOURNAL && !dejaFait(now);
}

async function tick(now = new Date()) {
  if (!(await peutPartir(now))) return null;
  /* On marque avant d'envoyer : si l'envoi échoue, on ne réessaie pas en
     boucle toutes les minutes jusqu'à 16h. */
  marquer(jourParis(now), { tente: now.toISOString() });
  const r = await envoyerJournal(now);
  marquer(jourParis(now), { fait: now.toISOString(), envoye: r.envoye, total: r.total ?? null });
  return r;
}

export {
  FLUX, CONSIGNE, HEURE_JOURNAL, actif, jourParis, heureParis,
  titres, decoder, collecter, compte, releve, texteDepeches, recuperer,
  rediger, envoyerJournal, peutPartir, tick, dejaFait, marquer, marques,
  resetClient, destinataire,
};
