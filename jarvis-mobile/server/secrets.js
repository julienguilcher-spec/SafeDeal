// Secrets enregistrés par l'application (clé API). Stockés à part des données,
// dans le dossier persistant, et jamais renvoyés au téléphone.
import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = process.env.JARVIS_DATA_DIR || path.join(process.cwd(), 'data');
const FILE = path.join(DATA_DIR, 'secrets.json');

function lire() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch (_) { return {}; } }
function ecrire(o) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(o, null, 1), { mode: 0o600 });
  fs.renameSync(FILE + '.tmp', FILE);
  try { fs.chmodSync(FILE, 0o600); } catch (_) {}
}
/* Au démarrage : ce qui a été enregistré depuis l'application complète l'environnement,
   sans jamais écraser une variable fournie par l'hébergeur. */
function appliquer() {
  const s = lire();
  for (const [k, v] of Object.entries(s)) if (v && !process.env[k]) process.env[k] = v;
}
function enregistrer(cle, valeur) {
  const s = lire();
  if (valeur) s[cle] = valeur; else delete s[cle];
  ecrire(s);
  process.env[cle] = valeur || '';
  if (!valeur) delete process.env[cle];
}
export { appliquer, enregistrer, lire };
