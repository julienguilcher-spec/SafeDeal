import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const DATA = '/tmp/claude-0/s/935479241007/scratchpad/semaine-test';
fs.rmSync(DATA, { recursive: true, force: true });
fs.mkdirSync(DATA, { recursive: true });
process.env.JARVIS_DATA_DIR = DATA;
process.env.JARVIS_TIMEZONE = 'Europe/Paris';
delete process.env.SMTP_HOST;
delete process.env.SMTP_USER;
delete process.env.SMTP_PASS;

const s = await import('./semaine.js');

/* Lundi 21 décembre 2026, 8h du matin à Paris. */
const LUNDI = new Date('2026-12-21T08:30:00+01:00');

/* ------------------------------------------------------------- le calendrier */

test('le lundi est reconnu en heure de Paris, pas en UTC', () => {
  assert.equal(s.estLundi(LUNDI), true);
  assert.equal(s.estLundi(new Date('2026-12-22T08:30:00+01:00')), false, 'mardi');
  /* Lundi 00h30 à Paris, c'est encore dimanche 23h30 en UTC. Si le jour était
     lu en UTC, le rapport ne partirait jamais ce lundi-là. */
  assert.equal(s.estLundi(new Date('2026-12-21T00:30:00+01:00')), true);
  assert.equal(s.local(new Date('2026-12-20T23:30:00Z')).jour, '2026-12-21');
});

test('la semaine ISO change le lundi, et pas au milieu de la semaine', () => {
  const a = s.semaineISO(LUNDI);
  assert.match(a, /^\d{4}-S\d{2}$/);
  assert.equal(s.semaineISO(new Date('2026-12-24T12:00:00+01:00')), a, 'jeudi : même semaine');
  assert.equal(s.semaineISO(new Date('2026-12-27T23:00:00+01:00')), a, 'dimanche soir : encore la même');
  assert.notEqual(s.semaineISO(new Date('2026-12-28T08:00:00+01:00')), a, 'lundi suivant : semaine neuve');
});

test('les jours restants se comptent de minuit à minuit', () => {
  /* Une échéance demain doit dire 1, même s'il ne reste que quinze heures. */
  assert.equal(s.joursRestants('2026-12-22', LUNDI), 1);
  assert.equal(s.joursRestants('2026-12-21', LUNDI), 0);
  assert.equal(s.joursRestants('2027-01-12', LUNDI), 22);
  assert.equal(s.joursRestants('2026-12-20', LUNDI), -1, 'hier');
});

test('le délai se dit en français', () => {
  assert.equal(s.delai(0), "aujourd'hui");
  assert.equal(s.delai(1), 'demain');
  assert.equal(s.delai(5), 'dans 5 jours');
});

/* -------------------------------------------------------------- les échéances */

test('les échéances de repli sont datées, sourcées et cohérentes', () => {
  assert.ok(s.ECHEANCES_PAR_DEFAUT.length >= 5);
  for (const e of s.ECHEANCES_PAR_DEFAUT) {
    assert.match(e.date, /^\d{4}-\d{2}-\d{2}$/, `${e.module} : date mal formée`);
    assert.ok(e.module && e.quoi, `${e.date} : module ou intitulé manquant`);
    /* Chaque échéance cite le fichier de Julien d'où elle vient : on doit
       pouvoir la vérifier, pas seulement me croire. */
    assert.ok(e.source, `${e.module} : source non citée`);
    if (e.heure) assert.match(e.heure, /^\d{2}:\d{2}$/);
  }
  /* Les deux essais à 100 % sont les plus lourds : ils doivent y être. */
  const cent = s.ECHEANCES_PAR_DEFAUT.filter((e) => /100 %/.test(e.quoi)).map((e) => e.module);
  assert.deepEqual(cent.sort(), ['Globalization', 'WPI']);
});

test('un fichier echeances.json remplace la liste de repli', () => {
  const perso = [{ date: '2027-02-02', module: 'Essai', quoi: 'Une échéance écrite à la main', source: 'test' }];
  fs.writeFileSync(path.join(DATA, 'echeances.json'), JSON.stringify(perso));
  try {
    assert.deepEqual(s.echeances(), perso);
  } finally {
    fs.rmSync(path.join(DATA, 'echeances.json'), { force: true });
  }
  assert.equal(s.echeances().length, s.ECHEANCES_PAR_DEFAUT.length, 'sans le fichier, on revient au repli');
});

test('un echeances.json illisible ne casse rien : on retombe sur le repli', () => {
  fs.writeFileSync(path.join(DATA, 'echeances.json'), '{ ceci n\'est pas du JSON');
  try {
    assert.equal(s.echeances().length, s.ECHEANCES_PAR_DEFAUT.length);
  } finally {
    fs.rmSync(path.join(DATA, 'echeances.json'), { force: true });
  }
});

test('seules les échéances de la fenêtre sont retenues, dans l\'ordre', () => {
  /* La fenêtre est INCLUSIVE : du 21 décembre, le 5 janvier tombe à exactement
     quinze jours, donc il doit figurer — et lui seul. */
  const quinzaine = s.prochainesEcheances(LUNDI, 15);
  assert.deepEqual(quinzaine.map((e) => e.date), ['2027-01-05']);
  assert.equal(quinzaine[0].dans, 15);
  /* À quatorze jours, il sort de la fenêtre. */
  assert.deepEqual(s.prochainesEcheances(LUNDI, 14), []);
  /* Au 4 janvier, les quatre premières tombent dans la quinzaine. */
  const debutJanvier = s.prochainesEcheances(new Date('2027-01-04T08:30:00+01:00'), 15);
  assert.deepEqual(debutJanvier.map((e) => e.date), ['2027-01-05', '2027-01-07', '2027-01-08', '2027-01-12', '2027-01-14']);
  assert.equal(debutJanvier[0].dans, 1, 'le 5 janvier est demain');
  /* Une date passée ne revient jamais. */
  assert.equal(s.prochainesEcheances(new Date('2027-03-01T08:00:00+01:00'), 15).length, 0);
});

/* ---------------------------------------------------------------- le rapport */

test('le rapport dit franchement quand il n\'y a rien', () => {
  /* Lundi 14 décembre : la première échéance, le 5 janvier, est à 22 jours,
     donc hors de la quinzaine. Le rapport doit le dire, pas rester muet. */
  const t = s.texteRapport(new Date('2026-12-14T08:30:00+01:00'), 15);
  assert.match(t, /Point du lundi 14\/12\/2026/);
  assert.match(t, /ÉCHÉANCES : rien dans les quinze prochains jours/);
});

test('le rapport liste les échéances avec leur compte à rebours', () => {
  const t = s.texteRapport(new Date('2027-01-04T08:30:00+01:00'), 15);
  assert.match(t, /12\/01\/2027 à 14:00, dans 8 jours/);
  assert.match(t, /Globalization : Essai 2 500 mots — 100 % de la note/);
  assert.match(t, /Maths : Research paper/);
  /* Le renouvellement de la licence STATA tombe avant l'examen : l'oublier
     coûterait l'examen lui-même. */
  assert.match(t, /STATA/);
});

test('une date non publiée est signalée, jamais inventée', () => {
  const t = s.texteRapport(new Date('2027-01-20T08:30:00+01:00'), 15);
  assert.match(t, /date non publiée/);
  assert.match(t, /À FAIRE PRÉCISER/);
});

test('le rapport est du texte brut, lisible dans un courriel', () => {
  const t = s.texteRapport(new Date('2027-01-04T08:30:00+01:00'), 15);
  assert.ok(!/[*_#`]/.test(t), 'aucun caractère de Markdown ne doit traîner');
  assert.match(t, /Jarvis$/, 'le rapport se termine par la signature');
});

/* ------------------------------------------------------------- le marqueur */

test('le point ne part qu\'une fois par semaine, le lundi, à son heure', () => {
  fs.rmSync(path.join(DATA, 'semaine.json'), { force: true });
  assert.equal(s.peutPartir(LUNDI), true);
  assert.equal(s.peutPartir(new Date('2026-12-21T09:30:00+01:00')), false, 'une heure trop tard');
  assert.equal(s.peutPartir(new Date('2026-12-22T08:30:00+01:00')), false, 'mardi');

  s.marquer(s.semaineISO(LUNDI), { envoye: true });
  assert.equal(s.dejaFait(LUNDI), true);
  assert.equal(s.peutPartir(LUNDI), false, 'déjà envoyé cette semaine');
  /* Le lundi suivant, il doit repartir. */
  assert.equal(s.peutPartir(new Date('2026-12-28T08:30:00+01:00')), true);
});

test('l\'interrupteur JARVIS_SEMAINE=off le tait', () => {
  fs.rmSync(path.join(DATA, 'semaine.json'), { force: true });
  process.env.JARVIS_SEMAINE = 'off';
  try {
    assert.equal(s.actif(), false);
    assert.equal(s.peutPartir(LUNDI), false);
  } finally { delete process.env.JARVIS_SEMAINE; }
  assert.equal(s.actif(), true);
});

test('tick ne fait rien hors du lundi et n\'écrit aucun marqueur', async () => {
  fs.rmSync(path.join(DATA, 'semaine.json'), { force: true });
  assert.equal(await s.tick(new Date('2026-12-23T08:30:00+01:00')), null);
  assert.deepEqual(s.marques(), {});
});

test('sans courriel configuré, il renonce proprement', async () => {
  const r = await s.envoyerRapport(LUNDI);
  assert.equal(r.envoye, false);
  assert.equal(r.raison, 'courriel non configuré');
});
