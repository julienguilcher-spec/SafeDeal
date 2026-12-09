// Charge le fichier .env s'il existe, avant tout le reste.
// Les variables déjà présentes dans l'environnement gardent la priorité : sur un hébergeur,
// c'est son tableau de bord qui fait foi, et en local c'est le fichier.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
for (const candidat of [path.join(HERE, '..', '.env'), path.join(process.cwd(), '.env')]) {
  try { process.loadEnvFile(candidat); break; } catch (_) { /* fichier absent : on passe */ }
}

// Puis les secrets enregistrés depuis l'application, qui ne remplacent jamais l'environnement.
const { appliquer } = await import('./secrets.js');
appliquer();
