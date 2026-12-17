// Agenda : stockage sur disque, lecture du français courant, et flux iCalendar.
import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = process.env.JARVIS_DATA_DIR || path.join(process.cwd(), 'data');
const FILE = path.join(DATA_DIR, 'agenda.json');
const TZ = process.env.JARVIS_TIMEZONE || 'Europe/Paris';

let state = { events: [], seq: 1 };
let saveTimer = null;

function load() {
  try {
    const raw = fs.readFileSync(FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.events)) state = { events: parsed.events, seq: parsed.seq || parsed.events.length + 1 };
  } catch (_) { /* premier démarrage */ }
}
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(FILE + '.tmp', JSON.stringify(state, null, 1));
      fs.renameSync(FILE + '.tmp', FILE);   // écriture atomique : pas d'agenda à moitié écrit
    } catch (e) { console.error('agenda : écriture impossible', e.message); }
  }, 80);
}
function saveNow() { clearTimeout(saveTimer); try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(state, null, 1)); } catch (_) {} }
load();

/* ---------------------------------------------------------------- fuseau horaire */
/* Décalage du fuseau à une date donnée, sans dépendance : on compare l'heure locale
   affichée dans ce fuseau à l'heure UTC. */
function offsetMinutes(date, timeZone = TZ) {
  const dtf = new Intl.DateTimeFormat('en-US', { timeZone, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const parts = Object.fromEntries(dtf.formatToParts(date).filter((p) => p.type !== 'literal').map((p) => [p.type, p.value]));
  const asUTC = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
  return Math.round((asUTC - date.getTime()) / 60000);
}
/* Construit l'instant correspondant à une heure locale du fuseau. */
function fromLocalParts(y, mo, d, h, mi, timeZone = TZ) {
  let guess = Date.UTC(y, mo - 1, d, h, mi, 0);
  for (let i = 0; i < 3; i++) {
    const off = offsetMinutes(new Date(guess), timeZone);
    const next = Date.UTC(y, mo - 1, d, h, mi, 0) - off * 60000;
    if (next === guess) break;
    guess = next;
  }
  return new Date(guess);
}
function localParts(date, timeZone = TZ) {
  const dtf = new Intl.DateTimeFormat('fr-FR', { timeZone, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'long' });
  const p = Object.fromEntries(dtf.formatToParts(date).filter((x) => x.type !== 'literal').map((x) => [x.type, x.value]));
  return { year: +p.year, month: +p.month, day: +p.day, hour: +p.hour % 24, minute: +p.minute, weekday: p.weekday };
}

/* ---------------------------------------------------------------- lecture du français */
const JOURS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const strip = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/* Transforme « jeudi prochain à 14h30 » en instant précis. Renvoie null si aucune date. */
function parseFrenchDate(text, now = new Date(), timeZone = TZ) {
  const t = strip(text);
  const base = localParts(now, timeZone);
  let y = base.year, mo = base.month, d = base.day;
  let hour = null, minute = 0;
  let found = false;

  // « après-midi » contient « midi » : on le reconnaît d'abord, sinon 14 h devenait 12 h.
  const apresMidi = /\bapres-midi\b/.test(t);
  const mHeure = t.match(/(?:^|\s)(?:a|vers|de)?\s*(\d{1,2})\s*(?:h|:)\s*(\d{2})?(?![\d])/);
  if (mHeure) { hour = +mHeure[1]; minute = mHeure[2] ? +mHeure[2] : 0; found = true; }
  if (!apresMidi && /\bmidi\b/.test(t)) { hour = 12; minute = 0; found = true; }
  if (/\bminuit\b/.test(t)) { hour = 0; minute = 0; found = true; }
  if (hour !== null && hour < 8 && (apresMidi || /\bsoir\b/.test(t))) hour += 12;
  if (hour === null) {
    if (apresMidi) { hour = 14; found = true; }
    else if (/\bmatin\b/.test(t)) { hour = 9; found = true; }
    else if (/\bsoir\b/.test(t)) { hour = 19; found = true; }
  }

  const addDays = (n) => { const dt = new Date(fromLocalParts(y, mo, d, 12, 0, timeZone).getTime() + n * 86400000); const p = localParts(dt, timeZone); y = p.year; mo = p.month; d = p.day; };

  const mDans = t.match(/\bdans\s+(\d{1,3})\s*(jour|jours|semaine|semaines|mois|heure|heures|minute|minutes)\b/);
  if (mDans) {
    const n = +mDans[1]; const unit = mDans[2];
    if (/heure/.test(unit)) { const dt = new Date(now.getTime() + n * 3600000); return dt; }
    if (/minute/.test(unit)) { const dt = new Date(now.getTime() + n * 60000); return dt; }
    if (/semaine/.test(unit)) addDays(n * 7);
    else if (/mois/.test(unit)) { mo += n; while (mo > 12) { mo -= 12; y++; } }
    else addDays(n);
    found = true;
  } else if (/\bapres-demain\b/.test(t)) { addDays(2); found = true; }
  else if (/\bdemain\b/.test(t)) { addDays(1); found = true; }
  else {
    /* Une date explicite l'emporte sur le nom du jour : « jeudi 17 décembre » désigne le 17,
       pas le prochain jeudi. */
    const mTexte = t.match(/\b(\d{1,2})(?:er)?\s+(janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)\b/);
    const mDate = t.match(/\b(\d{1,2})\s*(?:\/|-)\s*(\d{1,2})(?:\s*(?:\/|-)\s*(\d{2,4}))?\b/);
    if (mTexte) {
      d = +mTexte[1];
      mo = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'].indexOf(mTexte[2]) + 1;
      if (fromLocalParts(y, mo, d, hour ?? 12, minute, timeZone) < now) y += 1;
      found = true;
    } else if (mDate) {
      d = +mDate[1]; mo = +mDate[2];
      if (mDate[3]) { const yy = +mDate[3]; y = yy < 100 ? 2000 + yy : yy; }
      else if (fromLocalParts(y, mo, d, hour ?? 12, minute, timeZone) < now) y += 1;
      found = true;
    } else if (/\baujourd'?hui\b/.test(t) || /\bce soir\b/.test(t) || /\bce matin\b/.test(t)) { found = true; }
    else {
      const mJour = t.match(/\b(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\b/);
      if (mJour) {
        const target = JOURS.indexOf(mJour[1]);
        const todayIdx = new Date(fromLocalParts(y, mo, d, 12, 0, timeZone)).getUTCDay();
        let delta = (target - todayIdx + 7) % 7;
        if (delta === 0) delta = /\bprochain\b/.test(t) ? 7 : 0;
        addDays(delta); found = true;
      }
    }
  }
  if (!found) return null;
  if (hour === null) hour = 9;
  let dt = fromLocalParts(y, mo, d, hour, minute, timeZone);
  // « à 14h » sans jour, déjà passé aujourd'hui : on vise demain.
  if (dt < now && !/\b(demain|apres-demain|dans|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|\d{1,2}\s*[\/-])/.test(t) && dt.getTime() > now.getTime() - 86400000) {
    dt = new Date(dt.getTime() + 86400000);
  }
  return dt;
}

/* Retire la partie temporelle pour garder un titre lisible. */
function cleanTitle(text) {
  let s = String(text || '').trim();
  /* Les limites de mot ne s'appliquent pas aux lettres accentuées en JavaScript :
     « à 14h » n'était pas reconnu avec \b. On s'appuie sur les espaces. */
  const cut = (re) => { s = s.replace(re, ' '); };
  cut(/(^|\s)(le|la|du|au|pour|vers)?\s*(après-demain|apres-demain|demain|aujourd'hui|aujourdhui)(\s+(matin|après-midi|apres-midi|soir))?(?=\s|$|[,.;])/gi);
  cut(/(^|\s)(ce|cet|cette)\s+(matin|soir|après-midi|apres-midi)(?=\s|$|[,.;])/gi);
  cut(/(^|\s)(le\s+)?(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)(\s+prochain)?(?=\s|$|[,.;])/gi);
  cut(/(^|\s)dans\s+\d{1,3}\s*(jours?|semaines?|mois|heures?|minutes?)(?=\s|$|[,.;])/gi);
  cut(/(^|\s)(à|a|vers|de)?\s*\d{1,2}\s*[h:]\s*\d{0,2}(?![\d])/gi);
  cut(/(^|\s)(à|a)?\s*(midi|minuit)(?=\s|$|[,.;])/gi);
  cut(/(^|\s)(le\s+)?\d{1,2}\s*[/-]\s*\d{1,2}(\s*[/-]\s*\d{2,4})?(?=\s|$|[,.;])/gi);
  cut(/(^|\s)(le\s+)?\d{1,2}(er)?\s+(janvier|février|fevrier|mars|avril|mai|juin|juillet|août|aout|septembre|octobre|novembre|décembre|decembre)(?=\s|$|[,.;])/gi);
  cut(/(^|\s)(ce\s+)?(matin|soir|après-midi|apres-midi)(?=\s|$|[,.;])/gi);
  s = s.replace(/\s{2,}/g, ' ').replace(/\s+([,.;:])/g, '$1').trim();
  s = s.replace(/^(ajoute|note|inscris|mets|rappelle|planifie|programme)(\s+moi)?\s+/i, '');
  s = s.replace(/^(le|la|les|un|une|des|du|au|pour|à|a|et|de|d'|l')\s+/i, '');
  s = s.replace(/[\s,;:–-]+$/g, '').replace(/^[\s,;:–-]+/g, '').trim();
  return s || 'Rendez-vous';
}

/* ---------------------------------------------------------------- opérations */
function list({ from, to, limit = 100 } = {}) {
  const f = from ? new Date(from).getTime() : 0;
  const t = to ? new Date(to).getTime() : Infinity;
  return state.events
    .filter((e) => { const s = new Date(e.start).getTime(); return s >= f && s <= t; })
    .sort((a, b) => new Date(a.start) - new Date(b.start))
    .slice(0, limit);
}
function upcoming(limit = 20) {
  const now = Date.now() - 3600000;    // on garde l'heure en cours
  return state.events.filter((e) => new Date(e.start).getTime() >= now)
    .sort((a, b) => new Date(a.start) - new Date(b.start)).slice(0, limit);
}
function create({ title, start, durationMinutes = 60, end, notes = '', location = '', agent = null, source = 'jarvis' }) {
  if (!title) throw new Error('Titre manquant');
  if (!start) throw new Error('Date manquante');
  const s = new Date(start);
  if (Number.isNaN(s.getTime())) throw new Error('Date illisible');
  const e = end ? new Date(end) : new Date(s.getTime() + Math.max(5, durationMinutes) * 60000);
  const ev = {
    id: `ev${state.seq++}-${Math.random().toString(36).slice(2, 7)}`,
    title: String(title).trim(), start: s.toISOString(), end: e.toISOString(),
    notes: String(notes || ''), location: String(location || ''), agent,
    source, created: new Date().toISOString(), updated: new Date().toISOString(),
  };
  state.events.push(ev); save();
  return ev;
}
function update(id, patch = {}) {
  const ev = state.events.find((x) => x.id === id);
  if (!ev) return null;
  if (patch.title !== undefined) ev.title = String(patch.title).trim();
  if (patch.notes !== undefined) ev.notes = String(patch.notes);
  if (patch.location !== undefined) ev.location = String(patch.location);
  if (patch.agent !== undefined) ev.agent = patch.agent;
  if (patch.start) { const s = new Date(patch.start); if (!Number.isNaN(s.getTime())) { const dur = new Date(ev.end) - new Date(ev.start); ev.start = s.toISOString(); ev.end = new Date(s.getTime() + dur).toISOString(); } }
  if (patch.end) { const e = new Date(patch.end); if (!Number.isNaN(e.getTime())) ev.end = e.toISOString(); }
  if (patch.durationMinutes) ev.end = new Date(new Date(ev.start).getTime() + patch.durationMinutes * 60000).toISOString();
  ev.updated = new Date().toISOString(); save();
  return ev;
}
function remove(id) {
  const i = state.events.findIndex((x) => x.id === id);
  if (i < 0) return false;
  state.events.splice(i, 1); save(); return true;
}
/* Retrouve un événement d'après quelques mots, pour « décale le rendez-vous Dupont ». */
function find(query) {
  const q = strip(query);
  if (!q) return null;
  const scored = state.events.map((e) => {
    const hay = strip(`${e.title} ${e.notes} ${e.location}`);
    let score = 0;
    q.split(/\s+/).filter((w) => w.length > 2).forEach((w) => { if (hay.includes(w)) score += w.length; });
    return { e, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score || new Date(a.e.start) - new Date(b.e.start));
  return scored.length ? scored[0].e : null;
}

/* ---------------------------------------------------------------- format lisible */
function formatEvent(ev, timeZone = TZ) {
  const d = new Date(ev.start);
  const jour = new Intl.DateTimeFormat('fr-FR', { timeZone, weekday: 'long', day: 'numeric', month: 'long' }).format(d);
  const p = localParts(d, timeZone);
  // « 15 h » plutôt que « 15:00 » : c'est la forme française, et elle se lit mieux à voix haute.
  const heure = p.minute ? `${p.hour} h ${String(p.minute).padStart(2, '0')}` : `${p.hour} h`;
  return `${jour} à ${heure} : ${ev.title}`;
}

/* ---------------------------------------------------------------- flux iCalendar */
function icsEscape(s) { return String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n'); }
function icsDate(iso) { return new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); }
/* Une ligne iCalendar ne doit pas dépasser 75 octets : on la replie avec une espace. */
function fold(line) {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const out = []; let cur = Buffer.alloc(0);
  for (const ch of line) {
    const b = Buffer.from(ch, 'utf8');
    const max = out.length === 0 ? 75 : 74;
    if (cur.length + b.length > max) { out.push(cur.toString('utf8')); cur = Buffer.alloc(0); }
    cur = Buffer.concat([cur, b]);
  }
  out.push(cur.toString('utf8'));
  return out.join('\r\n ');
}
function toICS({ name = 'Jarvis', timeZone = TZ } = {}) {
  const now = icsDate(new Date().toISOString());
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Jarvis//Agenda//FR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${icsEscape(name)}`, `X-WR-TIMEZONE:${timeZone}`,
    'X-PUBLISHED-TTL:PT15M', 'REFRESH-INTERVAL;VALUE=DURATION:PT15M',
  ];
  for (const ev of state.events) {
    lines.push('BEGIN:VEVENT',
      `UID:${ev.id}@jarvis`,
      `DTSTAMP:${now}`,
      `DTSTART:${icsDate(ev.start)}`,
      `DTEND:${icsDate(ev.end)}`,
      `SUMMARY:${icsEscape(ev.title)}`);
    if (ev.notes) lines.push(`DESCRIPTION:${icsEscape(ev.notes)}`);
    if (ev.location) lines.push(`LOCATION:${icsEscape(ev.location)}`);
    lines.push(`LAST-MODIFIED:${icsDate(ev.updated || ev.created)}`, 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

export { list, upcoming, create, update, remove, find, formatEvent, toICS, parseFrenchDate, cleanTitle, localParts, fromLocalParts, saveNow, TZ, state };
