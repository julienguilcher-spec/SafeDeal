import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const DATA = '/tmp/claude-0/s/935479241007/scratchpad/journal-test';
fs.rmSync(DATA, { recursive: true, force: true });
process.env.JARVIS_DATA_DIR = DATA;
process.env.JARVIS_TIMEZONE = 'Europe/Paris';
delete process.env.ANTHROPIC_API_KEY;
delete process.env.SMTP_HOST;
delete process.env.SMTP_USER;
delete process.env.SMTP_PASS;

const j = await import('./journal.js');

/* --------------------------------------------------------------- les fils */

test('les treize fils de la console sont repris, avec leurs limites', () => {
  assert.equal(j.FLUX.length, 13);
  for (const f of j.FLUX) {
    assert.ok(f.src && f.url.startsWith('https://'), `${f.src} : url douteuse`);
    assert.ok(Number.isInteger(f.max) && f.max > 0, `${f.src} : limite absente`);
  }
  /* Reuters et l'AFP passent par Google News. L'ordre des mots compte :
     « site:reuters.com when:1d » rend des dépêches, l'inverse n'en rend aucune. */
  const reuters = j.FLUX.find((f) => f.src === 'Reuters');
  assert.ok(reuters.url.includes(encodeURIComponent('site:reuters.com when:1d')));
  const afp = j.FLUX.find((f) => f.src === 'AFP');
  assert.ok(afp.url.includes(encodeURIComponent('AFP when:1d')));
});

/* ------------------------------------------------------------ les parseurs */

test('les titres sont extraits des flux RSS classiques', () => {
  const xml = `<rss><channel>
    <title>Rubrique à ignorer car hors item</title>
    <item><title>Le conseil européen tranche sur le budget pluriannuel</title></item>
    <item><title>La bourse de Tokyo cède deux pour cent à la clôture</title></item>
  </channel></rss>`;
  assert.deepEqual(j.titres(xml), [
    'Le conseil européen tranche sur le budget pluriannuel',
    'La bourse de Tokyo cède deux pour cent à la clôture',
  ]);
});

test('les flux Atom, en <entry>, sont lus aussi', () => {
  const xml = '<feed><entry><title>Une dépêche venue d\'un flux Atom bien formé</title></entry></feed>';
  assert.deepEqual(j.titres(xml), ["Une dépêche venue d'un flux Atom bien formé"]);
});

test('CDATA, balises internes et entités sont nettoyés', () => {
  const xml = `<rss><item><title><![CDATA[Taxes &amp; douanes : l&apos;accord <b>signé</b>]]></title></item>
    <item><title>Grève &#8211; les trains &quot;en forte baisse&quot;</title></item></rss>`;
  const t = j.titres(xml);
  assert.equal(t[0], "Taxes & douanes : l'accord signé");
  assert.ok(!t[1].includes('&quot;'), 'les guillemets doivent être décodés');
  assert.ok(t[1].includes('"en forte baisse"'));
});

test('les accents écrits en hexadécimal sont décodés, pas seulement les décimaux', () => {
  /* franceinfo écrit ses accents en hexadécimal. Sans ce décodage, un titre
     sur trois partait vers Claude en « Affaire Epstein&#xA0;: le Congr&#xE8;s ». */
  assert.equal(j.decoder('le Congr&#xE8;s am&#xE9;ricain'), 'le Congrès américain');
  /* &#xA0; est une espace INSÉCABLE : la décoder en espace ordinaire serait
     une perte d'information. C'est titres() qui la normalise ensuite. */
  assert.equal(j.decoder('Epstein&#xA0;: le vote'), 'Epstein\u00a0: le vote');
  assert.equal(j.decoder('Epstein&nbsp;: le vote'), 'Epstein\u00a0: le vote', 'les deux écritures donnent le même caractère');
  assert.equal(j.decoder('le Congr&#232;s'), 'le Congrès', 'le décimal doit marcher aussi');
  assert.equal(j.decoder('&#X2014; tiret'), '— tiret', 'le X majuscule est valide en XML');
  assert.equal(j.decoder('march&eacute;s &laquo; porteurs &raquo;'), 'marchés « porteurs »');
  /* Une entité inconnue reste telle quelle plutôt que de disparaître. */
  assert.equal(j.decoder('&zzz; intact'), '&zzz; intact');
  /* L'esperluette se décode en dernier, sinon elle relancerait un décodage. */
  assert.equal(j.decoder('Taxes &amp; douanes'), 'Taxes & douanes');
});

test('un titre réel de franceinfo ressort lisible', () => {
  const xml = '<rss><item><title>Affaire Epstein&#xA0;: le Congr&#xE8;s am&#xE9;ricain contourne &#xE0; nouveau la Maison Blanche</title></item></rss>';
  assert.deepEqual(j.titres(xml), ['Affaire Epstein : le Congrès américain contourne à nouveau la Maison Blanche']);
});

test('les intitulés trop courts sont écartés, pas les dépêches', () => {
  const xml = '<rss><item><title>Monde</title></item><item><title>Sport</title></item>'
    + '<item><title>Un titre assez long pour être une vraie dépêche</title></item></rss>';
  assert.deepEqual(j.titres(xml), ['Un titre assez long pour être une vraie dépêche']);
});

test('un flux illisible rend zéro titre au lieu de lever une erreur', () => {
  for (const mauvais of ['', '<html>503 Service Unavailable</html>', '{"erreur":"403"}', '<rss><item></item></rss>']) {
    assert.deepEqual(j.titres(mauvais), [], `entrée refusée : ${mauvais.slice(0, 20)}`);
  }
});

/* ------------------------------------------------------------- le comptage */

const faux = [
  { nom: 'Le Monde — à la une', titres: ['Première dépêche de la journée', 'Deuxième dépêche de la journée'] },
  { nom: 'Le Figaro — actualités', titres: [] },
  { nom: 'BBC World', titres: ['Une troisième dépêche, en anglais celle-ci'] },
];

test('le total additionne toutes les sources', () => {
  assert.equal(j.compte(faux), 3);
  assert.equal(j.compte([]), 0);
});

test('le relevé nomme chaque source et son compte, les muettes comprises', () => {
  const r = j.releve(faux);
  assert.ok(r.includes('Le Monde — à la une : 2'));
  /* Une source à zéro doit rester visible : c'est ainsi qu'on repère une
     panne durable, comme le 403 du Figaro. */
  assert.ok(r.includes('Le Figaro — actualités : 0'));
});

test('le texte des dépêches cite les sources et saute les muettes', () => {
  const t = j.texteDepeches(faux, new Date('2026-12-17T15:00:00+01:00'));
  assert.ok(t.includes('## Le Monde — à la une'));
  assert.ok(t.includes('- Première dépêche de la journée'));
  assert.ok(!t.includes('## Le Figaro'), 'une source vide ne doit pas créer de section');
  assert.ok(/17\/12\/2026/.test(t), 'la date de relevé doit figurer en tête');
});

/* --------------------------------------------------------------- le fuseau */

test('le jour et l\'heure sont ceux de Paris, pas ceux du serveur', () => {
  /* Render tourne en UTC : à 23h30 UTC le 17, il est déjà le 18 à Paris.
     Si le marqueur suivait UTC, le journal repartirait une seconde fois. */
  const nuit = new Date('2026-12-17T23:30:00Z');
  assert.equal(j.jourParis(nuit), '2026-12-18');
  assert.equal(j.heureParis(new Date('2026-12-17T14:00:00Z')), 15, 'en hiver Paris est à UTC+1');
  assert.equal(j.heureParis(new Date('2026-07-17T13:00:00Z')), 15, 'en été Paris est à UTC+2');
});

/* -------------------------------------------------------------- le marqueur */

test('le marqueur retient le jour et survit à un redémarrage', () => {
  const now = new Date('2026-12-17T15:00:00+01:00');
  assert.equal(j.dejaFait(now), false, 'au premier démarrage, rien n\'a été fait');
  j.marquer(j.jourParis(now), { envoye: true });
  assert.equal(j.dejaFait(now), true);
  /* Relu depuis le disque, donc valable après un redémarrage du service. */
  assert.equal(j.marques().jour, '2026-12-17');
  /* Le lendemain, le journal doit repartir. */
  assert.equal(j.dejaFait(new Date('2026-12-18T15:00:00+01:00')), false);
});

/* ------------------------------------------------------- la porte d'entrée */

test('le journal ne part qu\'à son heure, une seule fois, et seulement si actif', async () => {
  fs.rmSync(DATA, { recursive: true, force: true });
  const quinzeH = new Date('2026-12-19T15:10:00+01:00');

  assert.equal(await j.peutPartir(quinzeH), true, 'à 15h, un jour neuf : il doit partir');
  assert.equal(await j.peutPartir(new Date('2026-12-19T14:50:00+01:00')), false, 'à 14h50 : trop tôt');
  assert.equal(await j.peutPartir(new Date('2026-12-19T16:00:00+01:00')), false, 'à 16h : trop tard');

  j.marquer(j.jourParis(quinzeH), { envoye: true });
  assert.equal(await j.peutPartir(quinzeH), false, 'déjà envoyé aujourd\'hui');

  fs.rmSync(DATA, { recursive: true, force: true });
  process.env.JARVIS_JOURNAL = 'off';
  assert.equal(j.actif(), false);
  assert.equal(await j.peutPartir(quinzeH), false, 'l\'interrupteur doit le taire');
  delete process.env.JARVIS_JOURNAL;
  assert.equal(j.actif(), true, 'sans la variable, il est actif');
});

test('tick ne fait rien hors de son heure, et ne touche pas au marqueur', async () => {
  fs.rmSync(DATA, { recursive: true, force: true });
  assert.equal(await j.tick(new Date('2026-12-19T09:00:00+01:00')), null);
  assert.deepEqual(j.marques(), {}, 'aucun marqueur ne doit être écrit');
});

/* ------------------------------------------------- les refus sans réglages */

test('sans courriel configuré, il renonce proprement au lieu de planter', async () => {
  const r = await j.envoyerJournal(new Date());
  assert.equal(r.envoye, false);
  assert.equal(r.raison, 'courriel non configuré');
});

test('avec le courriel mais sans clé API, il renonce aussi', async () => {
  process.env.SMTP_HOST = 'smtp.exemple.test';
  process.env.SMTP_USER = 'compte@exemple.test';
  process.env.SMTP_PASS = 'secret-de-test';
  try {
    const r = await j.envoyerJournal(new Date());
    assert.equal(r.envoye, false);
    assert.equal(r.raison, 'clé API absente');
  } finally {
    delete process.env.SMTP_HOST; delete process.env.SMTP_USER; delete process.env.SMTP_PASS;
  }
});

test('sans clé API, la rédaction refuse avant tout appel réseau', async () => {
  await assert.rejects(() => j.rediger(faux), /Clé API absente/);
});

/* ------------------------------------------------------------ la consigne */

test('la consigne fixe la durée, le style oral et l\'absence de préambule', () => {
  assert.match(j.CONSIGNE, /500 à 600 mots/);
  assert.match(j.CONSIGNE, /voix haute/);
  assert.match(j.CONSIGNE, /sans préambule/);
  assert.equal(j.HEURE_JOURNAL, 15);
});
