// Dictée et synthèse vocale : une seule source de vérité, sans répétition ni retour de boucle.

const SR = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
const supported = !!SR;

/* -------------------------------------------------------------- synthèse vocale */
const speech = { voice: null, current: null, queue: [], onStart: null, onEnd: null };

function pickVoice() {
  if (!('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  const fr = voices.filter((v) => /^fr/i.test(v.lang));
  return fr.find((v) => /audrey|thomas|amélie|amelie|premium|enhanced|siri/i.test(v.name))
    || fr.find((v) => v.localService) || fr[0] || null;
}
if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
  speech.voice = pickVoice();
  // Les voix arrivent de façon asynchrone : sans cette attente, la première phrase sort dans la mauvaise langue.
  window.speechSynthesis.addEventListener('voiceschanged', () => { speech.voice = pickVoice(); });
}

function cancelSpeech() {
  speech.queue.length = 0;
  if (!('speechSynthesis' in window)) return;
  try { window.speechSynthesis.cancel(); } catch (_) {}
  if (speech.current) { speech.current = null; if (speech.onEnd) speech.onEnd(); }
}

/* Une phrase à la fois : deux `speak` rapprochés se superposaient et donnaient l'impression
   que Jarvis répétait. On met en file et on enchaîne. */
function speak(text, opts = {}) {
  const t = String(text || '').trim();
  if (!t) return;
  if (!('speechSynthesis' in window)) { if (opts.onEnd) opts.onEnd(); return; }
  speech.queue.push({ text: t, onEnd: opts.onEnd });
  if (!speech.current) drainSpeech();
}
function drainSpeech() {
  const next = speech.queue.shift();
  if (!next) { if (speech.onEnd) speech.onEnd(); return; }
  let settled = false; let guard = 0;
  const finish = () => {
    if (settled) return; settled = true;
    clearTimeout(guard);
    speech.current = null;
    if (next.onEnd) next.onEnd();
    drainSpeech();
  };
  try {
    const ut = new SpeechSynthesisUtterance(next.text);
    ut.lang = 'fr-FR'; ut.rate = 1.0; ut.pitch = 0.95;
    if (speech.voice) ut.voice = speech.voice;
    ut.onend = finish; ut.onerror = finish;
    speech.current = ut;
    if (speech.onStart) speech.onStart();
    window.speechSynthesis.speak(ut);
    // Chrome laisse parfois une phrase sans `onend` : garde-fou proportionnel à la longueur.
    guard = setTimeout(finish, 2500 + next.text.length * 90);
  } catch (_) { finish(); }
}
const isSpeaking = () => !!speech.current;

/* -------------------------------------------------------------- dictée */
const L = {
  recog: null,          // instance en cours
  wanted: false,        // l'utilisateur veut écouter
  finalText: '', interimText: '',
  onText: null, onFinal: null, onState: null,
  silenceTimer: 0, resumeAfterSpeaking: false,
};

function currentText() { return (L.finalText + ' ' + L.interimText).replace(/\s+/g, ' ').trim(); }

function handleResult(ev) {
  /* `ev.results` est cumulatif : il contient aussi les segments déjà finalisés.
     Les concaténer à chaque événement produisait « bonjourbonjour jarvisbonjour jarvis ».
     On reconstruit donc le texte en séparant une fois pour toutes final et provisoire. */
  let final = '', interim = '';
  for (let i = 0; i < ev.results.length; i++) {
    const res = ev.results[i];
    const txt = res[0] && res[0].transcript ? res[0].transcript : '';
    if (res.isFinal) final += txt + ' '; else interim += txt + ' ';
  }
  L.finalText = final.replace(/\s+/g, ' ').trim();
  L.interimText = interim.replace(/\s+/g, ' ').trim();
  if (L.onText) L.onText(currentText(), L.interimText.length > 0);
  clearTimeout(L.silenceTimer);
  if (L.finalText && !L.interimText) {
    // Fin de phrase : courte pause au cas où l'utilisateur enchaîne, puis on envoie.
    L.silenceTimer = setTimeout(submitListening, 1200);
  }
}
function handleError(ev) {
  const code = ev && ev.error;
  if (code === 'no-speech' || code === 'aborted') return;   // le moteur se relancera seul
  if (code === 'not-allowed' || code === 'service-not-allowed') { L.wanted = false; }
  detach(); setState();
}
function handleEnd() {
  L.recog = null;
  // Le moteur s'arrête seul (silence, limite de durée) : on relance tant que l'utilisateur veut écouter.
  if (L.wanted) { if (!spawn()) { L.wanted = false; setState(); } }
  else setState();
}
function spawn() {
  if (!SR) return false;
  try {
    const r = new SR();
    r.lang = 'fr-FR'; r.interimResults = true; r.continuous = true; r.maxAlternatives = 1;
    r.onresult = handleResult; r.onerror = handleError; r.onend = handleEnd;
    L.recog = r; r.start(); return true;
  } catch (_) { L.recog = null; return false; }
}
function detach() {
  const r = L.recog; L.recog = null; L.wanted = false;
  clearTimeout(L.silenceTimer);
  // On débranche les gestionnaires AVANT d'arrêter : c'est l'aller-retour stop → onend → stop
  // qui partait en récursion.
  if (r) { try { r.onresult = null; r.onerror = null; r.onend = null; r.stop(); } catch (_) {} }
}
function setState() { if (L.onState) L.onState(!!L.wanted); }

function startListening(handlers = {}) {
  if (!SR) return false;
  if (handlers.onText) L.onText = handlers.onText;
  if (handlers.onFinal) L.onFinal = handlers.onFinal;
  if (handlers.onState) L.onState = handlers.onState;
  if (L.wanted) return true;
  L.finalText = ''; L.interimText = '';
  L.wanted = true;
  if (!spawn()) { L.wanted = false; setState(); return false; }
  setState(); return true;
}
function stopListening() { detach(); setState(); }

/* Valide ce qui a été dicté et rend la main. */
function submitListening() {
  const text = currentText();
  detach(); setState();
  L.finalText = ''; L.interimText = '';
  if (text && L.onFinal) L.onFinal(text);
}
const isListening = () => !!L.wanted;

/* Jarvis ne doit pas s'entendre parler : le micro se ferme pendant la réponse et revient après. */
function pauseForSpeech() { if (L.wanted) { L.resumeAfterSpeaking = true; detach(); setState(); } }
function resumeAfterSpeech() { if (L.resumeAfterSpeaking) { L.resumeAfterSpeaking = false; startListening(); } }

export { supported, speak, cancelSpeech, isSpeaking, startListening, stopListening, submitListening, isListening, pauseForSpeech, resumeAfterSpeech, speech };
