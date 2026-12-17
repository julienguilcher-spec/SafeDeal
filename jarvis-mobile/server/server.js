// Serveur Jarvis : page mobile, conversation, agenda et flux calendrier.
import './env.js';          // doit rester en premier : les autres modules lisent process.env au chargement
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as agenda from './agenda.js';
import * as deals from './deals.js';
import * as planificateur from './planificateur.js';
import * as travail from './travail.js';
import * as notifications from './notifications.js';
import * as courrier from './courrier.js';
import { ask, hasKey, MODEL, resetClient, verifierCle } from './brain.js';
import { enregistrer } from './secrets.js';
import { sendMail, mailConfigured, resetTransport, verifierSmtp, hoteParDefaut } from './mail.js';
import { AGENTS, ECOSYSTEMS } from './agents.js';
import * as etat from './etat.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(HERE, '..', 'public');
const PORT = Number(process.env.PORT || 8787);
const ACCESS_CODE = process.env.JARVIS_ACCESS_CODE || '';
const CAL_KEY = process.env.JARVIS_CALENDAR_KEY || '';
const TZ = process.env.JARVIS_TIMEZONE || 'Europe/Paris';

/* Comparaison à durée constante : un code d'accès ne se devine pas à la vitesse de réponse. */
function sameSecret(a, b) {
  const x = Buffer.from(String(a || ''), 'utf8'); const y = Buffer.from(String(b || ''), 'utf8');
  if (x.length !== y.length) { crypto.timingSafeEqual(x, x); return false; }
  return crypto.timingSafeEqual(x, y);
}
function authorized(req) {
  if (!ACCESS_CODE) return true;                    // pas de code configuré : accès libre
  const header = req.headers['x-jarvis-code'];
  if (header && sameSecret(header, ACCESS_CODE)) return true;
  const cookie = String(req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith('jarvis_code='));
  return !!cookie && sameSecret(decodeURIComponent(cookie.slice('jarvis_code='.length)), ACCESS_CODE);
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
/* La console 3D vit sur une autre page que le serveur : sans ces en-têtes, le navigateur
   bloque ses requêtes. L'accès reste protégé par le code, qui voyage dans un en-tête et
   jamais dans un cookie partagé entre sites. */
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Jarvis-Code',
  'Access-Control-Max-Age': '86400',
};
function send(res, code, body, headers = {}) {
  const payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS, ...headers });
  res.end(payload);
}
function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('Requête trop longue')); req.destroy(); return; } chunks.push(c); });
    req.on('end', () => { const raw = Buffer.concat(chunks).toString('utf8'); if (!raw) return resolve({}); try { resolve(JSON.parse(raw)); } catch (_) { reject(new Error('JSON invalide')); } });
    req.on('error', reject);
  });
}

/* Une promesse rejetée hors requête ne doit pas emporter le serveur : sur un
   appareil qui tourne seul, mieux vaut la consigner et continuer de répondre. */
process.on('unhandledRejection', (e) => { console.error('Promesse rejetée sans gestionnaire :', e && e.message ? e.message : e); });

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;
  // Requête préliminaire envoyée par le navigateur avant un appel depuis une autre page.
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return; }
  try {
    /* ---- flux calendrier : protégé par sa propre clé, pas par le code d'accès,
       car l'application Calendrier ne sait pas envoyer d'en-tête. */
    if (p === '/calendar.ics') {
      if (CAL_KEY && url.searchParams.get('key') !== CAL_KEY) return send(res, 403, 'Clé de calendrier invalide', { 'Content-Type': 'text/plain; charset=utf-8' });
      return send(res, 200, agenda.toICS({ name: 'Jarvis', timeZone: TZ }), { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'inline; filename="jarvis.ics"' });
    }
    if (p === '/api/sante') return send(res, 200, { ok: true, claude: hasKey(), modele: hasKey() ? MODEL : 'local', mail: mailConfigured(), notifications: notifications.nombre(), fuseau: TZ, evenements: agenda.state.events.length, actifs: etat.workingCount(), revision: etat.snapshot(0).revision });

    /* ---- ouverture de session */
    if (p === '/api/session' && req.method === 'POST') {
      const body = await readBody(req);
      if (ACCESS_CODE && !sameSecret(body.code, ACCESS_CODE)) { await new Promise((r) => setTimeout(r, 400)); return send(res, 401, { erreur: 'Code incorrect' }); }
      const cookie = `jarvis_code=${encodeURIComponent(ACCESS_CODE)}; Path=/; Max-Age=${60 * 60 * 24 * 365}; SameSite=Lax; HttpOnly${url.protocol === 'https:' || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`;
      return send(res, 200, { ok: true }, { 'Set-Cookie': cookie });
    }

    /* ---- la console 3D, servie à la même adresse : un seul hébergement pour les deux,
       et elle se relie toute seule puisqu'elle parle au serveur qui l'a servie. */
    if (p === '/console' || p === '/console/') {
      const fichier = path.join(HERE, '..', '..', 'jarvis-console', 'standalone', 'index.html');
      try { return send(res, 200, fs.readFileSync(fichier), { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }); }
      catch (_) { return send(res, 404, "La console 3D n'est pas déployée avec ce serveur.", { 'Content-Type': 'text/plain; charset=utf-8' }); }
    }

    /* ---- fichiers de l'application */
    if (!p.startsWith('/api/')) {
      const rel = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
      const file = path.join(PUBLIC, rel);
      if (!file.startsWith(PUBLIC)) return send(res, 403, 'Interdit', { 'Content-Type': 'text/plain' });
      try {
        const data = fs.readFileSync(file);
        return send(res, 200, data, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': /\.(png|svg|ico)$/.test(rel) ? 'public, max-age=86400' : 'no-cache' });
      } catch (_) { return send(res, 404, 'Introuvable', { 'Content-Type': 'text/plain; charset=utf-8' }); }
    }

    /* ---- à partir d'ici, tout exige le code */
    if (!authorized(req)) return send(res, 401, { erreur: 'Code requis' });

    /* La clé arrive depuis les réglages de l'application : on la vérifie, puis on la garde
       sur le serveur. Elle n'est jamais renvoyée. */
    if (p === '/api/cle' && req.method === 'POST') {
      const body = await readBody(req);
      const cle = String(body.cle || '').trim();
      if (!cle) { enregistrer('ANTHROPIC_API_KEY', ''); resetClient(); return send(res, 200, { claude: false }); }
      try { await verifierCle(cle); } catch (e) {
        const statut = e && e.status;
        return send(res, 400, { erreur: statut === 401 ? 'Clé refusée par Anthropic' : `Vérification impossible : ${e.message || statut}` });
      }
      enregistrer('ANTHROPIC_API_KEY', cle); resetClient();
      return send(res, 200, { claude: true, modele: MODEL });
    }

    /* ---- réglages d'envoi de courriel : vérifiés avant d'être enregistrés ----
       Ces routes sont après le contrôle du code : l'adresse de l'utilisateur
       n'apparaît nulle part dans une réponse publique, /api/sante compris. */
    if (p === '/api/mail/config' && req.method === 'GET') {
      return send(res, 200, {
        mail: mailConfigured(),
        adresse: process.env.SMTP_USER || '',
        serveur: process.env.SMTP_HOST || '',
        port: Number(process.env.SMTP_PORT || 0) || null,
      });
    }

    if (p === '/api/mail/config' && req.method === 'POST') {
      const body = await readBody(req);
      const adresse = String(body.adresse || '').trim();
      const motdepasse = String(body.motdepasse || '');
      if (!adresse) {
        for (const k of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM', 'MAIL_DEFAULT_TO']) enregistrer(k, '');
        resetTransport();
        return send(res, 200, { mail: false });
      }
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(adresse)) return send(res, 400, { erreur: 'Adresse invalide' });
      if (!motdepasse) return send(res, 400, { erreur: 'Mot de passe manquant' });
      const defaut = hoteParDefaut(adresse);
      const host = String(body.serveur || '').trim() || defaut.host;
      const port = Number(body.port) || defaut.port;
      if (!host) return send(res, 400, { erreur: "Serveur d'envoi introuvable pour cette adresse" });
      try {
        await verifierSmtp({ host, port, user: adresse, pass: motdepasse });
      } catch (e) {
        /* Gmail et consorts renvoient un message technique : on garde l'essentiel. */
        const msg = String((e && e.message) || e).split('\n')[0].slice(0, 160);
        return send(res, 400, { erreur: `Connexion refusée par ${host} : ${msg}` });
      }
      enregistrer('SMTP_HOST', host);
      enregistrer('SMTP_PORT', String(port));
      enregistrer('SMTP_USER', adresse);
      enregistrer('SMTP_PASS', motdepasse);
      enregistrer('MAIL_FROM', adresse);
      /* « Envoie-moi l'agenda » : sans destinataire, Jarvis écrit à cette adresse. */
      enregistrer('MAIL_DEFAULT_TO', adresse);
      resetTransport();
      return send(res, 200, { mail: true, adresse, serveur: host, port });
    }

    if (p === '/api/agents') return send(res, 200, { agents: AGENTS.map(({ id, name, role, eco, leader }) => ({ id, name, role, eco, leader: !!leader })), ecosystemes: ECOSYSTEMS });

    /* L'adresse du calendrier porte sa propre clé : elle n'est donnée qu'à un client déjà authentifié. */
    if (p === '/api/calendrier') {
      const proto = req.headers['x-forwarded-proto'] || 'http';
      const host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`;
      const href = `${proto}://${host}/calendar.ics${CAL_KEY ? `?key=${encodeURIComponent(CAL_KEY)}` : ''}`;
      return send(res, 200, { url: href, webcal: href.replace(/^https?:/, 'webcal:') });
    }

    /* Mémoire commune : la console 3D s'y accorde, et ce qui est dit au téléphone s'y retrouve. */
    if (p === '/api/etat') {
      if (req.method === 'GET') {
        const snap = etat.snapshot(Number(url.searchParams.get('journal') || 25));
        return send(res, 200, { ...snap, agenda: agenda.upcoming(12), fuseau: TZ });
      }
      if (req.method === 'POST') {
        const body = await readBody(req);
        if (body.agent) etat.setAgent(body.agent, { state: body.state, task: body.task });
        if (body.log) etat.addLog(body.agent || null, body.log, body.source || 'console');
        if (body.mission) etat.setMission(body.mission);
        return send(res, 200, etat.snapshot(5));
      }
    }

    if (p === '/api/chat' && req.method === 'POST') {
      /* Une photo prise au téléphone pèse plus que du texte : la limite monte
         pour cette route seulement. */
      const body = await readBody(req, 8 * 1024 * 1024);
      const commun = { message: body.message, agent: body.agent || 'jarvis', history: Array.isArray(body.history) ? body.history : [], image: body.image || null };

      /* En flux : l'interface montre ce que Jarvis est en train de faire, sans attendre la fin. */
      if (body.flux) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no', ...CORS });
        const envoyer = (o) => { try { res.write(`data: ${JSON.stringify(o)}\n\n`); } catch (_) {} };
        const battement = setInterval(() => { try { res.write(': .\n\n'); } catch (_) {} }, 15000);
        try {
          const out = await ask({ ...commun, onStep: (e) => envoyer({ etape: e }) });
          envoyer({ fin: { ...out, agenda: agenda.upcoming(10), etat: etat.snapshot(10) } });
        } catch (e) {
          envoyer({ erreur: e.message || 'Erreur' });
        } finally { clearInterval(battement); res.end(); }
        return;
      }

      const out = await ask(commun);
      return send(res, 200, { ...out, agenda: agenda.upcoming(10), etat: etat.snapshot(10) });
    }

    if (p === '/api/agenda') {
      if (req.method === 'GET') return send(res, 200, { events: url.searchParams.get('tous') ? agenda.list({ limit: 200 }) : agenda.upcoming(Number(url.searchParams.get('limite') || 30)) });
      if (req.method === 'POST') {
        const body = await readBody(req);
        let start = body.debut || body.start;
        if (!start && body.texte) { const d = agenda.parseFrenchDate(body.texte); if (d) start = d.toISOString(); }
        const title = body.titre || body.title || (body.texte ? agenda.cleanTitle(body.texte) : '');
        if (!start) return send(res, 400, { erreur: 'Date manquante ou illisible' });
        const ev = agenda.create({ title, start, durationMinutes: body.duree_minutes || 60, location: body.lieu || '', notes: body.notes || '', source: 'manuel' });
        return send(res, 200, { event: ev });
      }
    }
    const mId = p.match(/^\/api\/agenda\/([\w-]+)$/);
    if (mId) {
      if (req.method === 'PATCH') { const body = await readBody(req); const ev = agenda.update(mId[1], body); return ev ? send(res, 200, { event: ev }) : send(res, 404, { erreur: 'Événement introuvable' }); }
      if (req.method === 'DELETE') return agenda.remove(mId[1]) ? send(res, 200, { ok: true }) : send(res, 404, { erreur: 'Événement introuvable' });
    }

    /* ---- deals */
    if (p === '/api/deals') {
      if (req.method === 'GET') {
        return send(res, 200, {
          deals: deals.list({ ouverts: !!url.searchParams.get('ouverts') }),
          totaux: deals.totaux(),
          relances: deals.dormants().map((x) => ({ id: x.deal.id, nom: x.deal.nom, client: x.deal.client, depuis: x.depuis })),
          etapes: deals.ETAPE_LABEL,
        });
      }
      if (req.method === 'POST') {
        const body = await readBody(req);
        if (!String(body.nom || '').trim()) return send(res, 400, { erreur: 'Nom manquant' });
        const d = deals.create(body);
        etat.addLog(null, `Deal ouvert : ${deals.formatDeal(d)}`, 'manuel');
        return send(res, 200, { deal: d });
      }
    }
    const dId = p.match(/^\/api\/deals\/([\w-]+)$/);
    if (dId) {
      if (req.method === 'PATCH') { const body = await readBody(req); const d = deals.update(dId[1], body); return d ? send(res, 200, { deal: d }) : send(res, 404, { erreur: 'Deal introuvable' }); }
      if (req.method === 'DELETE') return deals.remove(dId[1]) ? send(res, 200, { ok: true }) : send(res, 404, { erreur: 'Deal introuvable' });
    }

    /* ---- courrier entrant : parler à Jarvis par mail */
    if (p === '/api/courrier' && req.method === 'GET') {
      return send(res, 200, { actif: courrier.actif(), hote: courrier.hoteImap(), mot: !!process.env.JARVIS_MAIL_MOT });
    }
    if (p === '/api/courrier' && req.method === 'POST') {
      const body = await readBody(req);
      const mot = String(body.mot || '').trim();
      if (!mot) { enregistrer('JARVIS_MAIL_MOT', ''); return send(res, 200, { actif: false, mot: false }); }
      /* Un mot trop court se devine : il est la seule vraie barrière, puisque
         l'expéditeur d'un courriel se falsifie. */
      if (mot.length < 6) return send(res, 400, { erreur: 'Choisis un mot d’au moins six caractères' });
      if (!mailConfigured()) return send(res, 400, { erreur: "Règle d'abord l'envoi de courriel" });
      enregistrer('JARVIS_MAIL_MOT', mot);
      return send(res, 200, { actif: courrier.actif(), hote: courrier.hoteImap(), mot: true });
    }

    /* ---- notifications sur le téléphone */
    if (p === '/api/push/cle' && req.method === 'GET') return send(res, 200, { cle: notifications.clePublique(), abonnes: notifications.nombre() });
    if (p === '/api/push/abonner' && req.method === 'POST') {
      const body = await readBody(req);
      const r = notifications.abonner(body.abonnement || body);
      return r.ok ? send(res, 200, { ok: true, deja: r.deja, abonnes: notifications.nombre() }) : send(res, 400, { erreur: r.raison });
    }
    if (p === '/api/push/desabonner' && req.method === 'POST') {
      const body = await readBody(req);
      return send(res, 200, { retires: notifications.desabonner(body.endpoint || ''), abonnes: notifications.nombre() });
    }
    if (p === '/api/push/essai' && req.method === 'POST') {
      const r = await notifications.envoyer({ titre: 'Jarvis', corps: 'Les notifications fonctionnent.', tag: 'essai' });
      return send(res, 200, r);
    }

    /* ---- rendus des agents */
    if (p === '/api/travaux' && req.method === 'GET') {
      return send(res, 200, {
        travaux: travail.liste({ agent: url.searchParams.get('agent') || '', limite: Number(url.searchParams.get('limite') || 20) }),
        en_cours: travail.enCours().length,
      });
    }
    const tId = p.match(/^\/api\/travaux\/([\w-]+)$/);
    if (tId && req.method === 'GET') {
      const t = travail.parId(tId[1]);
      return t ? send(res, 200, { travail: t }) : send(res, 404, { erreur: 'Rendu introuvable' });
    }

    /* ---- brief : lecture sans envoi, ou envoi immédiat */
    if (p === '/api/brief') {
      if (req.method === 'GET') return send(res, 200, { texte: planificateur.texteBrief(), heure: planificateur.HEURE_BRIEF });
      if (req.method === 'POST') {
        if (!mailConfigured()) return send(res, 400, { erreur: "L'envoi de courriel n'est pas configuré" });
        const r = await planificateur.envoyerBrief();
        return send(res, 200, r);
      }
    }

    if (p === '/api/mail' && req.method === 'POST') {
      const body = await readBody(req);
      if (!mailConfigured()) return send(res, 400, { erreur: "L'envoi de courriel n'est pas configuré" });
      const to = body.destinataire || process.env.MAIL_DEFAULT_TO;
      if (!to) return send(res, 400, { erreur: 'Destinataire manquant' });
      await sendMail({ to, subject: body.sujet, text: body.corps });
      return send(res, 200, { ok: true, destinataire: to });
    }

    return send(res, 404, { erreur: 'Route inconnue' });
  } catch (e) {
    console.error('erreur', p, e.message);
    return send(res, 500, { erreur: e.message || 'Erreur interne' });
  }
});

if (process.argv[1] && process.argv[1].endsWith('server.js')) {
  server.listen(PORT, () => {
    console.log(`Jarvis écoute sur http://localhost:${PORT}`);
    console.log(`  Claude : ${hasKey() ? MODEL : 'non configuré (mode local)'}`);
    console.log(`  Courriel : ${mailConfigured() ? 'configuré' : 'non configuré'}`);
    console.log(`  Calendrier : /calendar.ics${CAL_KEY ? '?key=' + CAL_KEY : ''}`);
    console.log(`  Brief : ${planificateur.HEURE_BRIEF} h, sauvegarde : ${planificateur.HEURE_SAUVEGARDE} h`);
    if (!ACCESS_CODE) console.log('  Attention : aucun code d\'accès, le serveur est ouvert.');
  });
  planificateur.demarrer();
  const bye = () => { agenda.saveNow(); etat.saveNow(); deals.saveNow(); travail.saveNow(); process.exit(0); };
  process.on('SIGINT', bye); process.on('SIGTERM', bye);
}
export { server };
