// Parler à Jarvis par courriel. Désactivé tant qu'un mot de passage n'est pas
// défini : l'expéditeur d'un courriel se falsifie en trois lignes, il ne peut
// donc pas servir de preuve d'identité à lui seul.
import { ImapFlow } from 'imapflow';
import { sendMail, mailConfigured } from './mail.js';
import * as etat from './etat.js';

/* Le mot de passage doit figurer dans l'objet du message. C'est lui, et non
   l'expéditeur, qui autorise l'exécution. */
const MOT = () => String(process.env.JARVIS_MAIL_MOT || '').trim();
const actif = () => !!(MOT() && mailConfigured() && hoteImap());

function hoteImap() {
  if (process.env.IMAP_HOST) return process.env.IMAP_HOST;
  const h = String(process.env.SMTP_HOST || '');
  if (/gmail|googlemail/.test(h)) return 'imap.gmail.com';
  if (/outlook|hotmail|live/.test(h)) return 'outlook.office365.com';
  if (/yahoo/.test(h)) return 'imap.mail.yahoo.com';
  if (/me\.com|icloud/.test(h)) return 'imap.mail.me.com';
  return '';
}

const adresseAutorisee = () => String(process.env.MAIL_DEFAULT_TO || process.env.SMTP_USER || '').toLowerCase();

/* Extrait l'adresse nue de « Jean Dupont <jean@exemple.fr> ».
   Selon la source, l'en-tête arrive en texte, en objet, ou en tableau d'objets. */
function adresseDe(from) {
  if (!from) return '';
  const un = Array.isArray(from) ? from[0] : from;
  if (!un) return '';
  const brut = typeof un === 'string' ? un : (un.address || (un.value && un.value[0] && un.value[0].address) || '');
  const m = String(brut).match(/[^\s<>,;]+@[^\s<>,;]+/);
  return m ? m[0].toLowerCase() : '';
}

/* Ne garde que ce que l'utilisateur a écrit : on coupe à la première citation,
   sinon tout l'historique du fil repartirait vers le modèle. */
function corpsUtile(texte) {
  const lignes = String(texte || '').replace(/\r/g, '').split('\n');
  const garde = [];
  for (const l of lignes) {
    if (/^\s*>/.test(l)) break;
    if (/^\s*(Le .+ a écrit\s*:|On .+ wrote:|-{2,}\s*Message (transféré|d'origine)|_{5,})/i.test(l)) break;
    garde.push(l);
  }
  return garde.join('\n').trim().slice(0, 4000);
}

function sujetSansMot(sujet) {
  const mot = MOT();
  return String(sujet || '').replace(new RegExp(mot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig'), '').replace(/\s{2,}/g, ' ').trim();
}

/* Décide si un message mérite d'être exécuté, et pourquoi pas le cas échéant. */
function recevable(message) {
  const mot = MOT();
  if (!mot) return { ok: false, raison: 'aucun mot de passage configuré' };
  const sujet = String((message.envelope && message.envelope.subject) || '');
  if (!sujet.toLowerCase().includes(mot.toLowerCase())) return { ok: false, raison: 'objet sans mot de passage' };
  const exp = adresseDe(message.envelope && message.envelope.from);
  if (!exp || exp !== adresseAutorisee()) return { ok: false, raison: `expéditeur non autorisé (${exp || 'inconnu'})` };
  return { ok: true };
}

/* Un seul relevé à la fois : deux connexions IMAP simultanées sur la même boîte
   se marchent dessus et Gmail finit par refuser. */
let enCours = false;

async function relever({ ask, limite = 5 } = {}) {
  if (!actif() || enCours) return { lus: 0, traites: 0, ignores: 0 };
  enCours = true;
  const client = new ImapFlow({
    host: hoteImap(),
    port: Number(process.env.IMAP_PORT || 993),
    secure: true,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    logger: false,
  });
  let lus = 0, traites = 0, ignores = 0;
  try {
    await client.connect();
    const verrou = await client.getMailboxLock('INBOX');
    try {
      const ids = await client.search({ seen: false });
      for (const uid of (ids || []).slice(-limite)) {
        const msg = await client.fetchOne(String(uid), { envelope: true, source: true });
        if (!msg) continue;
        lus++;
        const verdict = recevable(msg);
        if (!verdict.ok) { ignores++; continue; }

        const source = msg.source ? msg.source.toString('utf8') : '';
        const sep = source.indexOf('\r\n\r\n');
        const corps = corpsUtile(sep > 0 ? source.slice(sep + 4) : '');
        const sujet = sujetSansMot(msg.envelope.subject);
        const demande = [sujet, corps].filter(Boolean).join('\n').trim();
        if (!demande) { ignores++; await client.messageFlagsAdd(String(uid), ['\\Seen']); continue; }

        etat.addLog(null, `Courriel reçu : ${demande.slice(0, 80)}`, 'courriel');
        const out = await ask({ message: demande, agent: 'jarvis' });
        await sendMail({
          to: adresseAutorisee(),
          subject: `Re: ${msg.envelope.subject || 'Jarvis'}`,
          text: `${out.reply || '(sans réponse)'}\n\nJarvis`,
        }).catch(() => {});
        await client.messageFlagsAdd(String(uid), ['\\Seen']);
        traites++;
      }
    } finally { verrou.release(); }
  } catch (e) {
    console.error('courriel entrant : échec', e.message);
  } finally {
    try { await client.logout(); } catch (_) {}
    enCours = false;
  }
  return { lus, traites, ignores };
}

export { relever, actif, recevable, corpsUtile, adresseDe, sujetSansMot, hoteImap };
