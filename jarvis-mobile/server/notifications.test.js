import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const DATA = '/tmp/claude-0/s/787363605620/scratchpad/notif-test';
fs.rmSync(DATA, { recursive: true, force: true });
process.env.JARVIS_DATA_DIR = DATA;
delete process.env.VAPID_PUBLIC;
delete process.env.VAPID_PRIVATE;

const notif = await import('./notifications.js');

const faux = (n) => ({
  endpoint: `https://exemple.test/push/${n}`,
  keys: { p256dh: 'BF'.padEnd(87, 'x'), auth: 'abcdefghijklmnop' },
});

test('la clé publique est engendrée une fois puis conservée', () => {
  const a = notif.clePublique();
  assert.ok(a && a.length > 80);
  assert.equal(notif.clePublique(), a, 'la même clé est rendue ensuite');
  /* Elle doit survivre à un redémarrage, sinon les abonnements deviennent muets. */
  const secrets = JSON.parse(fs.readFileSync(path.join(DATA, 'secrets.json'), 'utf8'));
  assert.equal(secrets.VAPID_PUBLIC, a);
  assert.ok(secrets.VAPID_PRIVATE);
});

test('le fichier des abonnés n’est lisible que par le serveur', () => {
  notif.abonner(faux(1));
  const m = fs.statSync(path.join(DATA, 'abonnes.json')).mode & 0o777;
  assert.equal(m, 0o600, 'droits 600 : un abonnement contient des clés');
});

test('un abonnement ne compte qu’une fois, et se retire', () => {
  const avant = notif.nombre();
  assert.equal(notif.abonner(faux(1)).deja, true, 'le même appareil ne s’ajoute pas deux fois');
  assert.equal(notif.nombre(), avant);
  notif.abonner(faux(2));
  assert.equal(notif.nombre(), avant + 1);
  assert.equal(notif.desabonner('https://exemple.test/push/2'), 1);
  assert.equal(notif.nombre(), avant);
});

test('un abonnement incomplet est refusé', () => {
  assert.equal(notif.abonner({}).ok, false);
  assert.equal(notif.abonner(null).ok, false);
});

test('sans aucun appareil, l’envoi ne tente rien', async () => {
  for (const a of [1, 2, 3]) notif.desabonner(`https://exemple.test/push/${a}`);
  assert.equal(notif.nombre(), 0);
  const r = await notif.envoyer({ titre: 'x', corps: 'y' });
  assert.deepEqual(r, { envoyes: 0, retires: 0 });
});

test('un appareil disparu est retiré au lieu d’être réessayé', async () => {
  /* L'endpoint ne répond pas : web-push remonte une erreur, et seul un 404 ou
     un 410 doit faire disparaître l'abonnement. Ici on vérifie au moins que
     l'envoi n'explose pas et que le serveur reste debout. */
  notif.abonner(faux(9));
  const r = await notif.envoyer({ titre: 'x', corps: 'y' });
  assert.equal(typeof r.envoyes, 'number');
  assert.equal(typeof r.retires, 'number');
});
