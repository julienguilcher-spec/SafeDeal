// Application mobile : conversation, dictée, agenda. Tout passe par le serveur,
// qui détient seul la clé API, les accès au courriel et l'agenda.

const $ = (id) => document.getElementById(id);
const el = {
  gate: $('gate'), gateForm: $('gate-form'), gateCode: $('gate-code'), gateErr: $('gate-err'),
  app: $('app'), thread: $('thread'), input: $('input'), send: $('send'), mic: $('mic'), bar: $('bar'),
  who: $('who'), whoName: $('who-name'), agentsSheet: $('agents-sheet'), agentsList: $('agents-list'),
  tabChat: $('tab-chat'), tabAgenda: $('tab-agenda'), tabDeals: $('tab-deals'),
  viewChat: $('view-chat'), viewAgenda: $('view-agenda'), viewDeals: $('view-deals'),
  dealsResume: $('deals-resume'), dealsRelances: $('deals-relances'), dealsList: $('deals-list'),
  dealAdd: $('deal-add'), dealNom: $('deal-nom'), dealClient: $('deal-client'), dealMontant: $('deal-montant'),
  weekPrev: $('week-prev'), weekNext: $('week-next'), weekLabel: $('week-label'), weekDays: $('week-days'),
  dayList: $('day-list'), agendaAdd: $('agenda-add'), agendaText: $('agenda-text'), agendaPlace: $('agenda-place'),
  settings: $('settings'), settingsBtn: $('settings-btn'), settingsClose: $('settings-close'),
  stBrain: $('st-brain'), stMail: $('st-mail'), stTz: $('st-tz'), stCount: $('st-count'),
  stIcs: $('st-ics'), stIcsCopy: $('st-ics-copy'), stIcsOpen: $('st-ics-open'), stLogout: $('st-logout'),
  stKey: $('st-key'), stKeySave: $('st-key-save'), stKeyState: $('st-key-state'),
  stMailUser: $('st-mail-user'), stMailPass: $('st-mail-pass'), stMailSave: $('st-mail-save'), stMailState: $('st-mail-state'),
  stMailRow: $('st-mail-row'), stMailBlock: $('st-mail-block'),
  photo: $('photo'), photoFile: $('photo-file'), jointe: $('jointe'), jointeImg: $('jointe-img'), jointeOff: $('jointe-off'),
  stCourrierMot: $('st-courrier-mot'), stCourrierSave: $('st-courrier-save'), stCourrierState: $('st-courrier-state'),
  stPush: $('st-push'), stPushRow: $('st-push-row'), stPushBlock: $('st-push-block'), stPushOn: $('st-push-on'), stPushState: $('st-push-state'),
};

const store = {
  get code() { try { return localStorage.getItem('jarvis.code') || ''; } catch (_) { return ''; } },
  set code(v) { try { v ? localStorage.setItem('jarvis.code', v) : localStorage.removeItem('jarvis.code'); } catch (_) {} },
  get agent() { try { return localStorage.getItem('jarvis.agent') || 'jarvis'; } catch (_) { return 'jarvis'; } },
  set agent(v) { try { localStorage.setItem('jarvis.agent', v); } catch (_) {} },
};
const state = { agent: store.agent, agents: [], ecos: {}, history: [], busy: false, sante: null, events: [], jour: null, semaine: null };

/* ---------------------------------------------------------------- réseau */
async function api(route, options = {}) {
  const res = await fetch(route, { ...options, headers: { 'Content-Type': 'application/json', ...(store.code ? { 'X-Jarvis-Code': store.code } : {}), ...(options.headers || {}) } });
  if (res.status === 401) { showGate('Code refusé.'); throw new Error('Code requis'); }
  const txt = await res.text();
  let data = {}; try { data = txt ? JSON.parse(txt) : {}; } catch (_) { data = { brut: txt }; }
  if (!res.ok) throw new Error(data.erreur || `Erreur ${res.status}`);
  return data;
}

/* ---------------------------------------------------------------- dates */
const TZ = () => (state.sante && state.sante.fuseau) || 'Europe/Paris';
const fmtJour = (d, o) => new Intl.DateTimeFormat('fr-FR', { timeZone: TZ(), ...o }).format(d);
function heureDe(d) {
  const p = new Intl.DateTimeFormat('fr-FR', { timeZone: TZ(), hour: '2-digit', minute: '2-digit', hour12: false }).format(d).split(':');
  return +p[1] ? `${+p[0]} h ${p[1]}` : `${+p[0]} h`;
}
/* Clé « année-mois-jour » dans le fuseau de l'agenda, pour regrouper sans se tromper de jour. */
function cleJour(d) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: TZ(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  return p;
}
const jourPlus = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return cleJour(d); };
function debutSemaine(iso) {
  const d = new Date(iso + 'T12:00:00Z');
  const jour = (d.getUTCDay() + 6) % 7;          // lundi = 0
  d.setUTCDate(d.getUTCDate() - jour);
  return cleJour(d);
}

/* ---------------------------------------------------------------- dictée */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const dictee = { recog: null, actif: false, final: '', interim: '', silence: 0, rienEntendu: 0, bulle: null };

const ERREURS = {
  'not-allowed': "Le micro est refusé pour ce site. Ouvre Réglages, Safari, Microphone, et autorise cette adresse.",
  'service-not-allowed': "La dictée est désactivée sur l'appareil. Ouvre Réglages, Général, Clavier, et active Dictée.",
  network: "La dictée a besoin d'une connexion : elle passe par les serveurs d'Apple.",
  'audio-capture': "Aucun micro accessible.",
};
function micEtat(on) { el.mic.classList.toggle('live', on); dictee.actif = on; }

function texteDicte() { return (dictee.final + ' ' + dictee.interim).replace(/\s+/g, ' ').trim(); }
function montrerDictee() {
  const t = texteDicte();
  el.input.value = t; majEnvoi();
  // On montre aussi ce qui est entendu dans le fil : sans cela, on ne sait pas si le micro prend.
  if (!dictee.bulle) { dictee.bulle = ajouterMessage('me', t || '…'); dictee.bulle.dataset.dictee = '1'; }
  else dictee.bulle.querySelector('.txt').textContent = t || '…';
  versLeBas();
}
function retirerBulleDictee() { if (dictee.bulle) { dictee.bulle.remove(); dictee.bulle = null; } }

function creerRecog() {
  const r = new SR();
  r.lang = 'fr-FR';
  r.interimResults = true;
  // Sur iPhone, le mode continu empêche souvent la reconnaissance de démarrer.
  r.continuous = !IOS;
  r.maxAlternatives = 1;
  r.onresult = (ev) => {
    let f = '', i = '';
    for (let k = 0; k < ev.results.length; k++) {
      const res = ev.results[k]; const t = res[0] ? res[0].transcript : '';
      if (res.isFinal) f += t + ' '; else i += t + ' ';
    }
    dictee.final = f.replace(/\s+/g, ' ').trim();
    dictee.interim = i.replace(/\s+/g, ' ').trim();
    clearTimeout(dictee.rienEntendu);
    montrerDictee();
    clearTimeout(dictee.silence);
    if (dictee.final && !dictee.interim) dictee.silence = setTimeout(validerDictee, 1100);
  };
  r.onerror = (ev) => {
    const code = ev && ev.error;
    if (code === 'no-speech' || code === 'aborted') return;      // le moteur repart seul
    arreterDictee();
    ajouterMessage('bot', ERREURS[code] || `La dictée s'est arrêtée (${code || 'raison inconnue'}).`, [], 'info');
  };
  r.onend = () => {
    dictee.recog = null;
    if (!dictee.actif) return;
    if (texteDicte()) { validerDictee(); return; }                 // iPhone : fin de phrase = fin du moteur
    if (!creerEtDemarrer()) { micEtat(false); retirerBulleDictee(); }
  };
  return r;
}
function creerEtDemarrer() {
  try { const r = creerRecog(); dictee.recog = r; r.start(); return true; } catch (_) { dictee.recog = null; return false; }
}
function demarrerDictee() {
  if (!SR) return;
  if (dictee.actif) { validerDictee(); return; }
  dictee.final = ''; dictee.interim = '';
  micEtat(true);
  if (!creerEtDemarrer()) { micEtat(false); ajouterMessage('bot', "La dictée n'a pas pu démarrer sur cet appareil.", [], 'info'); return; }
  montrerDictee();
  // Si rien n'arrive au bout de six secondes, on le dit plutôt que de laisser tourner dans le vide.
  dictee.rienEntendu = setTimeout(() => {
    if (dictee.actif && !texteDicte()) ajouterMessage('bot', "Je n'entends rien. Vérifie que le micro est autorisé pour ce site, et parle un peu plus fort.", [], 'info');
  }, 6000);
}
function arreterDictee() {
  clearTimeout(dictee.silence); clearTimeout(dictee.rienEntendu);
  const r = dictee.recog; dictee.recog = null; micEtat(false);
  // On débranche avant d'arrêter : sinon l'arrêt relance le moteur, en boucle.
  if (r) { try { r.onresult = null; r.onerror = null; r.onend = null; r.stop(); } catch (_) {} }
}
function validerDictee() {
  const t = texteDicte();
  arreterDictee(); retirerBulleDictee();
  dictee.final = ''; dictee.interim = '';
  if (t) envoyer(t);
}
if (!SR) { el.mic.disabled = true; el.mic.style.opacity = '.35'; el.mic.title = 'Dictée indisponible dans ce navigateur'; }
el.mic.addEventListener('click', demarrerDictee);

/* ---------------------------------------------------------------- fil */
function versLeBas() { requestAnimationFrame(() => { el.viewChat.scrollTop = el.viewChat.scrollHeight; }); }
function ajouterMessage(qui, texte, actions = [], variante = '', apercu = null) {
  const div = document.createElement('div');
  div.className = `msg ${qui === 'me' ? 'me' : 'bot'}${variante ? ' ' + variante : ''}`;
  const label = document.createElement('span'); label.className = 'who-l';
  label.textContent = qui === 'me' ? 'Toi' : nomAgentCourant();
  const corps = document.createElement('div'); corps.className = 'txt';
  if (texte === null) corps.innerHTML = '<span class="dots"><i></i><i></i><i></i></span>';
  else corps.textContent = texte;
  div.append(label, corps);
  if (apercu) { const v = document.createElement('img'); v.className = 'msg-img'; v.src = apercu; v.alt = 'Image envoyée'; div.appendChild(v); }
  if (actions.length) {
    const acts = document.createElement('div'); acts.className = 'acts';
    actions.forEach((a) => { const c = document.createElement('span'); c.className = 'chip ok'; c.textContent = decrireAction(a); acts.appendChild(c); });
    div.appendChild(acts);
  }
  el.thread.appendChild(div); versLeBas();
  return div;
}
function decrireAction(a) {
  if (a.type === 'agenda_ajout') return `Agenda : ${a.event.title}`;
  if (a.type === 'agenda_maj') return `Déplacé : ${a.event.title}`;
  if (a.type === 'agenda_suppression') return 'Événement supprimé';
  if (a.type === 'agenda_liste') return `${a.events.length} rendez-vous`;
  if (a.type === 'mail_envoye') return `Courriel à ${a.to}`;
  if (a.type === 'delegation') return `Délégué à ${nomAgent(a.agent)}`;
  return a.type;
}
const nomAgent = (id) => { const a = state.agents.find((x) => x.id === id); return a ? a.name : id; };
const nomAgentCourant = () => (state.agent === 'jarvis' ? 'Jarvis' : nomAgent(state.agent));
function occupe(on) { state.busy = on; el.bar.classList.toggle('busy', on); }
function majEnvoi() { el.send.classList.toggle('ready', el.input.value.trim().length > 0 || !!imageJointe); }

/* Bulle d'attente qui montre, ligne à ligne, ce que Jarvis est en train de faire. */
function bulleEnCours() {
  const div = ajouterMessage('bot', null);
  const etapes = document.createElement('div'); etapes.className = 'etapes';
  div.appendChild(etapes);
  let courante = null;
  return {
    div,
    etape(texte) {
      if (courante) courante.classList.remove('en-cours');
      const l = document.createElement('div'); l.className = 'etape en-cours';
      l.innerHTML = '<i></i>'; l.append(document.createTextNode(texte));
      etapes.appendChild(l); courante = l; versLeBas();
    },
    terminer(texte, actions) {
      div.querySelector('.txt').textContent = texte;
      etapes.remove();
      if (actions && actions.length) {
        const acts = document.createElement('div'); acts.className = 'acts';
        actions.forEach((a) => { const c = document.createElement('span'); c.className = 'chip ok'; c.textContent = decrireAction(a); acts.appendChild(c); });
        div.appendChild(acts);
      }
      versLeBas();
    },
    echec(texte) { div.classList.add('err'); div.querySelector('.txt').textContent = texte; etapes.remove(); },
  };
}

/* ------------------------------------------------------- image jointe
   L'image est réduite dans le navigateur avant l'envoi : une photo d'iPhone
   pèse plusieurs mégaoctets, ce qui coûte en réseau comme en jetons. */
const IMG_COTE_MAX = 1400;
let imageJointe = null;

function reduireImage(fichier) {
  return new Promise((resolve, reject) => {
    const lecteur = new FileReader();
    lecteur.onerror = () => reject(new Error('Lecture impossible'));
    lecteur.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Image illisible'));
      img.onload = () => {
        const facteur = Math.min(1, IMG_COTE_MAX / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * facteur);
        c.height = Math.round(img.height * facteur);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        const url = c.toDataURL('image/jpeg', 0.82);
        resolve({ type: 'image/jpeg', donnees: url.split(',')[1], apercu: url });
      };
      img.src = lecteur.result;
    };
    lecteur.readAsDataURL(fichier);
  });
}

function montrerJointe(img) {
  imageJointe = img;
  el.jointe.hidden = !img;
  if (img) el.jointeImg.src = img.apercu;
  majEnvoi();
}
el.photo.addEventListener('click', () => el.photoFile.click());
el.jointeOff.addEventListener('click', () => { montrerJointe(null); el.photoFile.value = ''; });
el.photoFile.addEventListener('change', async () => {
  const f = el.photoFile.files && el.photoFile.files[0];
  if (!f) return;
  try { montrerJointe(await reduireImage(f)); }
  catch (e) { ajouterMessage('bot', `Image refusée : ${e.message}`); }
});

async function envoyer(brut) {
  const texte = String(brut === undefined ? el.input.value : brut).trim();
  if ((!texte && !imageJointe) || state.busy) return;
  const image = imageJointe;
  el.input.value = ''; montrerJointe(null); el.photoFile.value = ''; majEnvoi(); retirerBulleDictee();
  ajouterMessage('me', texte || '(image)', [], '', image ? image.apercu : null);
  const bulle = bulleEnCours();
  occupe(true);
  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(store.code ? { 'X-Jarvis-Code': store.code } : {}) },
      body: JSON.stringify({ message: texte, agent: state.agent, history: state.history.slice(-10), flux: true, ...(image ? { image: { type: image.type, donnees: image.donnees } } : {}) }),
    });
    if (res.status === 401) { showGate('Code refusé.'); bulle.echec('Session expirée.'); return; }
    if (!res.body) throw new Error('Flux indisponible');
    const lecteur = res.body.getReader(); const dec = new TextDecoder();
    let tampon = '', fin = null;
    for (;;) {
      const { done, value } = await lecteur.read();
      if (done) break;
      tampon += dec.decode(value, { stream: true });
      const blocs = tampon.split('\n\n'); tampon = blocs.pop() || '';
      for (const bloc of blocs) {
        const ligne = bloc.split('\n').find((l) => l.startsWith('data: '));
        if (!ligne) continue;
        let o; try { o = JSON.parse(ligne.slice(6)); } catch (_) { continue; }
        if (o.etape) bulle.etape(o.etape.texte);
        if (o.erreur) throw new Error(o.erreur);
        if (o.fin) fin = o.fin;
      }
    }
    if (!fin) throw new Error('Réponse interrompue');
    bulle.terminer(fin.reply || '…', fin.actions || []);
    state.history.push({ role: 'user', content: texte }, { role: 'assistant', content: fin.reply || '' });
    if (state.history.length > 20) state.history.splice(0, state.history.length - 20);
    if (fin.agenda) { state.events = fin.agenda; dessinerSemaine(); }
  } catch (e) {
    bulle.echec(`Je n'ai pas pu répondre : ${e.message}`);
  } finally { occupe(false); }
}
el.send.addEventListener('click', () => envoyer());
el.input.addEventListener('input', majEnvoi);
el.input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); envoyer(); } });

/* ---------------------------------------------------------------- agenda, vue semaine */
function dessinerSemaine() {
  const aujourd = cleJour(new Date());
  if (!state.jour) state.jour = aujourd;
  if (!state.semaine) state.semaine = debutSemaine(state.jour);

  const jours = Array.from({ length: 7 }, (_, i) => jourPlus(state.semaine, i));
  const parJour = {};
  state.events.forEach((ev) => { const k = cleJour(new Date(ev.start)); (parJour[k] = parJour[k] || []).push(ev); });

  const d0 = new Date(jours[0] + 'T12:00:00Z'), d6 = new Date(jours[6] + 'T12:00:00Z');
  const memeMois = fmtJour(d0, { month: 'long' }) === fmtJour(d6, { month: 'long' });
  el.weekLabel.textContent = memeMois
    ? `${fmtJour(d0, { day: 'numeric' })} – ${fmtJour(d6, { day: 'numeric', month: 'long' })}`
    : `${fmtJour(d0, { day: 'numeric', month: 'short' })} – ${fmtJour(d6, { day: 'numeric', month: 'short' })}`;

  el.weekDays.innerHTML = '';
  jours.forEach((k) => {
    const d = new Date(k + 'T12:00:00Z');
    const b = document.createElement('button');
    b.className = 'wd' + (k === state.jour ? ' sel' : '') + (k === aujourd ? ' today' : '') + ((parJour[k] || []).length ? ' has' : '');
    b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(k === state.jour));
    b.innerHTML = `<span class="l">${fmtJour(d, { weekday: 'narrow' })}</span><span class="n">${fmtJour(d, { day: 'numeric' })}</span><span class="p"></span>`;
    b.addEventListener('click', () => { state.jour = k; dessinerSemaine(); });
    el.weekDays.appendChild(b);
  });

  const liste = (parJour[state.jour] || []).sort((a, b) => new Date(a.start) - new Date(b.start));
  el.dayList.innerHTML = '';
  if (!liste.length) {
    const p = document.createElement('p'); p.className = 'empty';
    const d = new Date(state.jour + 'T12:00:00Z');
    p.textContent = `Rien le ${fmtJour(d, { weekday: 'long', day: 'numeric', month: 'long' })}.`;
    el.dayList.appendChild(p);
    return;
  }
  liste.forEach((ev) => {
    const row = document.createElement('div'); row.className = 'ev';
    const h = document.createElement('span'); h.className = 'h'; h.textContent = heureDe(new Date(ev.start));
    const mid = document.createElement('div');
    const t = document.createElement('div'); t.className = 't'; t.textContent = ev.title; mid.appendChild(t);
    if (ev.location || ev.notes) {
      const s = document.createElement('div'); s.className = 'sub';
      if (ev.location) s.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 21s7-6 7-11a7 7 0 1 0-14 0c0 5 7 11 7 11z"/><circle cx="12" cy="10" r="2.5"/></svg>';
      s.append(document.createTextNode([ev.location, ev.notes].filter(Boolean).join(' · ')));
      mid.appendChild(s);
    }
    const del = document.createElement('button'); del.className = 'del'; del.setAttribute('aria-label', `Supprimer ${ev.title}`);
    del.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    del.addEventListener('click', async () => { try { await api(`/api/agenda/${ev.id}`, { method: 'DELETE' }); chargerAgenda(); } catch (e) { ajouterMessage('bot', e.message, [], 'info'); } });
    row.append(h, mid, del); el.dayList.appendChild(row);
  });
}
async function chargerAgenda() {
  try { const out = await api('/api/agenda?tous=1'); state.events = out.events; dessinerSemaine(); } catch (_) {}
}
el.weekPrev.addEventListener('click', () => { state.semaine = jourPlus(state.semaine, -7); state.jour = state.semaine; dessinerSemaine(); });
el.weekNext.addEventListener('click', () => { state.semaine = jourPlus(state.semaine, 7); state.jour = state.semaine; dessinerSemaine(); });
el.weekLabel.addEventListener('click', () => { state.jour = cleJour(new Date()); state.semaine = debutSemaine(state.jour); dessinerSemaine(); });

el.agendaAdd.addEventListener('submit', async (e) => {
  e.preventDefault();
  const texte = el.agendaText.value.trim(); if (!texte) return;
  const lieu = el.agendaPlace.value.trim();
  // Le jour choisi sert de date quand la phrase n'en donne pas.
  const d = new Date(state.jour + 'T12:00:00Z');
  const indice = fmtJour(d, { day: 'numeric', month: 'numeric' });
  const phrase = /\b(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|demain|après-demain|aujourd|\d{1,2}[\/-]\d{1,2}|janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre)/i.test(texte)
    ? texte : `${texte} le ${indice}`;
  try {
    await api('/api/agenda', { method: 'POST', body: JSON.stringify({ texte: phrase, lieu }) });
    el.agendaText.value = ''; el.agendaPlace.value = '';
    chargerAgenda();
  } catch (err) {
    ajouterMessage('bot', err.message === 'Date manquante ou illisible' ? "Je n'ai pas compris l'heure. Essaie « déjeuner à 13h »." : err.message, [], 'info');
  }
});

/* ---------------------------------------------------------------- onglets, agents, réglages */
const VUES = [
  { nom: 'chat', vue: 'viewChat', tab: 'tabChat' },
  { nom: 'agenda', vue: 'viewAgenda', tab: 'tabAgenda' },
  { nom: 'deals', vue: 'viewDeals', tab: 'tabDeals' },
];
function montrerVue(quoi) {
  for (const v of VUES) {
    const actif = v.nom === quoi;
    el[v.vue].classList.toggle('on', actif);
    el[v.tab].classList.toggle('on', actif);
    el[v.tab].setAttribute('aria-selected', String(actif));
  }
  /* La barre de saisie n'a de sens que dans la conversation. */
  el.bar.style.display = quoi === 'chat' ? '' : 'none';
  if (quoi === 'agenda') chargerAgenda();
  else if (quoi === 'deals') chargerDeals();
  else versLeBas();
}
el.tabChat.addEventListener('click', () => montrerVue('chat'));
el.tabAgenda.addEventListener('click', () => montrerVue('agenda'));
el.tabDeals.addEventListener('click', () => montrerVue('deals'));

/* ---------------------------------------------------------------- deals */
const euros = (n) => `${(Number(n) || 0).toLocaleString('fr-FR', { maximumFractionDigits: 0 })} €`;
const ETAPES_ORDRE = ['piste', 'contact', 'proposition', 'negociation', 'gagne', 'perdu'];
let etapesLabel = {};

async function chargerDeals() {
  try {
    const d = await api('/api/deals');
    etapesLabel = d.etapes || {};
    dessinerDeals(d);
  } catch (e) { el.dealsList.textContent = e.message; }
}

function dessinerDeals(d) {
  const t = d.totaux || {};
  el.dealsResume.innerHTML = '';
  const chiffres = document.createElement('div');
  chiffres.className = 'chiffres';
  for (const [k, v] of [['En jeu', t.ouvert], ['Signé', t.gagne], ['Ouverts', t.ouverts]]) {
    const c = document.createElement('div');
    const n = document.createElement('span'); n.className = 'n';
    n.textContent = k === 'Ouverts' ? String(v || 0) : euros(v);
    const l = document.createElement('span'); l.className = 'l'; l.textContent = k;
    c.append(n, l); chiffres.appendChild(c);
  }
  el.dealsResume.appendChild(chiffres);

  el.dealsRelances.innerHTML = '';
  if (d.relances && d.relances.length) {
    const box = document.createElement('div'); box.className = 'relances';
    const titre = document.createElement('span'); titre.className = 'k'; titre.textContent = 'À relancer';
    box.appendChild(titre);
    for (const r of d.relances) {
      const li = document.createElement('div'); li.className = 'relance';
      li.textContent = `${r.nom}${r.client ? ` (${r.client})` : ''} — ${r.depuis} jours sans nouvelles`;
      box.appendChild(li);
    }
    el.dealsRelances.appendChild(box);
  }

  el.dealsList.innerHTML = '';
  if (!d.deals.length) { el.dealsList.innerHTML = '<p class="vide">Aucun deal suivi. Dis-le à Jarvis ou ajoute-le ci-dessous.</p>'; return; }
  for (const deal of d.deals) el.dealsList.appendChild(carteDeal(deal));
}

function carteDeal(deal) {
  const c = document.createElement('article');
  c.className = `deal e-${deal.etape}`;
  const haut = document.createElement('div'); haut.className = 'deal-haut';
  const nom = document.createElement('span'); nom.className = 'deal-nom'; nom.textContent = deal.nom;
  const mt = document.createElement('span'); mt.className = 'deal-montant'; mt.textContent = deal.montant ? euros(deal.montant) : '';
  haut.append(nom, mt);

  const bas = document.createElement('div'); bas.className = 'deal-bas';
  const cl = document.createElement('span'); cl.textContent = deal.client || '';
  const sel = document.createElement('select'); sel.className = 'deal-etape'; sel.setAttribute('aria-label', 'Étape');
  for (const e of ETAPES_ORDRE) {
    const o = document.createElement('option');
    o.value = e; o.textContent = etapesLabel[e] || e; o.selected = e === deal.etape;
    sel.appendChild(o);
  }
  sel.addEventListener('change', async () => {
    sel.disabled = true;
    try { await api(`/api/deals/${deal.id}`, { method: 'PATCH', body: JSON.stringify({ etape: sel.value }) }); await chargerDeals(); }
    catch (e) { sel.disabled = false; }
  });
  bas.append(cl, sel);
  c.append(haut, bas);

  if (deal.prochaine_action) {
    const pa = document.createElement('div'); pa.className = 'deal-action';
    pa.textContent = `À faire : ${deal.prochaine_action}`;
    c.appendChild(pa);
  }
  return c;
}

el.dealAdd.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const nom = el.dealNom.value.trim();
  if (!nom) return;
  try {
    await api('/api/deals', { method: 'POST', body: JSON.stringify({ nom, client: el.dealClient.value.trim(), montant: Number(el.dealMontant.value) || 0 }) });
    el.dealNom.value = ''; el.dealClient.value = ''; el.dealMontant.value = '';
    await chargerDeals();
  } catch (e) { el.dealsList.textContent = e.message; }
});

function dessinerAgents() {
  el.agentsList.innerHTML = '';
  const entrees = [{ id: 'jarvis', name: 'Jarvis', role: 'Centrale', eco: null }, ...state.agents];
  entrees.forEach((a) => {
    const li = document.createElement('li'); li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', String(a.id === state.agent));
    const dot = document.createElement('span'); dot.className = 'dot';
    dot.style.background = a.eco && state.ecos[a.eco] ? state.ecos[a.eco].color : '#9ad9ea';
    const n = document.createElement('span'); n.className = 'n'; n.textContent = a.name;
    const r = document.createElement('span'); r.className = 'r'; r.textContent = a.role || '';
    li.append(dot, n, r);
    li.addEventListener('click', () => {
      state.agent = a.id; store.agent = a.id; el.whoName.textContent = a.name;
      state.history = []; el.agentsSheet.hidden = true; el.who.setAttribute('aria-expanded', 'false');
      dessinerAgents(); montrerVue('chat');
      ajouterMessage('bot', a.id === 'jarvis' ? 'Jarvis à ton écoute.' : `${a.name} à ton écoute. ${a.role}.`);
    });
    el.agentsList.appendChild(li);
  });
}
el.who.addEventListener('click', () => { const ouvrir = el.agentsSheet.hidden; el.agentsSheet.hidden = !ouvrir; el.who.setAttribute('aria-expanded', String(ouvrir)); });
el.settingsBtn.addEventListener('click', async () => {
  el.settings.hidden = false;
  try { const s = await fetch('/api/sante').then((r) => r.json()); state.sante = s; majReglages(s); } catch (_) {}
  /* L'adresse d'envoi ne circule que sur une route protégée par le code. */
  majPush();
  try {
    const m = await api('/api/mail/config');
    if (m.adresse) el.stMailUser.value = m.adresse;
    el.stMailState.textContent = m.mail ? `Connecté par ${m.serveur}` : '';
  } catch (_) {}
  etatCourrier();
});
el.settingsClose.addEventListener('click', () => { el.settings.hidden = true; });
function majReglages(s) {
  el.stBrain.textContent = s.claude ? s.modele : 'local (sans clé)';
  el.stMail.textContent = s.mail ? 'configuré' : 'à régler';
  el.stMailRow.classList.toggle('todo', !s.mail);
  el.stTz.textContent = s.fuseau;
  el.stCount.textContent = String(s.evenements);
  el.stKeyState.textContent = s.claude ? 'Clé enregistrée' : '';
}
el.stKeySave.addEventListener('click', async () => {
  const cle = el.stKey.value.trim();
  if (!cle) { el.stKeyState.textContent = "Colle d'abord la clé."; return; }
  el.stKeyState.textContent = 'Vérification…';
  try {
    const out = await api('/api/cle', { method: 'POST', body: JSON.stringify({ cle }) });
    el.stKey.value = '';
    el.stKeyState.textContent = out.claude ? `Connecté à ${out.modele}` : 'Clé refusée';
    const s = await fetch('/api/sante').then((r) => r.json()); state.sante = s; majReglages(s);
  } catch (e) { el.stKeyState.textContent = e.message; }
});
/* La ligne « Courriel » mène au bloc de réglage : c'est là qu'on la cherche. */
el.stMailRow.addEventListener('click', () => {
  el.stMailBlock.scrollIntoView({ behavior: 'smooth', block: 'center' });
  setTimeout(() => el.stMailUser.focus({ preventScroll: true }), 320);
});
/* ------------------------------------------------------- notifications
   Sur iPhone, Safari ne les propose que si l'application a été ajoutée à
   l'écran d'accueil : il faut le dire, sinon le bouton semble cassé. */
const SUR_IPHONE = /iPad|iPhone|iPod/.test(navigator.userAgent);
const INSTALLEE = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

function versOctets(base64url) {
  const b64 = (base64url + '='.repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const brut = atob(b64);
  return Uint8Array.from(brut, (c) => c.charCodeAt(0));
}

async function etatPush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    return { possible: false, texte: SUR_IPHONE && !INSTALLEE ? "ajoute d'abord l'app à l'écran d'accueil" : 'non gérées par ce navigateur' };
  }
  if (Notification.permission === 'denied') return { possible: false, texte: 'refusées dans les réglages du téléphone' };
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg && (await reg.pushManager.getSubscription());
    return { possible: true, abonne: !!sub, texte: sub ? 'actives' : 'à activer' };
  } catch (_) { return { possible: true, abonne: false, texte: 'à activer' }; }
}

async function majPush() {
  const e = await etatPush();
  el.stPush.textContent = e.texte;
  el.stPushRow.classList.toggle('todo', !e.abonne);
  el.stPushOn.textContent = e.abonne ? 'Tester' : 'Activer';
  el.stPushOn.disabled = !e.possible;
  el.stPushState.textContent = e.possible ? '' : e.texte;
}

async function activerPush() {
  el.stPushOn.disabled = true;
  el.stPushState.textContent = 'Demande en cours…';
  try {
    const reg = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { el.stPushState.textContent = 'Refusé sur le téléphone.'; return; }
      const { cle } = await api('/api/push/cle');
      if (!cle) { el.stPushState.textContent = 'Le serveur n’a pas de clé.'; return; }
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: versOctets(cle) });
      await api('/api/push/abonner', { method: 'POST', body: JSON.stringify({ abonnement: sub.toJSON() }) });
    }
    const r = await api('/api/push/essai', { method: 'POST' });
    el.stPushState.textContent = r.envoyes ? 'Envoyée, regarde ton écran.' : 'Aucun appareil joignable.';
  } catch (e) { el.stPushState.textContent = e.message; }
  finally { el.stPushOn.disabled = false; majPush(); }
}
el.stPushOn.addEventListener('click', activerPush);
el.stPushRow.addEventListener('click', () => {
  el.stPushBlock.scrollIntoView({ behavior: 'smooth', block: 'center' });
});

el.stMailSave.addEventListener('click', async () => {
  const adresse = el.stMailUser.value.trim();
  const motdepasse = el.stMailPass.value;
  if (!adresse) { el.stMailState.textContent = "Écris d'abord ton adresse."; return; }
  if (!motdepasse) { el.stMailState.textContent = "Colle le mot de passe d'application."; return; }
  el.stMailSave.disabled = true;
  el.stMailState.textContent = 'Connexion au serveur d\u2019envoi\u2026';
  try {
    const out = await api('/api/mail/config', { method: 'POST', body: JSON.stringify({ adresse, motdepasse }) });
    el.stMailPass.value = '';
    el.stMailState.textContent = `Connecté par ${out.serveur}`;
    const s = await fetch('/api/sante').then((r) => r.json()); state.sante = s; majReglages(s);
  } catch (e) { el.stMailState.textContent = e.message; }
  finally { el.stMailSave.disabled = false; }
});

/* ------------------------------------------------- parler à Jarvis par mail
   L'expéditeur d'un courriel se falsifie : le mot de passage dans l'objet est
   donc la seule barrière réelle, et sans lui la fonction reste éteinte. */
async function etatCourrier() {
  try {
    const c = await api('/api/courrier');
    el.stCourrierState.textContent = c.actif
      ? `Actif${c.hote ? ` via ${c.hote}` : ''}. Mets le mot dans l\u2019objet de tes mails.`
      : (c.mot ? "Mot enregistré, mais l'envoi de courriel n'est pas réglé." : '');
    el.stCourrierSave.textContent = c.mot ? 'Changer' : 'Activer';
  } catch (_) {}
}
el.stCourrierSave.addEventListener('click', async () => {
  const mot = el.stCourrierMot.value.trim();
  el.stCourrierSave.disabled = true;
  el.stCourrierState.textContent = 'Enregistrement\u2026';
  try {
    await api('/api/courrier', { method: 'POST', body: JSON.stringify({ mot }) });
    el.stCourrierMot.value = '';
    await etatCourrier();
  } catch (e) { el.stCourrierState.textContent = e.message; }
  finally { el.stCourrierSave.disabled = false; }
});

el.stIcsCopy.addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(el.stIcs.value); el.stIcsCopy.textContent = 'Copié'; setTimeout(() => { el.stIcsCopy.textContent = 'Copier'; }, 1800); }
  catch (_) { el.stIcs.select(); }
});
el.stLogout.addEventListener('click', () => { store.code = ''; location.reload(); });

/* ---------------------------------------------------------------- démarrage */
function showGate(message) { el.gate.style.display = 'grid'; el.app.hidden = true; el.gateErr.textContent = message || ''; }
el.gateForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = el.gateCode.value.trim(); el.gateErr.textContent = '';
  try {
    const res = await fetch('/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
    if (!res.ok) { el.gateErr.textContent = 'Code incorrect.'; return; }
    store.code = code; el.gateCode.value = '';
    await boot();
  } catch (_) { el.gateErr.textContent = 'Serveur injoignable.'; }
});

async function boot() {
  try {
    const sante = await fetch('/api/sante').then((r) => r.json());
    state.sante = sante;
    if (!store.code) { const essai = await fetch('/api/agents'); if (essai.status === 401) { showGate(''); return; } }
    const data = await api('/api/agents');
    state.agents = data.agents; state.ecos = data.ecosystemes;
    el.gate.style.display = 'none'; el.app.hidden = false;
    el.whoName.textContent = nomAgentCourant();
    dessinerAgents(); majEnvoi(); montrerVue('chat'); majReglages(sante);
    try { const cal = await api('/api/calendrier'); el.stIcs.value = cal.url; el.stIcsOpen.href = cal.webcal; }
    catch (_) { el.stIcs.value = `${location.origin}/calendar.ics`; }
    if (!el.thread.children.length) {
      ajouterMessage('bot', sante.claude ? 'Jarvis à ton écoute.' : "Jarvis à ton écoute, en mode local : je tiens l'agenda et je répartis les tâches. Ajoute une clé API dans les réglages pour une vraie conversation.");
    }
    chargerAgenda();
  } catch (e) { showGate(e.message === 'Code requis' ? '' : e.message); }
}
boot();
