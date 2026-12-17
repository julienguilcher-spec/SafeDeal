import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';

const DATA = '/tmp/claude-0/s/787363605620/scratchpad/travail-test';
fs.rmSync(DATA, { recursive: true, force: true });
process.env.JARVIS_DATA_DIR = DATA;

/* Faux service Anthropic : aucun crédit dépensé, et on inspecte la requête. */
let faux, dernier = null, mode = 'ok';
before(async () => {
  faux = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      dernier = JSON.parse(body || '{}');
      if (mode === 'erreur') { res.writeHead(500, { 'Content-Type': 'application/json' }); return res.end('{"error":{"message":"panne"}}'); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'm1', type: 'message', role: 'assistant', model: 'test', stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: 'Voici trois pistes de titres pour l’article.' }] }));
    });
  });
  await new Promise((r) => faux.listen(0, r));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${faux.address().port}`;
  process.env.ANTHROPIC_API_KEY = 'sk-ant-faux';
});
after(() => faux.close());

const travail = await import('./travail.js');
const etat = await import('./etat.js');

test('un agent au repos ne déclenche aucun appel', () => {
  dernier = null;
  assert.equal(travail.enCours().length, 0);
  assert.equal(dernier, null, 'aucune requête tant que rien n’est confié');
});

test('une tâche confiée fait travailler l’agent puis le remet en veille', async () => {
  const lance = travail.lancer('redacteur', 'Propose trois titres pour l’article sur Keats');
  assert.equal(lance.ok, true);
  assert.equal(etat.state.agents.redacteur.state, 'working', 'il se met au travail tout de suite');

  const t = await lance.promesse;
  assert.equal(t.etat, 'fini');
  assert.match(t.rendu, /trois pistes de titres/);
  assert.equal(etat.state.agents.redacteur.state, 'idle', 'il repasse en veille');
  assert.equal(etat.state.agents.redacteur.task, '');

  /* La consigne envoyée doit être celle de l’agent, pas celle de Jarvis. */
  assert.match(dernier.system, /Rédacteur|rédact/i);
  assert.equal(dernier.messages[0].content, 'Propose trois titres pour l’article sur Keats');
  assert.ok(dernier.max_tokens <= 1200, 'le rendu est plafonné');
  assert.equal(dernier.tools, undefined, 'un agent ne dispose d’aucun outil');
});

test('un échec remet aussi l’agent en veille', async () => {
  mode = 'erreur';
  const lance = travail.lancer('design', 'Fais une maquette');
  const t = await lance.promesse;
  assert.equal(t.etat, 'echec');
  assert.ok(t.erreur);
  assert.equal(etat.state.agents.design.state, 'idle', 'pas d’agent bloqué en working après une panne');
  mode = 'ok';
});

test('le nombre de tâches simultanées est borné', () => {
  const lances = [];
  for (let i = 0; i < travail.MAX_SIMULTANE + 2; i++) lances.push(travail.lancer('veille', `tâche ${i}`));
  const refusees = lances.filter((l) => !l.ok);
  assert.ok(refusees.length >= 2, 'au-delà du plafond, on refuse au lieu d’empiler');
  assert.match(refusees[0].raison, /en cours/);
  return Promise.all(lances.filter((l) => l.ok).map((l) => l.promesse));
});

test('un agent inconnu est refusé', () => {
  const l = travail.lancer('fantome', 'rien');
  assert.equal(l.ok, false);
  assert.match(l.raison, /inconnu/);
});

test('les tâches interrompues par un redémarrage ne restent pas allumées', () => {
  travail.state.travaux.push({ id: 'tx', agent: 'qa', agentNom: 'QA', tache: 'x', etat: 'en_cours', debut: new Date().toISOString(), fin: null, rendu: '', erreur: '' });
  etat.setAgent('qa', { state: 'working', task: 'x' });
  const n = travail.reprendre();
  assert.ok(n >= 1);
  assert.equal(travail.parId('tx').etat, 'interrompu');
  assert.equal(etat.state.agents.qa.state, 'idle');
});

test('un agent resté allumé sans tâche repasse quand même en veille', () => {
  /* Cas réel : une délégation d'avant ce module avait laissé deux agents en
     « working » sur le disque. Sans tâche à nettoyer, la remise à zéro était
     sautée et ils restaient allumés d'un redémarrage à l'autre. */
  travail.state.travaux.length = 0;
  etat.setAgent('veille', { state: 'working', task: 'un reste du passé' });
  assert.equal(travail.reprendre(), 0, 'aucune tâche à interrompre');
  assert.equal(etat.state.agents.veille.state, 'idle');
  assert.equal(etat.state.agents.veille.task, '');
});
