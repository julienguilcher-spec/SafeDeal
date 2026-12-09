// Cerveau : outils que Claude peut déclencher, et repli par règles quand aucune clé n'est fournie.
import Anthropic from '@anthropic-ai/sdk';
import * as agenda from './agenda.js';
import * as deals from './deals.js';
import { sendMail, mailConfigured } from './mail.js';
import { AGENTS, JARVIS_PROMPT, byId, agentPrompt, ECOSYSTEMS } from './agents.js';
import * as etat from './etat.js';
import * as travail from './travail.js';

const MODEL = process.env.JARVIS_MODEL || 'claude-haiku-5-5';
const TZ = process.env.JARVIS_TIMEZONE || 'Europe/Paris';
let client = null;
function getClient() {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  if (!client) client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 2, timeout: 60000, ...(process.env.ANTHROPIC_BASE_URL ? { baseURL: process.env.ANTHROPIC_BASE_URL } : {}) });
  return client;
}
const hasKey = () => !!process.env.ANTHROPIC_API_KEY;
function resetClient() { client = null; travail.resetClient(); }
/* Vérifie une clé sans consommer de jetons : la liste des modèles suffit. */
async function verifierCle(cle) {
  const essai = new Anthropic({ apiKey: cle, maxRetries: 0, timeout: 20000, ...(process.env.ANTHROPIC_BASE_URL ? { baseURL: process.env.ANTHROPIC_BASE_URL } : {}) });
  await essai.models.list({ limit: 1 });
  return true;
}

/* ---------------------------------------------------------------- outils */
const obj = (props, required) => ({ type: 'object', properties: props, required, additionalProperties: false });
const TOOLS = [
  {
    name: 'ajouter_evenement', strict: true,
    description: "Inscrit un événement dans l'agenda. À utiliser dès que l'utilisateur annonce un rendez-vous, un deal signé, une échéance, un appel ou une tâche datée.",
    input_schema: obj({
      titre: { type: 'string', description: "Intitulé court, sans la date. Exemple : « Signature contrat Dupont »." },
      debut: { type: 'string', description: "Date et heure de début au format ISO 8601 avec décalage, par exemple 2026-12-10T14:00:00+01:00." },
      duree_minutes: { type: 'integer', description: 'Durée en minutes. 60 par défaut.' },
      lieu: { type: 'string', description: "Lieu ou lien de visioconférence. Chaîne vide si inconnu." },
      notes: { type: 'string', description: 'Précisions utiles. Chaîne vide si aucune.' },
    }, ['titre', 'debut', 'duree_minutes', 'lieu', 'notes']),
  },
  {
    name: 'deplacer_evenement', strict: true,
    description: "Déplace un événement existant, retrouvé d'après quelques mots de son intitulé.",
    input_schema: obj({
      recherche: { type: 'string', description: "Mots présents dans l'intitulé, par exemple « Dupont »." },
      nouveau_debut: { type: 'string', description: 'Nouvelle date ISO 8601 avec décalage.' },
    }, ['recherche', 'nouveau_debut']),
  },
  {
    name: 'supprimer_evenement', strict: true,
    description: "Supprime un événement retrouvé d'après quelques mots de son intitulé.",
    input_schema: obj({ recherche: { type: 'string', description: "Mots présents dans l'intitulé." } }, ['recherche']),
  },
  {
    name: 'lister_agenda', strict: true,
    description: "Donne les prochains événements de l'agenda. À utiliser pour répondre à « qu'est-ce que j'ai cette semaine ».",
    input_schema: obj({ nombre: { type: 'integer', description: "Nombre d'événements à lire, 10 par défaut." } }, ['nombre']),
  },
  {
    name: 'envoyer_mail', strict: true,
    description: "Envoie un courriel. À n'utiliser que si l'utilisateur demande explicitement d'envoyer un message.",
    input_schema: obj({
      destinataire: { type: 'string', description: "Adresse du destinataire. Chaîne vide pour utiliser l'adresse par défaut de l'utilisateur." },
      sujet: { type: 'string' },
      corps: { type: 'string', description: 'Texte du message, en français.' },
    }, ['destinataire', 'sujet', 'corps']),
  },
  {
    name: 'deleguer_tache', strict: true,
    description: "Confie une tâche à un agent. La console fait passer la consigne par le CEO de son écosystème.",
    input_schema: obj({
      agent: { type: 'string', description: `Identifiant de l'agent parmi : ${AGENTS.map((a) => a.id).join(', ')}.` },
      tache: { type: 'string', description: "Objectif confié, formulé clairement." },
    }, ['agent', 'tache']),
  },
  {
    name: 'creer_deal', strict: true,
    description: "Ouvre le suivi d'un deal. À utiliser dès qu'une affaire, un devis, une proposition ou un client potentiel est évoqué pour la première fois.",
    input_schema: obj({
      nom: { type: 'string', description: "Intitulé court du deal. Exemple : « Refonte boutique Dupont »." },
      client: { type: 'string', description: 'Nom du client ou de la société. Chaîne vide si inconnu.' },
      montant: { type: 'integer', description: 'Montant en euros, entier. Zéro si inconnu.' },
      etape: { type: 'string', description: `Étape parmi : ${deals.ETAPES.join(', ')}. « piste » par défaut.` },
      prochaine_action: { type: 'string', description: 'Ce qui reste à faire. Chaîne vide si rien de précis.' },
      notes: { type: 'string', description: 'Précisions utiles. Chaîne vide si aucune.' },
    }, ['nom', 'client', 'montant', 'etape', 'prochaine_action', 'notes']),
  },
  {
    name: 'maj_deal', strict: true,
    description: "Met à jour un deal existant, retrouvé d'après quelques mots de son nom ou de son client. À utiliser quand une affaire avance, est signée ou est perdue.",
    input_schema: obj({
      recherche: { type: 'string', description: 'Mots présents dans le nom du deal ou du client.' },
      etape: { type: 'string', description: `Nouvelle étape parmi : ${deals.ETAPES.join(', ')}. Chaîne vide pour ne pas changer.` },
      montant: { type: 'integer', description: 'Nouveau montant en euros. Zéro pour ne pas changer.' },
      prochaine_action: { type: 'string', description: 'Nouvelle prochaine action. Chaîne vide pour ne pas changer.' },
      journal: { type: 'string', description: "Ce qui vient de se passer, en une phrase. Chaîne vide si rien à noter." },
    }, ['recherche', 'etape', 'montant', 'prochaine_action', 'journal']),
  },
  {
    name: 'lister_deals', strict: true,
    description: "Donne les deals suivis, avec montant et étape. À utiliser pour « où en sont mes deals », « combien j'ai en jeu », « qu'est-ce qu'il faut relancer ».",
    input_schema: obj({
      ouverts_seulement: { type: 'boolean', description: 'Vrai pour ne garder que les deals ni gagnés ni perdus.' },
    }, ['ouverts_seulement']),
  },
  {
    name: 'chercher_historique', strict: true,
    description: "Cherche dans la mémoire : journal des échanges, agenda passé et à venir, deals. À utiliser pour « qu'est-ce qu'on avait dit sur untel », « quand ai-je vu untel ».",
    input_schema: obj({
      termes: { type: 'string', description: 'Mots à chercher, par exemple un nom de client.' },
    }, ['termes']),
  },
];

/* ------------------------------------------------------------ mémoire
   Recherche à plat dans le journal, l'agenda et les deals. Sans index ni
   dépendance : les volumes en jeu se comptent en centaines de lignes. */
const aplati = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
function chercherMemoire(termes) {
  const mots = aplati(termes).split(/\s+/).filter((m) => m.length > 1);
  if (!mots.length) return { total: 0, texte: '' };
  const colle = (txt) => { const t = aplati(txt); return mots.every((m) => t.includes(m)); };

  const evts = agenda.list({ limit: 400 }).filter((e) => colle(`${e.title} ${e.location} ${e.notes}`));
  const dls = deals.list().filter((d) => colle(`${d.nom} ${d.client} ${d.notes} ${d.prochaine_action}`));
  const lignes = etat.state.log.filter((l) => colle(l.text));

  const bouts = [];
  if (dls.length) bouts.push(`Deals : ${dls.map(deals.formatDeal).join(' ; ')}`);
  if (evts.length) bouts.push(`Agenda : ${evts.slice(-8).map((e) => agenda.formatEvent(e)).join(' ; ')}`);
  if (lignes.length) bouts.push(`Journal : ${lignes.slice(-8).map((l) => `${l.at.slice(0, 10)} ${l.text}`).join(' ; ')}`);
  return { total: evts.length + dls.length + lignes.length, texte: bouts.join('. ') };
}

/* Exécute un outil et renvoie à la fois le texte pour Claude et l'action pour l'interface. */
function runTool(name, input) {
  try {
    if (name === 'ajouter_evenement') {
      const ev = agenda.create({ title: input.titre, start: input.debut, durationMinutes: input.duree_minutes || 60, location: input.lieu || '', notes: input.notes || '' });
      etat.addLog(null, `Agenda : ${agenda.formatEvent(ev)}`);
      return { text: `Inscrit : ${agenda.formatEvent(ev)}`, action: { type: 'agenda_ajout', event: ev } };
    }
    if (name === 'deplacer_evenement') {
      const found = agenda.find(input.recherche);
      if (!found) return { text: `Aucun événement ne correspond à « ${input.recherche} ».`, action: null };
      const ev = agenda.update(found.id, { start: input.nouveau_debut });
      return { text: `Déplacé : ${agenda.formatEvent(ev)}`, action: { type: 'agenda_maj', event: ev } };
    }
    if (name === 'supprimer_evenement') {
      const found = agenda.find(input.recherche);
      if (!found) return { text: `Aucun événement ne correspond à « ${input.recherche} ».`, action: null };
      agenda.remove(found.id);
      return { text: `Supprimé : ${found.title}`, action: { type: 'agenda_suppression', id: found.id } };
    }
    if (name === 'lister_agenda') {
      const list = agenda.upcoming(Math.min(30, Math.max(1, input.nombre || 10)));
      if (!list.length) return { text: "L'agenda est vide.", action: null };
      return { text: list.map((e) => agenda.formatEvent(e)).join(' ; '), action: { type: 'agenda_liste', events: list } };
    }
    if (name === 'envoyer_mail') {
      if (!mailConfigured()) return { text: "L'envoi de courriel n'est pas configuré sur le serveur.", action: null };
      const to = input.destinataire || process.env.MAIL_DEFAULT_TO || '';
      if (!to) return { text: 'Aucune adresse de destinataire.', action: null };
      return sendMail({ to, subject: input.sujet, text: input.corps })
        .then(() => { etat.addLog(null, `Courriel envoyé à ${to} : ${input.sujet}`); return { text: `Courriel envoyé à ${to}.`, action: { type: 'mail_envoye', to, subject: input.sujet } }; })
        .catch((e) => ({ text: `L'envoi a échoué : ${e.message}`, action: null }));
    }
    if (name === 'creer_deal') {
      const d = deals.create({ nom: input.nom, client: input.client, montant: input.montant, etape: input.etape, prochaine_action: input.prochaine_action, notes: input.notes });
      etat.addLog(null, `Deal ouvert : ${deals.formatDeal(d)}`);
      return { text: `Deal ouvert : ${deals.formatDeal(d)}`, action: { type: 'deal_ajout', deal: d } };
    }
    if (name === 'maj_deal') {
      const found = deals.find(input.recherche);
      if (!found) return { text: `Aucun deal ne correspond à « ${input.recherche} ».`, action: null };
      /* Les champs vides veulent dire « ne change pas » : le modèle doit toujours
         remplir le schéma strict, on ne peut donc pas distinguer autrement. */
      const patch = {};
      if (input.etape) patch.etape = input.etape;
      if (input.montant) patch.montant = input.montant;
      if (input.prochaine_action) patch.prochaine_action = input.prochaine_action;
      if (input.journal) patch.journal = input.journal;
      const d = deals.update(found.id, patch);
      etat.addLog(null, `Deal mis à jour : ${deals.formatDeal(d)}`);
      return { text: `Mis à jour : ${deals.formatDeal(d)}`, action: { type: 'deal_maj', deal: d } };
    }
    if (name === 'lister_deals') {
      const l = deals.list({ ouverts: !!input.ouverts_seulement });
      if (!l.length) return { text: 'Aucun deal suivi.', action: null };
      const t = deals.totaux();
      const dorm = deals.dormants();
      const relances = dorm.length ? ` À relancer : ${dorm.map((x) => `${x.deal.nom} (${x.depuis} j)`).join(', ')}.` : '';
      return { text: `${l.map(deals.formatDeal).join(' ; ')}. Total en jeu : ${deals.euros(t.ouvert)}, signé : ${deals.euros(t.gagne)}.${relances}`, action: { type: 'deal_liste', deals: l, totaux: t } };
    }
    if (name === 'chercher_historique') {
      const r = chercherMemoire(input.termes);
      if (!r.total) return { text: `Rien trouvé sur « ${input.termes} ».`, action: null };
      return { text: r.texte, action: { type: 'recherche', termes: input.termes, resultats: r.total } };
    }
    if (name === 'deleguer_tache') {
      const a = byId(input.agent);
      if (!a) return { text: `Agent inconnu : ${input.agent}.`, action: null };
      const eco = ECOSYSTEMS[a.eco];
      const leader = a.leader ? null : byId(eco.leader);
      /* L'état part dans la mémoire commune : la console 3D verra l'agent se mettre au travail. */
      etat.setAgent(a.id, { state: 'working', task: input.tache });
      if (leader) { etat.setAgent(leader.id, { state: 'working' }); etat.addLog(leader.id, `Reçoit de Jarvis : ${input.tache}`); }
      etat.addLog(a.id, `Tâche confiée : ${input.tache}`);
      /* L'agent travaille pour de vrai, en arrière-plan : on ne fait pas attendre
         l'utilisateur, et le rendu rejoindra le journal quand il sera prêt. */
      const lance = travail.lancer(a.id, input.tache);
      const suite = lance.ok ? ' Il s’y met, son rendu arrivera dans le journal.' : ` ${lance.raison}.`;
      return {
        text: (leader ? `${leader.name} délègue à ${a.name} : ${input.tache}` : `${a.name} prend en charge : ${input.tache}`) + suite,
        action: { type: 'delegation', agent: a.id, leader: leader ? leader.id : null, task: input.tache, travail: lance.ok ? lance.travail.id : null },
      };
    }
  } catch (e) {
    return { text: `L'outil ${name} a échoué : ${e.message}`, action: null };
  }
  return { text: `Outil inconnu : ${name}`, action: null };
}

/* ---------------------------------------------------------------- contexte */
function nowLine() {
  const now = new Date();
  const human = new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(now);
  const off = -new Date().getTimezoneOffset();
  void off;
  return `Nous sommes ${human} (fuseau ${TZ}). Date ISO de référence : ${now.toISOString()}.`;
}
/* Les deals ouverts et les relances en attente sont donnés d'emblée : Jarvis
   répond ainsi sans dépenser un aller-retour d'outil pour les cas courants. */
function ligneDeals() {
  const ouverts = deals.list({ ouverts: true });
  if (!ouverts.length) return 'Aucun deal suivi pour le moment.';
  const t = deals.totaux();
  const dorm = deals.dormants();
  const relance = dorm.length ? ` À relancer : ${dorm.map((x) => `${x.deal.nom} (${x.depuis} jours sans nouvelles)`).join(', ')}.` : '';
  return `Deals en cours (${ouverts.length}, ${deals.euros(t.ouvert)} en jeu) : ${ouverts.slice(0, 10).map(deals.formatDeal).join(' ; ')}.${relance}`;
}

function systemFor(agentId) {
  const next = agenda.upcoming(6);
  const lines = [
    agentId && agentId !== 'jarvis' ? `${agentPrompt(agentId)}\n\nTu réponds directement à ton interlocuteur, en une ou deux phrases courtes, lues à voix haute sur un téléphone. Tu disposes des mêmes outils que Jarvis pour l'agenda et le courriel.` : JARVIS_PROMPT,
    '',
    nowLine(),
    next.length ? `Prochains rendez-vous : ${next.map((e) => agenda.formatEvent(e)).join(' ; ')}.` : "L'agenda ne contient aucun rendez-vous à venir.",
    mailConfigured() ? "L'envoi de courriel est disponible." : "L'envoi de courriel n'est pas configuré : ne propose pas d'envoyer de message.",
    ligneDeals(),
    '',
    "Quand tu inscris un événement, calcule toi-même la date ISO complète à partir de la date de référence ci-dessus, avec le bon décalage horaire. N'invente jamais un rendez-vous qui ne t'a pas été donné.",
    "Agis sans rien demander : durée soixante minutes par défaut, neuf heures du matin si l'heure manque, lieu et notes vides si rien n'est précisé. Ta réponse est une phrase affirmative, et elle ne se termine jamais par une question.",
  ];
  return lines.join('\n');
}

/* ---------------------------------------------------------------- repli sans clé */
const strip = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const ALIASES = { ceo: ['ceo', 'patron'], design: ['design', 'graphiste'], constructeur: ['constructeur', 'dev', 'integration'], qa: ['qa', 'qualite', 'tests'], admin: ['admin', 'boutique'], veille: ['veille'], business: ['business', 'analyse'], publicite: ['publicite', 'pub', 'ads'], commandes: ['commandes', 'logistique'], 'ceo-kcl': ['ceo-kcl', 'ceo kcl'], 'veilleur-keats': ['veilleur', 'keats'], planning: ['planning', 'calendrier'], readings: ['readings', 'lectures'], 'controle-qualite': ['controle qualite', 'relecture'], 'essais-coach': ['essai', 'essais', 'dissertation'], revision: ['revision', 'fiches'], videos: ['videos', 'video'], 'exos-maths-stats': ['exos', 'exercices', 'maths', 'stats'], redacteur: ['redacteur', 'article'] };
function findAgentIn(text) {
  const t = ` ${strip(text)} `;
  let best = null, len = 0, trouve = '';
  AGENTS.forEach((a) => { [strip(a.name), ...(ALIASES[a.id] || [])].forEach((n) => { if (n && t.includes(` ${n} `) && n.length > len) { best = a; len = n.length; trouve = n; } }); });
  return best ? { agent: best, nom: trouve } : null;
}
/* Isole l'objectif : on retire le verbe, la préposition et le nom de l'agent.
   Les alternatives vont du plus long au plus court, sinon « au » se fait manger par « a ». */
function extraireTache(texte, nomAgent) {
  let s = String(texte || '').trim().replace(/’/g, "'");
  s = s.replace(/^\s*(?:est-ce que tu peux|peux-tu|tu peux|il faut que tu|j'aimerais que tu)\s+/i, '');
  s = s.replace(/^\s*(?:demander|demandes|demande|dire|dis|confier|confies|confie|déléguer|déléguer|délègue|deleguer|delegue|charger|charge|lancer|lance|faire|fais)\s*/i, '');
  s = s.replace(/^\s*(?:aux|au|à|a)\s+/i, '');
  s = s.replace(/^\s*(?:l'|les|le|la)\s*/i, '');
  if (nomAgent) {
    /* Le nom repéré est sans accents : on compare sur une copie normalisée de même longueur,
       puis on coupe l'original à la même position, pour ne pas rater « rédacteur ». */
    const plat = s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const i = plat.indexOf(nomAgent);
    if (i >= 0 && i <= 3) s = s.slice(i + nomAgent.length);
  }
  s = s.replace(/^\s*(?:de |d'|qu'il |qu'elle |pour )\s*/i, '');
  s = agenda.cleanTitle(s);
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function localAnswer(text) {
  const t = strip(text);
  const actions = [];

  // agenda : ajout
  if (/\b(ajoute|note|inscris|mets|rappelle|rendez-vous|rdv|reunion|appel|deal|signature|dejeuner|rencontre)\b/.test(t)) {
    const when = agenda.parseFrenchDate(text);
    if (when) {
      const ev = agenda.create({ title: agenda.cleanTitle(text.replace(/^\s*(ajoute|note|inscris|mets)\s+(moi\s+)?/i, '')), start: when });
      etat.addLog(null, `Agenda : ${agenda.formatEvent(ev)}`);
      actions.push({ type: 'agenda_ajout', event: ev });
      return { reply: `C'est noté : ${agenda.formatEvent(ev)}.`, actions };
    }
  }
  // agenda : consultation
  if (/\b(agenda|planning|programme|rendez-vous|rdv|semaine|journee|aujourd)\b/.test(t) && /\b(quoi|que|quel|qu'|montre|liste|donne|mon|ma|j'ai|c'est)\b/.test(t)) {
    const list = agenda.upcoming(8);
    actions.push({ type: 'agenda_liste', events: list });
    if (!list.length) return { reply: "Ton agenda est vide pour le moment.", actions };
    return { reply: `Tu as ${list.length} rendez-vous à venir. ${agenda.formatEvent(list[0])}.`, actions };
  }
  // délégation
  if (/\b(demande|demander|demandes|dis|dire|confie|confier|delegue|deleguer|charge|charger|lance|lancer|fais|faire)\b/.test(t)) {
    const found = findAgentIn(text);
    if (found) {
      const a = found.agent;
      const task = extraireTache(text, found.nom);
      etat.setAgent(a.id, { state: 'working', task });
      if (!a.leader) etat.setAgent(ECOSYSTEMS[a.eco].leader, { state: 'working' });
      etat.addLog(a.id, `Tâche confiée : ${task}`);
      actions.push({ type: 'delegation', agent: a.id, leader: a.leader ? null : ECOSYSTEMS[a.eco].leader, task });
      return { reply: `Entendu, ${a.name} s'en occupe.`, actions };
    }
  }
  const trouve = findAgentIn(text);
  if (trouve && /\b(qui|quoi|fait|role|statut)\b/.test(t)) return { reply: `${trouve.agent.name} : ${trouve.agent.role}.`, actions };
  if (/\b(bonjour|salut|hello|coucou)\b/.test(t)) {
    const next = agenda.upcoming(1);
    return { reply: next.length ? `Bonjour. Prochain rendez-vous : ${agenda.formatEvent(next[0])}.` : 'Bonjour. Aucun rendez-vous à venir.', actions };
  }
  return { reply: "Je fonctionne sans clé API : je sais tenir l'agenda et répartir les tâches. Ajoute une clé Anthropic au serveur pour une vraie conversation.", actions };
}

/* ---------------------------------------------------------------- conversation */
/* Une image envoyée depuis le téléphone : photo d'un contrat, d'une carte de
   visite, d'une affiche. Claude la lit, on n'en garde rien sur le serveur. */
const TYPES_IMAGE = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
function blocImage(image) {
  if (!image || !image.donnees) return null;
  const type = String(image.type || 'image/jpeg').toLowerCase();
  if (!TYPES_IMAGE.has(type)) return null;
  /* On accepte aussi bien « data:image/jpeg;base64,xxx » que le base64 nu. */
  const brut = String(image.donnees).replace(/^data:[^,]*,/, '');
  if (!brut || brut.length > 7 * 1024 * 1024) return null;
  return { type: 'image', source: { type: 'base64', media_type: type, data: brut } };
}

async function ask({ message, agent = 'jarvis', history = [], onStep = null, image = null }) {
  const step = (type, texte) => { if (onStep) { try { onStep({ type, texte }); } catch (_) {} } };
  const text = String(message || '').trim();
  const img = blocImage(image);
  if (!text && !img) return { reply: '', actions: [] };
  etat.addLog(agent === 'jarvis' ? null : agent, `Toi : ${text}${img ? ' (avec une image)' : ''}`);
  if (!hasKey()) { step('reflexion', 'Je regarde'); return localAnswer(text); }

  const anthropic = getClient();
  /* Avec une image, le contenu devient une liste de blocs : l'image d'abord,
     la consigne ensuite, car le modèle lit mieux dans cet ordre. */
  const dernier = img
    ? { role: 'user', content: [img, { type: 'text', text: text || "Lis cette image et fais ce qu'elle appelle : inscris le rendez-vous, ouvre le deal, ou résume." }] }
    : { role: 'user', content: text };
  const messages = [...history.slice(-10).map((h) => ({ role: h.role === 'assistant' ? 'assistant' : 'user', content: String(h.content || '') })), dernier];
  const actions = [];
  const base = {
    model: MODEL, max_tokens: 4000, system: systemFor(agent), tools: TOOLS,
    output_config: { effort: 'low' },
  };

  const LIBELLES = {
    ajouter_evenement: "J'inscris le rendez-vous",
    deplacer_evenement: 'Je déplace le rendez-vous',
    supprimer_evenement: "Je retire le rendez-vous",
    lister_agenda: 'Je consulte ton agenda',
    envoyer_mail: "J'envoie le courriel",
    creer_deal: "J'ouvre le suivi du deal",
    maj_deal: 'Je mets le deal à jour',
    lister_deals: 'Je regarde tes deals',
    chercher_historique: 'Je fouille la mémoire',
    deleguer_tache: 'Je confie la tâche',
  };
  for (let turn = 0; turn < 6; turn++) {
    step('reflexion', turn === 0 ? 'Je réfléchis' : 'Je continue');
    let res;
    try {
      res = await anthropic.messages.create({ ...base, messages });
    } catch (e) {
      if (e && e.status === 401) throw new Error('Clé API refusée');
      throw e;
    }
    if (res.stop_reason === 'refusal') return { reply: "Je ne peux pas donner suite à cette demande.", actions };
    messages.push({ role: 'assistant', content: res.content });

    const calls = res.content.filter((b) => b.type === 'tool_use');
    if (!calls.length) {
      const reply = res.content.filter((b) => b.type === 'text').map((b) => b.text).join(' ').trim();
      return { reply, actions };
    }
    const results = [];
    for (const call of calls) {
      step('outil', LIBELLES[call.name] || call.name);
      const out = await runTool(call.name, call.input || {});
      if (out.action) actions.push(out.action);
      if (out.action) step('fait', out.text);
      results.push({ type: 'tool_result', tool_use_id: call.id, content: out.text });
    }
    messages.push({ role: 'user', content: results });   // tous les résultats dans un seul message
  }
  return { reply: "Je n'ai pas réussi à terminer cette demande.", actions };
}

export { ask, localAnswer, TOOLS, runTool, systemFor, hasKey, MODEL, resetClient, verifierCle, chercherMemoire, blocImage };
