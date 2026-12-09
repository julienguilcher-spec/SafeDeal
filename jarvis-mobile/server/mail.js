// Envoi de courriel par SMTP. Inactif tant que les variables ne sont pas renseignées.
import nodemailer from 'nodemailer';

let transport = null;
function mailConfigured() { return !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS); }
function getTransport() {
  if (!mailConfigured()) return null;
  if (!transport) {
    const port = Number(process.env.SMTP_PORT || 465);
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });
  }
  return transport;
}
async function sendMail({ to, subject, text, html }) {
  const t = getTransport();
  if (!t) throw new Error("L'envoi de courriel n'est pas configuré");
  const from = process.env.MAIL_FROM || process.env.SMTP_USER;
  const info = await t.sendMail({ from, to, subject: subject || '(sans objet)', text: text || '', ...(html ? { html } : {}) });
  return { id: info.messageId, accepted: info.accepted };
}
export { sendMail, mailConfigured };
