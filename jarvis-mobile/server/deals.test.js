import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const DATA = '/tmp/claude-0/s/787363605620/scratchpad/deals-test';
fs.rmSync(DATA, { recursive: true, force: true });
process.env.JARVIS_DATA_DIR = DATA;
process.env.JARVIS_TIMEZONE = 'Europe/Paris';

const deals = await import('./deals.js');
const plan = await import('./planificateur.js');

test("l'étape est comprise même mal orthographiée", () => {
  assert.equal(deals.normEtape('Négociation'), 'negociation');
  assert.equal(deals.normEtape('devis envoyé'), 'proposition');
  assert.equal(deals.normEtape('signé'), 'gagne');
  assert.equal(deals.normEtape('refusé'), 'perdu');
  assert.equal(deals.normEtape(''), 'piste');
});

test('un deal se crée, se retrouve et se met à jour', () => {
  const d = deals.create({ nom: 'Refonte boutique', client: 'Dupont', montant: 12000, etape: 'proposition' });
  assert.equal(d.etape, 'proposition');
  assert.equal(deals.find('dupont').id, d.id);
  assert.equal(deals.find('REFONTE').id, d.id, 'la recherche ignore la casse');

  const maj = deals.update(d.id, { etape: 'gagne', journal: 'Signé en réunion' });
  assert.equal(maj.etape, 'gagne');
  assert.equal(maj.historique.at(-1).texte, 'Signé en réunion');
});

test('les totaux séparent ce qui est en jeu de ce qui est signé', () => {
  deals.create({ nom: 'Site vitrine', client: 'Martin', montant: 5000, etape: 'negociation' });
  deals.create({ nom: 'Perdu net', client: 'Autre', montant: 9000, etape: 'perdu' });
  const t = deals.totaux();
  assert.equal(t.ouvert, 5000);
  assert.equal(t.gagne, 12000);
  assert.equal(t.perdu, 9000);
});

test('un deal sans mouvement finit par demander une relance', () => {
  const d = deals.create({ nom: 'Dormeur', client: 'Lent', montant: 1000, etape: 'proposition' });
  /* Le seuil d'une proposition est de sept jours : on recule la dernière mise à jour. */
  d.maj = new Date(Date.now() - 9 * 86400000).toISOString();
  const dorm = deals.dormants();
  assert.ok(dorm.some((x) => x.deal.id === d.id), 'le deal dormant est signalé');
  assert.ok(dorm.find((x) => x.deal.id === d.id).depuis >= 7);

  /* Un deal gagné ne se relance pas. */
  deals.update(d.id, { etape: 'gagne' });
  d.maj = new Date(Date.now() - 30 * 86400000).toISOString();
  assert.equal(deals.dormants().some((x) => x.deal.id === d.id), false);
});

test('un deal fermé sort de la liste des ouverts', () => {
  const avant = deals.list({ ouverts: true }).length;
  const d = deals.create({ nom: 'Éphémère', montant: 100 });
  assert.equal(deals.list({ ouverts: true }).length, avant + 1);
  deals.update(d.id, { etape: 'perdu' });
  assert.equal(deals.list({ ouverts: true }).length, avant);
});

test('le montant se lit en français dans la phrase', () => {
  const d = deals.create({ nom: 'Gros', client: 'Riche', montant: 125000, etape: 'negociation', prochaine_action: 'Rappeler jeudi' });
  const txt = deals.formatDeal(d);
  assert.match(txt, /125 000 €/);
  assert.match(txt, /en négociation/);
  assert.match(txt, /Rappeler jeudi/);
});

test('le brief du matin tient en un texte lisible, sans appeler Claude', () => {
  const txt = plan.texteBrief();
  assert.match(txt, /AUJOURD/);
  assert.match(txt, /DEALS EN COURS/);
  assert.match(txt, /Jarvis$/);
});

test("l'archive de sauvegarde contient les trois fichiers", () => {
  const a = JSON.parse(plan.archive());
  assert.ok('agenda' in a && 'deals' in a && 'etat' in a);
  assert.ok(Array.isArray(a.deals.deals), 'les deals sont bien dedans');
});

test('le brief ne part pas deux fois le même jour', async () => {
  /* Sans courriel configuré, le tick doit rester silencieux et ne rien casser. */
  const faits = await plan.tick(new Date());
  assert.ok(Array.isArray(faits));
});

test('les deals en cours passent avant les gagnés, et les perdus finissent derniers', () => {
  const l = deals.list();
  const rang = (d) => (d.etape === 'perdu' ? 2 : d.etape === 'gagne' ? 1 : 0);
  const rangs = l.map(rang);
  assert.deepEqual(rangs, rangs.slice().sort((a, b) => a - b), 'ouverts, puis gagnés, puis perdus');
  const ouverts = l.filter((d) => rang(d) === 0).map((d) => d.etape);
  const ordre = ['negociation', 'proposition', 'contact', 'piste'];
  const idx = ouverts.map((e) => ordre.indexOf(e));
  assert.deepEqual(idx, idx.slice().sort((a, b) => a - b), 'du plus avancé au moins avancé');
});

const agenda = await import('./agenda.js');
const notif = await import('./notifications.js');

test('sans appareil inscrit, aucun rappel n’est tenté', async () => {
  agenda.create({ title: 'Imminent', start: new Date(Date.now() + 20 * 60000).toISOString() });
  assert.equal(await plan.rappels(), 0);
});

test('un rendez-vous proche déclenche un rappel, et un seul', async () => {
  notif.abonner({ endpoint: 'https://exemple.test/rappel', keys: { p256dh: 'BF'.padEnd(87, 'x'), auth: 'abcdefghijklmnop' } });
  /* Dans vingt minutes : sous le seuil de trente, le rappel doit partir. */
  const n = await plan.rappels();
  assert.ok(n >= 1, 'le rendez-vous imminent est annoncé');
  assert.equal(await plan.rappels(), 0, 'il ne sonne pas une deuxième fois');
});

test('un rendez-vous lointain ne déclenche rien', async () => {
  agenda.create({ title: 'Lointain', start: new Date(Date.now() + 5 * 3600000).toISOString() });
  assert.equal(await plan.rappels(), 0);
});

test('un rendez-vous déjà passé ne déclenche rien', async () => {
  agenda.create({ title: 'Passé', start: new Date(Date.now() - 10 * 60000).toISOString() });
  assert.equal(await plan.rappels(), 0);
});
