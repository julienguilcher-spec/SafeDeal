// Notifications sur le téléphone, par Web Push. Fonctionne sur iPhone à partir
// d'iOS 16.4, et seulement si l'application a été ajoutée à l'écran d'accueil.
import fs from 'node:fs';
import path from 'node:path';
import webpush from 'web-push';
import { enregistrer } from './secrets.js';

const DATA_DIR = process.env.JARVIS_DATA_DIR || path.join(process.cwd(), 'data');
const FILE = path.join(DATA_DIR, 'abonnes.json');

let abonnes = [];
try { const p = JSON.parse(fs.readFileSync(FILE, 'utf8')); if (Array.isArray(p)) abonnes = p; } catch (_) {}
function sauver() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(FILE + '.tmp', JSON.stringify(abonnes, null, 1), { mode: 0o600 });
    fs.renameSync(FILE + '.tmp', FILE);
  } catch (e) { console.error('abonnés : écriture impossible', e.message); }
}

/* Les clés VAPID identifient le serveur auprès d'Apple et de Google. On les
   engendre une seule fois, puis on les garde avec les autres secrets : si elles
   changeaient, tous les abonnements déjà posés deviendraient muets. */
let pretes = false;
function preparer() {
  if (pretes) return true;
  if (!process.env.VAPID_PUBLIC || !process.env.VAPID_PRIVATE) {
    const k = webpush.generateVAPIDKeys();
    enregistrer('VAPID_PUBLIC', k.publicKey);
    enregistrer('VAPID_PRIVATE', k.privateKey);
  }
  const contact = process.env.MAIL_FROM || process.env.SMTP_USER;
  /* L'adresse de contact est exigée par la norme. Sans courriel configuré, une
     adresse neutre suffit : elle ne sert qu'en cas de litige avec le relais. */
  webpush.setVapidDetails(contact ? `mailto:${contact}` : 'https://jarvis.local', process.env.VAPID_PUBLIC, process.env.VAPID_PRIVATE);
  pretes = true;
  return true;
}

function clePublique() { preparer(); return process.env.VAPID_PUBLIC || ''; }
const actif = () => abonnes.length > 0;
const nombre = () => abonnes.length;

function abonner(sub) {
  if (!sub || !sub.endpoint) return { ok: false, raison: 'Abonnement incomplet' };
  if (abonnes.some((a) => a.endpoint === sub.endpoint)) return { ok: true, deja: true };
  abonnes.push(sub);
  sauver();
  return { ok: true, deja: false };
}
function desabonner(endpoint) {
  const avant = abonnes.length;
  abonnes = abonnes.filter((a) => a.endpoint !== endpoint);
  if (abonnes.length !== avant) sauver();
  return avant - abonnes.length;
}

/* Envoie à tous les appareils inscrits. Un appareil qui n'existe plus répond
   404 ou 410 : on le retire plutôt que de le réessayer indéfiniment. */
async function envoyer({ titre, corps, url = '/', tag = 'jarvis' }) {
  if (!abonnes.length) return { envoyes: 0, retires: 0 };
  preparer();
  const charge = JSON.stringify({ titre, corps, url, tag });
  let envoyes = 0; const morts = [];
  await Promise.all(abonnes.map(async (a) => {
    try { await webpush.sendNotification(a, charge); envoyes++; }
    catch (e) { if (e && (e.statusCode === 404 || e.statusCode === 410)) morts.push(a.endpoint); }
  }));
  for (const e of morts) desabonner(e);
  return { envoyes, retires: morts.length };
}

export { clePublique, abonner, desabonner, envoyer, actif, nombre, preparer };
