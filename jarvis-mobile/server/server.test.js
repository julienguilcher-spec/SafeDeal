import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';

const DATA = '/tmp/claude-0/s/787363605620/scratchpad/server-test';
fs.rmSync(DATA, { recursive: true, force: true });
process.env.JARVIS_DATA_DIR = DATA;
process.env.JARVIS_ACCESS_CODE = 'code-de-test';
process.env.JARVIS_CALENDAR_KEY = 'cle-cal';
process.env.JARVIS_TIMEZONE = 'Europe/Paris';
process.env.PORT = '0';

/* Faux service Anthropic : permet de vérifier la boucle d'outils sans dépenser de crédit. */
let fakeAnthropic, fakeURL, lastRequest = null, scenario = 'texte';
before(async () => {
  fakeAnthropic = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      lastRequest = JSON.parse(body || '{}');
      const hasToolResult = (lastRequest.messages || []).some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result'));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (scenario === 'outil' && !hasToolResult) {
        res.end(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'test', stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 },
          content: [{ type: 'tool_use', id: 'tu_1', name: 'ajouter_evenement', input: { titre: 'Signature Dupont', debut: '2026-12-11T14:00:00+01:00', duree_minutes: 30, lieu: '', notes: '' } }] }));
      } else if (scenario === 'refus') {
        res.end(JSON.stringify({ id: 'msg_r', type: 'message', role: 'assistant', model: 'test', stop_reason: 'refusal', usage: { input_tokens: 1, output_tokens: 1 }, content: [] }));
      } else {
        res.end(JSON.stringify({ id: 'msg_2', type: 'message', role: 'assistant', model: 'test', stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 },
          content: [{ type: 'text', text: hasToolResult ? "C'est inscrit vendredi à 14 h." : 'Bonjour, je t’écoute.' }] }));
      }
    });
  });
  await new Promise((r) => fakeAnthropic.listen(0, r));
  fakeURL = `http://127.0.0.1:${fakeAnthropic.address().port}`;
});
after(() => { fakeAnthropic.close(); });

const { server } = await import('./server.js');
let base;
before(async () => { await new Promise((r) => server.listen(0, r)); base = `http://127.0.0.1:${server.address().port}`; });
after(() => server.close());

const call = (route, opts = {}) => fetch(base + route, { ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) } });
const auth = (opts = {}) => ({ ...opts, headers: { ...(opts.headers || {}), 'X-Jarvis-Code': 'code-de-test' } });

test('la page mobile est servie', async () => {
  const res = await call('/');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Parle à Jarvis/);
  assert.match(res.headers.get('content-type'), /text\/html/);
});

test('les fichiers hors du dossier public sont refusés', async () => {
  const res = await call('/../server/server.js');
  assert.ok(res.status === 404 || res.status === 403, `statut ${res.status}`);
});

test('sans code, les routes privées répondent 401', async () => {
  assert.equal((await call('/api/agents')).status, 401);
  assert.equal((await call('/api/chat', { method: 'POST', body: '{"message":"test"}' })).status, 401);
});

test('un mauvais code est refusé, le bon ouvre la session', async () => {
  assert.equal((await call('/api/session', { method: 'POST', body: JSON.stringify({ code: 'faux' }) })).status, 401);
  const ok = await call('/api/session', { method: 'POST', body: JSON.stringify({ code: 'code-de-test' }) });
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('set-cookie') || '', /HttpOnly/);
});

test('la liste des agents contient les dix-neuf agents', async () => {
  const data = await (await call('/api/agents', auth())).json();
  assert.equal(data.agents.length, 19);
  assert.ok(data.agents.find((a) => a.id === 'ceo').leader);
  assert.equal(data.ecosystemes.studio.name, 'Studio Shopify');
});

test('sans clé API, Jarvis inscrit quand même un rendez-vous', async () => {
  delete process.env.ANTHROPIC_API_KEY;
  const out = await (await call('/api/chat', auth({ method: 'POST', body: JSON.stringify({ message: 'Note un déjeuner avec Dupont vendredi à 13h' }) }))).json();
  assert.match(out.reply, /noté/i);
  const ajout = out.actions.find((a) => a.type === 'agenda_ajout');
  assert.ok(ajout, 'une action d’ajout est renvoyée');
  assert.match(ajout.event.title, /Dupont/);
  assert.equal(new Date(ajout.event.start).getUTCHours(), 12);   // 13 h à Paris en décembre
});

test("l'agenda se lit et se complète par l'API", async () => {
  const before2 = (await (await call('/api/agenda', auth())).json()).events.length;
  const created = await (await call('/api/agenda', auth({ method: 'POST', body: JSON.stringify({ texte: 'Appel investisseur mardi à 9h' }) }))).json();
  assert.match(created.event.title, /Appel investisseur/);
  const after2 = (await (await call('/api/agenda', auth())).json()).events;
  assert.equal(after2.length, before2 + 1);
  assert.equal((await call(`/api/agenda/${created.event.id}`, auth({ method: 'DELETE' }))).status, 200);
  assert.equal((await call(`/api/agenda/${created.event.id}`, auth({ method: 'DELETE' }))).status, 404);
});

test('une date illisible est refusée proprement', async () => {
  const res = await call('/api/agenda', auth({ method: 'POST', body: JSON.stringify({ texte: 'quelque chose sans date' }) }));
  assert.equal(res.status, 400);
  assert.match((await res.json()).erreur, /Date/);
});

test('le flux calendrier exige sa clé et renvoie du iCalendar', async () => {
  assert.equal((await call('/calendar.ics')).status, 403);
  const res = await call('/calendar.ics?key=cle-cal');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/calendar/);
  const ics = await res.text();
  assert.match(ics, /BEGIN:VCALENDAR/);
  assert.match(ics, /SUMMARY:/);
  assert.match(ics, /X-WR-CALNAME:Jarvis/);
});

test('avec une clé, la boucle d’outils inscrit l’événement puis répond', async () => {
  process.env.ANTHROPIC_API_KEY = 'sk-ant-faux';
  process.env.ANTHROPIC_BASE_URL = fakeURL;
  scenario = 'outil';
  const out = await (await call('/api/chat', auth({ method: 'POST', body: JSON.stringify({ message: 'Je signe avec Dupont vendredi 14h' }) }))).json();
  assert.match(out.reply, /inscrit/i);
  const ajout = out.actions.find((a) => a.type === 'agenda_ajout');
  assert.ok(ajout, 'l’outil a bien été exécuté');
  assert.equal(ajout.event.title, 'Signature Dupont');
  // la requête envoyée à Claude doit être conforme
  assert.equal(lastRequest.model, 'claude-haiku-5-5');
  assert.ok(Array.isArray(lastRequest.tools) && lastRequest.tools.length >= 6);
  assert.ok(lastRequest.tools.every((t) => t.strict === true && t.input_schema.additionalProperties === false));
  assert.equal(lastRequest.output_config.effort, 'low');
  assert.equal(lastRequest.thinking, undefined, 'pas de paramètre thinking sur Haiku 5.5');
  assert.equal(lastRequest.tool_choice, undefined, 'pas de forçage d’outil');
  assert.match(lastRequest.system, /Nous sommes/);
});

test('un refus du modèle est transmis sans planter', async () => {
  scenario = 'refus';
  const out = await (await call('/api/chat', auth({ method: 'POST', body: JSON.stringify({ message: 'test' }) }))).json();
  assert.match(out.reply, /ne peux pas/i);
  scenario = 'texte';
});

test('l’état du serveur est lisible sans code', async () => {
  const s = await (await call('/api/sante')).json();
  assert.equal(s.ok, true);
  assert.equal(s.fuseau, 'Europe/Paris');
  assert.equal(typeof s.evenements, 'number');
});

test('une page tierce peut interroger le serveur (requêtes croisées)', async () => {
  const pre = await fetch(base + '/api/chat', { method: 'OPTIONS', headers: { Origin: 'https://console.exemple', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type, x-jarvis-code' } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), '*');
  assert.match(pre.headers.get('access-control-allow-headers') || '', /X-Jarvis-Code/i);
  const res = await call('/api/agenda', auth({ headers: { Origin: 'https://console.exemple' } }));
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.equal(res.status, 200);
});

test('sans le code, une page tierce reste refusée', async () => {
  const res = await call('/api/agenda', { headers: { Origin: 'https://ailleurs.exemple' } });
  assert.equal(res.status, 401);
});

test("l'état partagé suit les délégations et se relit", async () => {
  delete process.env.ANTHROPIC_API_KEY;
  await call('/api/chat', auth({ method: 'POST', body: JSON.stringify({ message: 'Demande au design de refaire la maquette mobile' }) }));
  const e = await (await call('/api/etat', auth())).json();
  assert.equal(e.agents.design.state, 'working');
  assert.match(e.agents.design.task, /maquette/i);
  assert.equal(e.agents.ceo.state, 'working', 'le CEO du studio est mobilisé');
  assert.ok(e.log.some((l) => /maquette/i.test(l.text)), 'le journal garde la trace');
  assert.ok(Array.isArray(e.agenda));
  assert.ok(e.revision > 0);
});

test("la console peut écrire dans l'état partagé", async () => {
  const before = (await (await call('/api/etat', auth())).json()).revision;
  await call('/api/etat', auth({ method: 'POST', body: JSON.stringify({ agent: 'qa', state: 'waiting', task: 'Attend la build', log: 'QA mis en attente' }) }));
  const e = await (await call('/api/etat', auth())).json();
  assert.equal(e.agents.qa.state, 'waiting');
  assert.ok(e.revision > before, 'la révision augmente');
});

test('le flux rend compte des étapes puis du résultat', async () => {
  delete process.env.ANTHROPIC_API_KEY;
  const res = await call('/api/chat', auth({ method: 'POST', body: JSON.stringify({ message: 'Note un café avec Leroy lundi à 10h', flux: true }) }));
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const texte = await res.text();
  const messages = texte.split('\n\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
  assert.ok(messages.some((m) => m.etape), 'au moins une étape');
  const fin = messages.find((m) => m.fin);
  assert.ok(fin, 'un message de fin');
  assert.match(fin.fin.reply, /noté/i);
  assert.ok(fin.fin.agenda.some((e) => /Leroy/.test(e.title)));
});

test('une clé invalide est refusée et rien n’est enregistré', async () => {
  delete process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:1';   // personne n'écoute
  const res = await call('/api/cle', auth({ method: 'POST', body: JSON.stringify({ cle: 'sk-ant-faux' }) }));
  assert.equal(res.status, 400);
  assert.equal((await (await call('/api/sante')).json()).claude, false);
  delete process.env.ANTHROPIC_BASE_URL;
});

/* ------------------------------------------------------------------ courriel
   Faux serveur SMTP : juste assez de dialogue pour que nodemailer authentifie.
   Le mot de passe « bon-mot-de-passe » passe, tout autre est refusé. */
function fauxSmtp() {
  const sessions = [];
  const srv = net.createServer((sock) => {
    let attendu = null;
    sock.write('220 faux.smtp ESMTP\r\n');
    sock.on('data', (buf) => {
      for (const ligne of buf.toString('utf8').split('\r\n').filter(Boolean)) {
        if (attendu === 'plain') {
          attendu = null;
          const [, user, pass] = Buffer.from(ligne, 'base64').toString('utf8').split('\0');
          sessions.push({ user, pass });
          sock.write(pass === 'bon-mot-de-passe' ? '235 ok\r\n' : '535 mot de passe refusé\r\n');
          continue;
        }
        if (/^EHLO|^HELO/i.test(ligne)) { sock.write('250-faux.smtp\r\n250 AUTH PLAIN LOGIN\r\n'); continue; }
        if (/^AUTH PLAIN$/i.test(ligne)) { attendu = 'plain'; sock.write('334 \r\n'); continue; }
        if (/^AUTH PLAIN /i.test(ligne)) {
          const [, user, pass] = Buffer.from(ligne.slice(11).trim(), 'base64').toString('utf8').split('\0');
          sessions.push({ user, pass });
          sock.write(pass === 'bon-mot-de-passe' ? '235 ok\r\n' : '535 mot de passe refusé\r\n');
          continue;
        }
        if (/^QUIT/i.test(ligne)) { sock.write('221 bye\r\n'); sock.end(); continue; }
        sock.write('250 ok\r\n');
      }
    });
    sock.on('error', () => {});
  });
  return { srv, sessions };
}

test("les réglages de courriel exigent le code d'accès", async () => {
  assert.equal((await call('/api/mail/config')).status, 401);
  assert.equal((await call('/api/mail/config', { method: 'POST', body: '{}' })).status, 401);
});

test("au départ, l'envoi de courriel n'est pas configuré", async () => {
  const out = await (await call('/api/mail/config', auth())).json();
  assert.equal(out.mail, false);
  assert.equal(out.adresse, '');
});

test('une adresse mal formée est refusée', async () => {
  const res = await call('/api/mail/config', auth({ method: 'POST', body: JSON.stringify({ adresse: 'pas-une-adresse', motdepasse: 'x' }) }));
  assert.equal(res.status, 400);
  assert.match((await res.json()).erreur, /invalide/i);
});

test('un mot de passe refusé par le serveur SMTP n’est pas enregistré', async () => {
  const { srv } = fauxSmtp();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const res = await call('/api/mail/config', auth({ method: 'POST', body: JSON.stringify({ adresse: 'moi@exemple.fr', motdepasse: 'mauvais', serveur: '127.0.0.1', port }) }));
  assert.equal(res.status, 400);
  assert.equal((await (await call('/api/mail/config', auth())).json()).mail, false, 'rien ne doit être enregistré');
  srv.close();
});

test('un mot de passe valide configure l’envoi, sans jamais être renvoyé', async () => {
  const { srv, sessions } = fauxSmtp();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const out = await (await call('/api/mail/config', auth({ method: 'POST', body: JSON.stringify({ adresse: 'moi@exemple.fr', motdepasse: 'bon-mot-de-passe', serveur: '127.0.0.1', port }) }))).json();
  assert.equal(out.mail, true);
  assert.equal(out.serveur, '127.0.0.1');
  assert.ok(sessions.some((s) => s.user === 'moi@exemple.fr'), 'le serveur SMTP a bien été contacté');

  const lu = await (await call('/api/mail/config', auth())).json();
  assert.equal(lu.mail, true);
  assert.equal(lu.adresse, 'moi@exemple.fr');
  assert.equal(JSON.stringify(lu).includes('bon-mot-de-passe'), false, 'le mot de passe ne sort jamais');

  assert.equal((await (await call('/api/sante')).json()).mail, true);
  /* /api/sante est public : l'adresse ne doit pas y figurer. */
  assert.equal((await (await call('/api/sante')).text()).includes('moi@exemple.fr'), false);

  /* Jarvis écrit à cette adresse quand on ne lui en donne aucune. */
  assert.equal(process.env.MAIL_DEFAULT_TO, 'moi@exemple.fr');
  srv.close();
});

test('on peut débrancher le courriel', async () => {
  const out = await (await call('/api/mail/config', auth({ method: 'POST', body: JSON.stringify({ adresse: '' }) }))).json();
  assert.equal(out.mail, false);
  assert.equal((await (await call('/api/sante')).json()).mail, false);
});

test("un serveur d'envoi injoignable rend une erreur, pas une coupure", async () => {
  /* Port fermé : la connexion est refusée tout de suite. Le serveur doit répondre
     proprement et continuer de servir les requêtes suivantes. */
  const mort = net.createServer();
  await new Promise((r) => mort.listen(0, '127.0.0.1', r));
  const port = mort.address().port;
  await new Promise((r) => mort.close(r));

  const res = await call('/api/mail/config', auth({ method: 'POST', body: JSON.stringify({ adresse: 'moi@exemple.fr', motdepasse: 'x', serveur: '127.0.0.1', port }) }));
  assert.equal(res.status, 400);
  assert.match((await res.json()).erreur, /Connexion refusée/);
  assert.equal((await (await call('/api/sante')).json()).ok, true, 'le serveur répond toujours');
});

/* Les essais précédents retirent la clé : on la remet pour ce qui suit. */
const avecCle = () => { process.env.ANTHROPIC_API_KEY = 'sk-ant-faux'; process.env.ANTHROPIC_BASE_URL = fakeURL; };

test("une image jointe part bien vers Claude, en bloc image avant le texte", async () => {
  avecCle();
  scenario = 'texte';
  /* Un GIF 1×1 valide, le plus petit contenu d'image possible. */
  const gif = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const out = await (await call('/api/chat', auth({ method: 'POST', body: JSON.stringify({ message: 'Que vois-tu ?', image: { type: 'image/gif', donnees: gif } }) }))).json();
  assert.ok(out.reply);
  const dernier = lastRequest.messages.at(-1);
  assert.ok(Array.isArray(dernier.content), 'le contenu devient une liste de blocs');
  assert.equal(dernier.content[0].type, 'image');
  assert.equal(dernier.content[0].source.media_type, 'image/gif');
  assert.equal(dernier.content[0].source.data, gif);
  assert.equal(dernier.content[1].type, 'text');
  assert.equal(dernier.content[1].text, 'Que vois-tu ?');
});

test("le préfixe data: est accepté, et un type non image est écarté", async () => {
  avecCle();
  const gif = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  await call('/api/chat', auth({ method: 'POST', body: JSON.stringify({ message: 'a', image: { type: 'image/gif', donnees: `data:image/gif;base64,${gif}` } }) }));
  assert.equal(lastRequest.messages.at(-1).content[0].source.data, gif, 'le préfixe est retiré');

  await call('/api/chat', auth({ method: 'POST', body: JSON.stringify({ message: 'b', image: { type: 'application/pdf', donnees: gif } }) }));
  assert.equal(typeof lastRequest.messages.at(-1).content, 'string', 'un PDF n’est pas envoyé comme image');
});

test('une image sans texte reçoit une consigne par défaut', async () => {
  avecCle();
  const gif = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  await call('/api/chat', auth({ method: 'POST', body: JSON.stringify({ message: '', image: { type: 'image/gif', donnees: gif } }) }));
  const blocs = lastRequest.messages.at(-1).content;
  assert.equal(blocs[0].type, 'image');
  assert.match(blocs[1].text, /Lis cette image/);
});

/* ------------------------------------------------- parler à Jarvis par mail */
test('le mot de passage du courrier entrant exige le code d’accès', async () => {
  assert.equal((await call('/api/courrier')).status, 401);
  assert.equal((await call('/api/courrier', { method: 'POST', body: '{}' })).status, 401);
});

test('un mot trop court est refusé, et la fonction reste éteinte', async () => {
  const res = await call('/api/courrier', auth({ method: 'POST', body: JSON.stringify({ mot: 'abc' }) }));
  assert.equal(res.status, 400);
  assert.equal((await (await call('/api/courrier', auth())).json()).actif, false);
});

test('sans envoi de courriel réglé, le mot de passage est refusé', async () => {
  /* Sans identifiants, rien ne peut relever la boîte : mieux vaut le dire que
     d'enregistrer un réglage qui ne servirait à rien. */
  const res = await call('/api/courrier', auth({ method: 'POST', body: JSON.stringify({ mot: 'grenouille-bleue' }) }));
  assert.equal(res.status, 400);
  assert.match((await res.json()).erreur, /envoi de courriel/i);
});

test('avec le courriel réglé, le mot de passage active la réception', async () => {
  const { srv } = fauxSmtp();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  /* Le faux serveur SMTP tient la boucle d'événements ouverte : sans ce finally,
     un échec plus bas ferait pendre toute la suite au lieu de la faire tomber. */
  try {
  await call('/api/mail/config', auth({ method: 'POST', body: JSON.stringify({ adresse: 'moi@gmail.com', motdepasse: 'bon-mot-de-passe', serveur: '127.0.0.1', port }) }));
  /* Le serveur de réception se déduit des domaines connus ; pour une adresse
     servie par un hôte quelconque, il faut le nommer. */
  process.env.IMAP_HOST = '127.0.0.1';

  const out = await (await call('/api/courrier', auth({ method: 'POST', body: JSON.stringify({ mot: 'grenouille-bleue' }) }))).json();
  assert.equal(out.actif, true);
  assert.equal(out.mot, true);

  const lu = await (await call('/api/courrier', auth())).json();
  assert.equal(lu.actif, true);
  assert.equal(lu.hote, '127.0.0.1');
  /* Le mot lui-même ne ressort jamais : il autorise l'exécution de commandes. */
  assert.equal(JSON.stringify(lu).includes('grenouille-bleue'), false);

  /* Un mot vide éteint la fonction. */
  assert.equal((await (await call('/api/courrier', auth({ method: 'POST', body: JSON.stringify({ mot: '' }) }))).json()).actif, false);
  } finally { srv.close(); delete process.env.IMAP_HOST; }
});
