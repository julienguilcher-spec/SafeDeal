import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.JARVIS_DATA_DIR = process.env.JARVIS_DATA_DIR || '/tmp/claude-0/s/787363605620/scratchpad/agenda-test';
const { parseFrenchDate, cleanTitle, create, toICS, localParts, find, update, remove, upcoming } = await import('./agenda.js');

// Référence : mercredi 9 décembre 2026, 10 h 00 à Paris.
const NOW = new Date('2026-12-09T09:00:00Z');
const P = (s) => parseFrenchDate(s, NOW);
const fr = (d) => d && new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d);

test('le jour de référence est bien un mercredi', () => {
  assert.equal(localParts(NOW).weekday, 'mercredi');
  assert.equal(localParts(NOW).hour, 10);
});

test('demain à 14h', () => {
  const d = P('rendez-vous demain à 14h');
  assert.equal(localParts(d).day, 10);
  assert.equal(localParts(d).hour, 14);
  assert.equal(localParts(d).minute, 0);
});

test('après-demain à 9h30', () => {
  const d = P('point après-demain à 9h30');
  assert.equal(localParts(d).day, 11);
  assert.equal(localParts(d).hour, 9);
  assert.equal(localParts(d).minute, 30);
});

test('un jour de la semaine vise la prochaine occurrence', () => {
  const d = P('déjeuner vendredi à midi');     // vendredi 11 décembre
  assert.equal(localParts(d).day, 11);
  assert.equal(localParts(d).hour, 12);
});

test('« prochain » saute à la semaine suivante quand le jour est aujourd\'hui', () => {
  const d = P('réunion mercredi prochain à 10h');
  assert.equal(localParts(d).day, 16);
});

test('dans trois jours', () => {
  const d = P('relance dans 3 jours');
  assert.equal(localParts(d).day, 12);
});

test('dans deux heures', () => {
  const d = P('rappel dans 2 heures');
  assert.equal(Math.round((d - NOW) / 60000), 120);
});

test('date écrite en chiffres', () => {
  const d = P('signature le 24/12 à 16h');
  assert.equal(localParts(d).day, 24);
  assert.equal(localParts(d).month, 12);
  assert.equal(localParts(d).hour, 16);
});

test('date écrite en toutes lettres bascule sur l\'année suivante si elle est passée', () => {
  const d = P('bilan le 3 février à 11h');
  assert.equal(localParts(d).month, 2);
  assert.equal(localParts(d).year, 2027);
});

test('moment de la journée sans heure précise', () => {
  assert.equal(localParts(P('appel demain matin')).hour, 9);
  assert.equal(localParts(P('appel demain après-midi')).hour, 14);
  assert.equal(localParts(P('appel demain soir')).hour, 19);
});

test('une heure déjà passée aujourd\'hui vise le lendemain', () => {
  const d = P('à 8h');            // il est 10 h
  assert.equal(localParts(d).day, 10);
  assert.equal(localParts(d).hour, 8);
});

test('une phrase sans date ne produit rien', () => {
  assert.equal(P('comment vont les agents'), null);
  assert.equal(P('fais le point sur les coûts'), null);
});

test('le titre est nettoyé de sa partie temporelle', () => {
  assert.equal(cleanTitle('rendez-vous avec Dupont demain à 14h'), 'rendez-vous avec Dupont');
  assert.equal(cleanTitle('signature du contrat Martin le 24/12 à 16h'), 'signature du contrat Martin');
  assert.equal(cleanTitle('déjeuner vendredi à midi'), 'déjeuner');
});

test('création, recherche, modification et suppression', () => {
  const ev = create({ title: 'Deal Dupont', start: P('demain à 14h'), durationMinutes: 45 });
  assert.ok(ev.id);
  assert.equal(new Date(ev.end) - new Date(ev.start), 45 * 60000);
  const found = find('dupont');
  assert.equal(found.id, ev.id);
  const moved = update(ev.id, { start: P('vendredi à 10h') });
  assert.equal(localParts(new Date(moved.start)).hour, 10);
  assert.equal(new Date(moved.end) - new Date(moved.start), 45 * 60000, 'la durée est conservée au déplacement');
  assert.equal(remove(ev.id), true);
  assert.equal(remove(ev.id), false);
});

test('le flux iCalendar est conforme et replie les longues lignes', () => {
  const ev = create({ title: 'Réunion ' + 'très longue '.repeat(12) + 'fin', start: P('demain à 15h'), notes: 'Ligne 1\nLigne 2, avec virgule; et point-virgule' });
  const ics = toICS({ name: 'Jarvis' });
  assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /END:VCALENDAR\r\n$/);
  assert.match(ics, /DTSTART:\d{8}T\d{6}Z/);
  assert.match(ics, /\\n/, 'les sauts de ligne sont échappés');
  assert.match(ics, /\\,/, 'les virgules sont échappées');
  assert.match(ics, /\;/, 'les points-virgules sont échappés');
  for (const line of ics.split('\r\n')) {
    assert.ok(Buffer.from(line, 'utf8').length <= 75, `ligne trop longue : ${line.slice(0, 40)}…`);
  }
  const continued = ics.split('\r\n').filter((l) => l.startsWith(' '));
  assert.ok(continued.length > 0, 'au moins une ligne repliée');
  remove(ev.id);
});

test('les prochains événements sont triés', () => {
  const a = create({ title: 'B', start: P('vendredi à 10h') });
  const b = create({ title: 'A', start: P('demain à 9h') });
  const next = upcoming(5).map((e) => e.title);
  assert.deepEqual(next.slice(0, 2), ['A', 'B']);
  remove(a.id); remove(b.id);
});

test('une date explicite prime sur le nom du jour', () => {
  const d = P('signature Martin jeudi 17 décembre à 15h');
  assert.equal(localParts(d).day, 17);
  assert.equal(localParts(d).month, 12);
  assert.equal(localParts(d).hour, 15);
  const e = P('déjeuner vendredi 18/12 à 13h');
  assert.equal(localParts(e).day, 18);
  assert.equal(localParts(e).month, 12);
});

test('le nom du jour seul fonctionne toujours', () => {
  const d = P('point vendredi à 10h');   // mercredi 9 -> vendredi 11
  assert.equal(localParts(d).day, 11);
});
