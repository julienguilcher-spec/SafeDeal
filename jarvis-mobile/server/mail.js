// Envoi de courriel par SMTP. Inactif tant que les variables ne sont pas renseignées.
import nodemailer from 'nodemailer';

let transport = null;
function mailConfigured() { return !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS); }

/* Le port 465 parle TLS dès la connexion ; 587 commence en clair puis passe en TLS. */
const secureFor = (port) => Number(port) === 465;

/* Serveur d'envoi déduit du domaine de l'adresse : l'utilisateur n'a pas à le connaître. */
function hoteParDefaut(adresse) {
  const d = String(adresse || '').split('@')[1] || '';
  if (/(^|\.)gmail\.com$|(^|\.)googlemail\.com$/i.test(d)) return { host: 'smtp.gmail.com', port: 465 };
  if (/(^|\.)(outlook|hotmail|live|msn)\.[a-z.]+$/i.test(d)) return { host: 'smtp-mail.outlook.com', port: 587 };
  if (/(^|\.)yahoo\.[a-z.]+$/i.test(d)) return { host: 'smtp.mail.yahoo.com', port: 465 };
  if (/(^|\.)(icloud|me)\.com$/i.test(d)) return { host: 'smtp.mail.me.com', port: 587 };
  if (/(^|\.)(orange|wanadoo)\.fr$/i.test(d)) return { host: 'smtp.orange.fr', port: 465 };
  if (/(^|\.)free\.fr$/i.test(d)) return { host: 'smtp.free.fr', port: 465 };
  if (/(^|\.)sfr\.fr$/i.test(d)) return { host: 'smtp.sfr.fr', port: 465 };
  if (d) return { host: `smtp.${d}`, port: 465 };
  return { host: '', port: 465 };
}

function getTransport() {
  if (!mailConfigured()) return null;
  if (!transport) {
    const port = Number(process.env.SMTP_PORT || 465);
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: secureFor(port),
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });
  }
  return transport;
}
/* Les réglages changent depuis l'application : le transport en cache doit être rebâti. */
function resetTransport() { transport = null; }

/* Vérifie la connexion et le mot de passe avant d'enregistrer quoi que ce soit.
   Tout est borné dans le temps : un serveur d'envoi injoignable doit rendre une
   erreur lisible, pas laisser la requête en suspens jusqu'à la coupure. */
async function verifierSmtp({ host, port, user, pass }) {
  const t = nodemailer.createTransport({
    host, port: Number(port), secure: secureFor(port), auth: { user, pass },
    connectionTimeout: 12000, greetingTimeout: 12000, socketTimeout: 12000,
  });
  /* Sans cet écouteur, une erreur de socket tardive ferait tomber le serveur. */
  t.on('error', () => {});
  const limite = new Promise((_, rejeter) => setTimeout(() => rejeter(new Error(`${host} ne répond pas`)), 20000).unref());
  try { await Promise.race([t.verify(), limite]); } finally { try { t.close(); } catch (_) {} }
}

async function sendMail({ to, subject, text, html, attachments }) {
  const t = getTransport();
  if (!t) throw new Error("L'envoi de courriel n'est pas configuré");
  const from = process.env.MAIL_FROM || process.env.SMTP_USER;
  const info = await t.sendMail({
    from, to, subject: subject || '(sans objet)', text: text || '',
    ...(html ? { html } : {}),
    ...(attachments && attachments.length ? { attachments } : {}),
  });
  return { id: info.messageId, accepted: info.accepted };
}
export { sendMail, mailConfigured, resetTransport, verifierSmtp, hoteParDefaut };
