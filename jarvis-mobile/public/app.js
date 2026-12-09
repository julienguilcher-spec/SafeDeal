// Application mobile : conversation, dictée, agenda. Tout passe par le serveur,
// qui détient seul la clé API, les accès au courriel et l'agenda.

const $ = (id) => document.getElementById(id);
const el = {
  gate: $('gate'), gateForm: $('gate-form'), gateCode: $('gate-code'), gateErr: $('gate-err'),
  app: $('app'), thread: $('thread'), input: $('input'), send: $('send'), mic: $('mic'), bar: $('bar'),
  who: $('who'), whoName: $('who-name'), agentsSheet: $('agents-sheet'), agentsList: $('agents-list'),
  tabChat: $('tab-chat'), tabAgenda: $('tab-agenda'), viewChat: $('view-chat'), viewAgenda: $('view-agenda'),
  agendaList: $('agenda-list'), agendaAdd: $('agenda-add'), agendaText: $('agenda-text'),
  settings: $('settings'), settingsBtn: $('settings-btn'), settingsClose: $('settings-close'),
  stBrain: $('st-brain'), stMail: $('st-mail'), stTz: $('st-tz'), stCount: $('st-count'),
  stVoice: $('st-voice'), stIcs: $('st-ics'), stIcsCopy: $('st-ics-copy'), stIcsOpen: $('st-ics-open'), stLogout: $('st-logout'),
};

const store = {
  get code() { try { return localStorage.getItem('jarvis.code') || ''; } catch (_) { return ''; } },
  set code(v) { try { v ? localStorage.setItem('jarvis.code', v) : localStorage.removeItem('jarvis.code'); } catch (_) {} },
  get voice() { try { return localStorage.getItem('jarvis.voice') !== '0'; } catch (_) { return true; } },
  set voice(v) { try { localStorage.setItem('jarvis.voice', v ? '1' : '0'); } catch (_) {} },
  get agent() { try { return localStorage.getItem('jarvis.agent') || 'jarvis'; } catch (_) { return 'jarvis'; } },
  set agent(v) { try { localStorage.setItem('jarvis.agent', v); } catch (_) {} },
};

const state = { agent: store.agent, agents: [], ecos: {}, history: [], busy: false, sante: null };

/* ---------------------------------------------------------------- réseau */
async function api(route, options = {}) {
  const res = await fetch(route, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(store.code ? { 'X-Jarvis-Code': store.code } : {}), ...(options.headers || {}) },
  });
  if (res.status === 401) { showGate('Code refusé.'); throw new Error('Code requis'); }
  const txt = await res.text();
  let data = {}; try { data = txt ? JSON.parse(txt) : {}; } catch (_) { data = { brut: txt }; }
  if (!res.ok) throw new Error(data.erreur || `Erreur ${res.status}`);
  return data;
}

/* ---------------------------------------------------------------- voix */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const voice = {
  recog: null, wanted: false, final: '', interim: '', silence: 0, resume: false, primed: false,
  synthVoice: null,
};
function pickVoice() {
  if (!('speechSynthesis' in window)) return null;
  const list = speechSynthesis.getVoices().filter((v) => /^fr/i.test(v.lang));
  return list.find((v) => /audrey|thomas|amélie|amelie|siri|premium|enhanced/i.test(v.name)) || list.find((v) => v.localService) || list[0] || null;
}
if ('speechSynthesis' in window) {
  voice.synthVoice = pickVoice();
  speechSynthesis.addEventListener('voiceschanged', () => { voice.synthVoice = pickVoice(); });
}
/* iOS n'autorise la synthèse qu'après un geste : on l'amorce au premier appui. */
function primeVoice() {
  if (voice.primed || !('speechSynthesis' in window)) return;
  voice.primed = true;
  try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } catch (_) {}
}
function speak(text) {
  if (!store.voice || !text || !('speechSynthesis' in window)) return;
  try { speechSynthesis.cancel(); } catch (_) {}
  pauseMic();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'fr-FR'; u.rate = 1.0; u.pitch = 0.95;
  if (voice.synthVoice) u.voice = voice.synthVoice;
  let done = false;
  const finish = () => { if (done) return; done = true; resumeMic(); };
  u.onend = finish; u.onerror = finish;
  setTimeout(finish, 2500 + text.length * 90);
  try { speechSynthesis.speak(u); } catch (_) { finish(); }
}
function currentDictation() { return (voice.final + ' ' + voice.interim).replace(/\s+/g, ' ').trim(); }
function micState(on) { el.mic.classList.toggle('live', on); }
function spawnRecog() {
  if (!SR) return false;
  try {
    const r = new SR();
    r.lang = 'fr-FR'; r.interimResults = true; r.continuous = true; r.maxAlternatives = 1;
    r.onresult = (ev) => {
      /* La liste des résultats est cumulative : on sépare le définitif du provisoire,
         sinon chaque bout de phrase se retrouve répété. */
      let f = '', i = '';
      for (let k = 0; k < ev.results.length; k++) {
        const res = ev.results[k]; const t = res[0] ? res[0].transcript : '';
        if (res.isFinal) f += t + ' '; else i += t + ' ';
      }
      voice.final = f.replace(/\s+/g, ' ').trim();
      voice.interim = i.replace(/\s+/g, ' ').trim();
      el.input.value = currentDictation(); updateSend();
      clearTimeout(voice.silence);
      if (voice.final && !voice.interim) voice.silence = setTimeout(submitDictation, 1200);
    };
    r.onerror = (ev) => { const c = ev && ev.error; if (c === 'no-speech' || c === 'aborted') return; stopMic(); };
    r.onend = () => { voice.recog = null; if (voice.wanted) { if (!spawnRecog()) { voice.wanted = false; micState(false); } } else micState(false); };
    voice.recog = r; r.start(); return true;
  } catch (_) { voice.recog = null; return false; }
}
function startMic() {
  if (!SR) return;
  if (voice.wanted) { submitDictation(); return; }
  try { speechSynthesis.cancel(); } catch (_) {}
  voice.final = ''; voice.interim = ''; voice.wanted = true;
  if (!spawnRecog()) { voice.wanted = false; micState(false); addMessage('bot', "La dictée n'a pas pu démarrer. Autorise le micro pour ce site.", [], true); return; }
  micState(true);
}
function stopMic() {
  clearTimeout(voice.silence);
  const r = voice.recog; voice.recog = null; voice.wanted = false;
  // On débranche avant d'arrêter : sinon stop déclenche onend qui relance, en boucle.
  if (r) { try { r.onresult = null; r.onerror = null; r.onend = null; r.stop(); } catch (_) {} }
  micState(false);
}
function submitDictation() { const t = currentDictation(); stopMic(); voice.final = ''; voice.interim = ''; if (t) sendMessage(t); }
function pauseMic() { if (voice.wanted) { voice.resume = true; stopMic(); } }
function resumeMic() { if (voice.resume) { voice.resume = false; startMic(); } }
if (!SR) { el.mic.disabled = true; el.mic.style.opacity = '.35'; }

/* ---------------------------------------------------------------- conversation */
function addMessage(who, text, actions = [], isError = false) {
  const div = document.createElement('div');
  div.className = `msg ${who === 'me' ? 'me' : 'bot'}${isError ? ' err' : ''}`;
  const label = document.createElement('span'); label.className = 'who-l';
  label.textContent = who === 'me' ? 'Toi' : currentAgentName();
  const body = document.createElement('div'); body.className = 'txt';
  if (text === null) { body.innerHTML = '<span class="dots"><i></i><i></i><i></i></span>'; div.dataset.pending = '1'; }
  else body.textContent = text;
  div.append(label, body);
  if (actions.length) {
    const acts = document.createElement('div'); acts.className = 'acts';
    actions.forEach((a) => { const c = document.createElement('span'); c.className = 'chip ok'; c.textContent = describeAction(a); acts.appendChild(c); });
    div.appendChild(acts);
  }
  el.thread.appendChild(div);
  requestAnimationFrame(() => { el.viewChat.scrollTop = el.viewChat.scrollHeight; });
  return div;
}
function describeAction(a) {
  if (a.type === 'agenda_ajout') return `Agenda : ${a.event.title}`;
  if (a.type === 'agenda_maj') return `Déplacé : ${a.event.title}`;
  if (a.type === 'agenda_suppression') return 'Événement supprimé';
  if (a.type === 'agenda_liste') return `${a.events.length} rendez-vous`;
  if (a.type === 'mail_envoye') return `Courriel à ${a.to}`;
  if (a.type === 'delegation') return `Délégué à ${agentName(a.agent)}`;
  return a.type;
}
function agentName(id) { const a = state.agents.find((x) => x.id === id); return a ? a.name : id; }
function currentAgentName() { return state.agent === 'jarvis' ? 'Jarvis' : agentName(state.agent); }
function setBusy(on) { state.busy = on; el.bar.classList.toggle('busy', on); }
function updateSend() { el.send.classList.toggle('ready', el.input.value.trim().length > 0); }

async function sendMessage(raw) {
  const text = String(raw === undefined ? el.input.value : raw).trim();
  if (!text || state.busy) return;
  primeVoice();
  el.input.value = ''; updateSend();
  addMessage('me', text);
  const pending = addMessage('bot', null);
  setBusy(true);
  try {
    const out = await api('/api/chat', { method: 'POST', body: JSON.stringify({ message: text, agent: state.agent, history: state.history.slice(-10) }) });
    pending.remove();
    const reply = out.reply || '…';
    addMessage('bot', reply, out.actions || []);
    state.history.push({ role: 'user', content: text }, { role: 'assistant', content: reply });
    if (state.history.length > 20) state.history.splice(0, state.history.length - 20);
    if (out.agenda) renderAgenda(out.agenda);
    speak(reply);
  } catch (e) {
    pending.remove();
    addMessage('bot', e.message === 'Code requis' ? 'Session expirée.' : `Je n'ai pas pu répondre : ${e.message}`, [], true);
  } finally { setBusy(false); }
}
el.send.addEventListener('click', () => sendMessage());
el.input.addEventListener('input', updateSend);
el.input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); sendMessage(); } });
el.mic.addEventListener('click', () => { primeVoice(); startMic(); });

/* ---------------------------------------------------------------- agenda */
function renderAgenda(events) {
  el.agendaList.innerHTML = '';
  if (!events || !events.length) { const p = document.createElement('p'); p.className = 'empty'; p.textContent = 'Aucun rendez-vous à venir.'; el.agendaList.appendChild(p); return; }
  const tz = (state.sante && state.sante.fuseau) || 'Europe/Paris';
  const dayFmt = new Intl.DateTimeFormat('fr-FR', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long' });
  const hp = new Intl.DateTimeFormat('fr-FR', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false });
  const hourFmt = { format: (d) => { const [h, m] = hp.format(d).split(':'); return +m ? `${+h} h ${m}` : `${+h} h`; } };
  let lastDay = '';
  events.forEach((ev) => {
    const d = new Date(ev.start);
    const day = dayFmt.format(d);
    if (day !== lastDay) { lastDay = day; const h = document.createElement('div'); h.className = 'day'; h.textContent = day; el.agendaList.appendChild(h); }
    const row = document.createElement('div'); row.className = 'ev';
    const h = document.createElement('span'); h.className = 'h'; h.textContent = hourFmt.format(d);
    const mid = document.createElement('div');
    const t = document.createElement('div'); t.className = 't'; t.textContent = ev.title; mid.appendChild(t);
    if (ev.location || ev.notes) { const s = document.createElement('div'); s.className = 'sub'; s.textContent = [ev.location, ev.notes].filter(Boolean).join(' · '); mid.appendChild(s); }
    const del = document.createElement('button'); del.className = 'del'; del.setAttribute('aria-label', `Supprimer ${ev.title}`);
    del.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    del.addEventListener('click', async () => { try { await api(`/api/agenda/${ev.id}`, { method: 'DELETE' }); loadAgenda(); } catch (e) { alert(e.message); } });
    row.append(h, mid, del); el.agendaList.appendChild(row);
  });
}
async function loadAgenda() { try { const out = await api('/api/agenda'); renderAgenda(out.events); } catch (_) {} }
el.agendaAdd.addEventListener('submit', async (e) => {
  e.preventDefault();
  const texte = el.agendaText.value.trim(); if (!texte) return;
  try { await api('/api/agenda', { method: 'POST', body: JSON.stringify({ texte }) }); el.agendaText.value = ''; loadAgenda(); }
  catch (err) { alert(err.message === 'Date manquante ou illisible' ? "Je n'ai pas compris la date. Essaie « vendredi à 14h »." : err.message); }
});

/* ---------------------------------------------------------------- onglets, agents, réglages */
function showView(which) {
  const chat = which === 'chat';
  el.viewChat.classList.toggle('on', chat); el.viewAgenda.classList.toggle('on', !chat);
  el.tabChat.classList.toggle('on', chat); el.tabAgenda.classList.toggle('on', !chat);
  el.tabChat.setAttribute('aria-selected', String(chat)); el.tabAgenda.setAttribute('aria-selected', String(!chat));
  el.bar.style.display = chat ? '' : 'none';
  if (!chat) loadAgenda();
}
el.tabChat.addEventListener('click', () => showView('chat'));
el.tabAgenda.addEventListener('click', () => showView('agenda'));

function renderAgents() {
  el.agentsList.innerHTML = '';
  const entries = [{ id: 'jarvis', name: 'Jarvis', role: 'Centrale', eco: null }, ...state.agents];
  entries.forEach((a) => {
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
      renderAgents(); showView('chat');
      addMessage('bot', a.id === 'jarvis' ? 'Jarvis à ton écoute.' : `${a.name} à ton écoute. ${a.role}.`);
    });
    el.agentsList.appendChild(li);
  });
}
el.who.addEventListener('click', () => { const open = el.agentsSheet.hidden; el.agentsSheet.hidden = !open; el.who.setAttribute('aria-expanded', String(open)); });
el.settingsBtn.addEventListener('click', async () => {
  el.settings.hidden = false;
  try { const s = await fetch('/api/sante').then((r) => r.json()); state.sante = s; el.stCount.textContent = String(s.evenements); el.stBrain.textContent = s.claude ? s.modele : 'local (sans clé)'; el.stMail.textContent = s.mail ? 'configuré' : 'non configuré'; } catch (_) {}
});
el.settingsClose.addEventListener('click', () => { el.settings.hidden = true; });
el.stVoice.checked = store.voice;
el.stVoice.addEventListener('change', () => { store.voice = el.stVoice.checked; if (!el.stVoice.checked) try { speechSynthesis.cancel(); } catch (_) {} });
el.stIcsCopy.addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(el.stIcs.value); el.stIcsCopy.textContent = 'Copié'; setTimeout(() => { el.stIcsCopy.textContent = 'Copier'; }, 1800); }
  catch (_) { el.stIcs.select(); }
});
el.stLogout.addEventListener('click', () => { store.code = ''; location.reload(); });

/* ---------------------------------------------------------------- démarrage */
function showGate(message) {
  el.gate.style.display = 'grid'; el.app.hidden = true;
  el.gateErr.textContent = message || '';
}
el.gateForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = el.gateCode.value.trim();
  el.gateErr.textContent = '';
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
    // Pas de code en mémoire : on demande d'abord, au lieu d'essuyer un refus.
    if (!store.code) { const probe = await fetch('/api/agents'); if (probe.status === 401) { showGate(''); return; } }
    state.sante = sante;
    const data = await api('/api/agents');            // échoue si le code manque
    state.agents = data.agents; state.ecos = data.ecosystemes;
    el.gate.style.display = 'none'; el.app.hidden = false;
    el.whoName.textContent = currentAgentName();
    renderAgents(); updateSend(); showView('chat');
    el.stBrain.textContent = sante.claude ? sante.modele : 'local (sans clé)';
    el.stMail.textContent = sante.mail ? 'configuré' : 'non configuré';
    el.stTz.textContent = sante.fuseau;
    el.stCount.textContent = String(sante.evenements);
    try {
      const cal = await api('/api/calendrier');
      el.stIcs.value = cal.url; el.stIcsOpen.href = cal.webcal;
    } catch (_) { el.stIcs.value = `${location.origin}/calendar.ics`; }
    if (!el.thread.children.length) addMessage('bot', sante.claude ? 'Jarvis à ton écoute.' : "Jarvis à ton écoute, en mode local : je tiens l'agenda et je répartis les tâches.");
    loadAgenda();
  } catch (e) {
    showGate(e.message === 'Code requis' ? '' : e.message);
  }
}
boot();
