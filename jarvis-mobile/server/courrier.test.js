import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const DATA = '/tmp/claude-0/s/787363605620/scratchpad/courrier-test';
fs.rmSync(DATA, { recursive: true, force: true });
process.env.JARVIS_DATA_DIR = DATA;
process.env.SMTP_USER = 'moi@exemple.fr';
process.env.MAIL_DEFAULT_TO = 'moi@exemple.fr';
process.env.SMTP_HOST = 'smtp.gmail.com';
process.env.SMTP_PASS = 'x';

const c = await import('./courrier.js');

const msg = (sujet, from) => ({ envelope: { subject: sujet, from: [{ address: from }] } });

test("sans mot de passage, rien n'est jamais exécuté", () => {
  delete process.env.JARVIS_MAIL_MOT;
  assert.equal(c.actif(), false);
  const v = c.recevable(msg('Note le rendez-vous', 'moi@exemple.fr'));
  assert.equal(v.ok, false);
  assert.match(v.raison, /mot de passage/);
});

test("l'expéditeur seul ne suffit pas : l'objet doit porter le mot", () => {
  process.env.JARVIS_MAIL_MOT = 'colibri';
  /* Le champ « De » se falsifie : sans le mot, même la bonne adresse est refusée. */
  assert.equal(c.recevable(msg('Note le rendez-vous', 'moi@exemple.fr')).ok, false);
  assert.equal(c.recevable(msg('colibri note le rendez-vous', 'moi@exemple.fr')).ok, true);
});

test("le mot seul ne suffit pas non plus : l'adresse doit correspondre", () => {
  const v = c.recevable(msg('colibri fais ceci', 'inconnu@ailleurs.fr'));
  assert.equal(v.ok, false);
  assert.match(v.raison, /non autoris/);
});

test('le mot est reconnu quelle que soit la casse', () => {
  assert.equal(c.recevable(msg('COLIBRI : deal signé', 'moi@exemple.fr')).ok, true);
  assert.equal(c.recevable(msg('Colibri deal signé', 'MOI@Exemple.fr')).ok, true);
});

test("l'adresse est extraite d'un en-tête complet", () => {
  assert.equal(c.adresseDe([{ address: 'Jean@Exemple.FR' }]), 'jean@exemple.fr');
  assert.equal(c.adresseDe('Jean Dupont <jean@exemple.fr>'), 'jean@exemple.fr');
  assert.equal(c.adresseDe(null), '');
});

test("la citation du fil précédent est coupée", () => {
  const corps = [
    'Note la signature Dupont jeudi à 15h.',
    '',
    'Le 9 décembre 2026, Jarvis a écrit :',
    '> Voici tes rendez-vous',
    '> Déjeuner Martin',
  ].join('\n');
  const u = c.corpsUtile(corps);
  assert.equal(u, 'Note la signature Dupont jeudi à 15h.');
  assert.equal(u.includes('Déjeuner Martin'), false, "l'historique ne repart pas vers le modèle");
});

test('une citation à l’anglaise est coupée aussi', () => {
  assert.equal(c.corpsUtile('Fais ceci\n\nOn Dec 9, 2026, X wrote:\n> bla'), 'Fais ceci');
  assert.equal(c.corpsUtile('Fais cela\n-------- Message transféré --------\nbla'), 'Fais cela');
});

test('le corps est borné', () => {
  assert.ok(c.corpsUtile('a'.repeat(9000)).length <= 4000);
});

test("le mot de passage est retiré de l'objet avant d'être lu par Jarvis", () => {
  assert.equal(c.sujetSansMot('colibri Note la signature'), 'Note la signature');
  assert.equal(c.sujetSansMot('Re: COLIBRI deal'), 'Re: deal');
});

test("le serveur IMAP se déduit du serveur d'envoi", () => {
  assert.equal(c.hoteImap(), 'imap.gmail.com');
  process.env.IMAP_HOST = 'imap.maison.fr';
  assert.equal(c.hoteImap(), 'imap.maison.fr');
  delete process.env.IMAP_HOST;
});

test('sans configuration, le relevé ne tente aucune connexion', async () => {
  delete process.env.JARVIS_MAIL_MOT;
  const r = await c.relever({ ask: async () => { throw new Error('ne doit pas être appelé'); } });
  assert.deepEqual(r, { lus: 0, traites: 0, ignores: 0 });
});
