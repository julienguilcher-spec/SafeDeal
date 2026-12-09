// Cerveau : outils que Claude peut déclencher, et repli par règles quand aucune clé n'est fournie.
import Anthropic from '@anthropic-ai/sdk';
import * as agenda from './agenda.js';
import { sendMail, mailConfigured } from './mail.js';
import { AGENTS, JARVIS_PROMPT, byId, agentPrompt, ECOSYSTEMS } from './agents.js';

const MODEL = process.env.JARVIS_MODEL || 'claude-opus-5-5';
const TZ = process.env.JARVIS_TIMEZONE || 'Europe/Paris';
let client = null;
function getClient() {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  if (!client) client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 2, timeout: 60000, ...(process.env.ANTHROPIC_BASE_URL ? { baseURL: process.env.ANTHROPIC_BASE_URL } : {}) });
  return client;
}
const hasKey = () => !!process.env.ANTHROPIC_API_KEY;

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
];

/* Exécute un outil et renvoie à la fois le texte pour Claude et l'action pour l'interface. */
function runTool(name, input) {
  try {
    if (name === 'ajouter_evenement') {
      const ev = agenda.create({ title: input.titre, start: input.debut, durationMinutes: input.duree_minutes || 60, location: input.lieu || '', notes: input.notes || '' });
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
        .then(() => ({ text: `Courriel envoyé à ${to}.`, action: { type: 'mail_envoye', to, subject: input.sujet } }))
        .catch((e) => ({ text: `L'envoi a échoué : ${e.message}`, action: null }));
    }
    if (name === 'deleguer_tache') {
      const a = byId(input.agent);
      if (!a) return { text: `Agent inconnu : ${input.agent}.`, action: null };
      const eco = ECOSYSTEMS[a.eco];
      const leader = a.leader ? null : byId(eco.leader);
      return { text: leader ? `${leader.name} délègue à ${a.name} : ${input.tache}` : `${a.name} prend en charge : ${input.tache}`, action: { type: 'delegation', agent: a.id, leader: leader ? leader.id : null, task: input.tache } };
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
function systemFor(agentId) {
  const next = agenda.upcoming(6);
  const lines = [
    agentId && agentId !== 'jarvis' ? `${agentPrompt(agentId)}\n\nTu réponds directement à ton interlocuteur, en une ou deux phrases courtes, lues à voix haute sur un téléphone. Tu disposes des mêmes outils que Jarvis pour l'agenda et le courriel.` : JARVIS_PROMPT,
    '',
    nowLine(),
    next.length ? `Prochains rendez-vous : ${next.map((e) => agenda.formatEvent(e)).join(' ; ')}.` : "L'agenda ne contient aucun rendez-vous à venir.",
    mailConfigured() ? "L'envoi de courriel est disponible." : "L'envoi de courriel n'est pas configuré : ne propose pas d'envoyer de message.",
    '',
    "Quand tu inscris un événement, calcule toi-même la date ISO complète à partir de la date de référence ci-dessus, avec le bon décalage horaire. N'invente jamais un rendez-vous qui ne t'a pas été donné.",
  ];
  return lines.join('\n');
}

/* ---------------------------------------------------------------- repli sans clé */
const strip = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const ALIASES = { ceo: ['ceo', 'patron'], design: ['design', 'graphiste'], constructeur: ['constructeur', 'dev', 'integration'], qa: ['qa', 'qualite', 'tests'], admin: ['admin', 'boutique'], veille: ['veille'], business: ['business', 'analyse'], publicite: ['publicite', 'pub', 'ads'], commandes: ['commandes', 'logistique'], 'ceo-kcl': ['ceo-kcl', 'ceo kcl'], 'veilleur-keats': ['veilleur', 'keats'], planning: ['planning', 'calendrier'], readings: ['readings', 'lectures'], 'controle-qualite': ['controle qualite', 'relecture'], 'essais-coach': ['essai', 'essais', 'dissertation'], revision: ['revision', 'fiches'], videos: ['videos', 'video'], 'exos-maths-stats': ['exos', 'exercices', 'maths', 'stats'], redacteur: ['redacteur', 'article'] };
function findAgentIn(text) {
  const t = ` ${strip(text)} `;
  let best = null, len = 0;
  AGENTS.forEach((a) => { [strip(a.name), ...(ALIASES[a.id] || [])].forEach((n) => { if (n && t.includes(` ${n} `) && n.length > len) { best = a; len = n.length; } }); });
  return best;
}
function localAnswer(text) {
  const t = strip(text);
  const actions = [];

  // agenda : ajout
  if (/\b(ajoute|note|inscris|mets|rappelle|rendez-vous|rdv|reunion|appel|deal|signature|dejeuner|rencontre)\b/.test(t)) {
    const when = agenda.parseFrenchDate(text);
    if (when) {
      const ev = agenda.create({ title: agenda.cleanTitle(text.replace(/^\s*(ajoute|note|inscris|mets)\s+(moi\s+)?/i, '')), start: when });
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
  const mDel = t.match(/(?:demande|dis|confie|delegue|charge|lance)\s+(?:a|au|aux)?\s*(.*)/);
  if (mDel) {
    const a = findAgentIn(mDel[1] || text);
    if (a) {
      const task = agenda.cleanTitle(text).replace(/^(demande|dis|confie|delegue|charge|lance)\s+(a|au|aux)?\s*/i, '');
      actions.push({ type: 'delegation', agent: a.id, leader: a.leader ? null : ECOSYSTEMS[a.eco].leader, task });
      return { reply: `Entendu, ${a.name} s'en occupe.`, actions };
    }
  }
  const agent = findAgentIn(text);
  if (agent && /\b(qui|quoi|fait|role|statut)\b/.test(t)) return { reply: `${agent.name} : ${agent.role}.`, actions };
  if (/\b(bonjour|salut|hello|coucou)\b/.test(t)) {
    const next = agenda.upcoming(1);
    return { reply: next.length ? `Bonjour. Prochain rendez-vous : ${agenda.formatEvent(next[0])}.` : 'Bonjour. Aucun rendez-vous à venir.', actions };
  }
  return { reply: "Je fonctionne sans clé API : je sais tenir l'agenda et répartir les tâches. Ajoute une clé Anthropic au serveur pour une vraie conversation.", actions };
}

/* ---------------------------------------------------------------- conversation */
async function ask({ message, agent = 'jarvis', history = [] }) {
  const text = String(message || '').trim();
  if (!text) return { reply: '', actions: [] };
  if (!hasKey()) return localAnswer(text);

  const anthropic = getClient();
  const messages = [...history.slice(-10).map((h) => ({ role: h.role === 'assistant' ? 'assistant' : 'user', content: String(h.content || '') })), { role: 'user', content: text }];
  const actions = [];
  const base = {
    model: MODEL, max_tokens: 4000, system: systemFor(agent), tools: TOOLS,
    output_config: { effort: 'low' },
  };

  for (let turn = 0; turn < 6; turn++) {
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
      const out = await runTool(call.name, call.input || {});
      if (out.action) actions.push(out.action);
      results.push({ type: 'tool_result', tool_use_id: call.id, content: out.text });
    }
    messages.push({ role: 'user', content: results });   // tous les résultats dans un seul message
  }
  return { reply: "Je n'ai pas réussi à terminer cette demande.", actions };
}

export { ask, localAnswer, TOOLS, runTool, systemFor, hasKey, MODEL };
