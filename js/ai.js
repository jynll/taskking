// Text cleanup, day summaries and suggestions.
// Uses Claude through the local server when it is set up; otherwise a built-in version runs in the browser.
import * as D from './dates.js';

let statusP = null;
export function aiStatus() {
  statusP ??= fetch('/api/ai/status').then(r => r.json()).catch(() => ({ enabled: false, reason: 'Server not reachable' }));
  return statusP;
}

async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { if (r.status === 503) statusP = Promise.resolve({ enabled: false, reason: j.error }); throw new Error(j.error || `Error ${r.status}`); }
  return j;
}

/* ---------------------------------------------------- built-in cleanup */

const SLANG = [[/\bgonna\b/gi, 'going to'], [/\bwanna\b/gi, 'want to'], [/\bgotta\b/gi, 'have to'], [/\bkinda\b/gi, 'kind of'], [/\bsorta\b/gi, 'sort of'],
  [/\bdunno\b/gi, "don't know"], [/\b(cuz|coz|cause)\b/gi, 'because'], [/\blemme\b/gi, 'let me'], [/\bgimme\b/gi, 'give me'], [/\bya\b/gi, 'you'],
  [/\bim\b/gi, "I'm"], [/\bdont\b/gi, "don't"], [/\bcant\b/gi, "can't"], [/\bwont\b/gi, "won't"], [/\bdidnt\b/gi, "didn't"], [/\bdoesnt\b/gi, "doesn't"],
  [/\bisnt\b/gi, "isn't"], [/\bwasnt\b/gi, "wasn't"], [/\bive\b/gi, "I've"], [/\bthats\b/gi, "that's"]];

// common Filipino / Taglish fillers and spelling slips
const FIL = [[/(^|\s)ano(?: ba)?,\s/gi, ' '], [/\b(kuwan|kwan|ehh+|ahh+)\b,?/gi, ' '], [/\bnalang\b/gi, 'na lang'], [/\bnarin\b/gi, 'na rin'], [/\bnadin\b/gi, 'na din'],
  [/\bnanaman\b/gi, 'na naman'], [/\bpalang\b/gi, 'pa lang'], [/\blng\b/gi, 'lang'], [/\bksi\b/gi, 'kasi'], [/\bdb\b/gi, 'diba'], [/\bsakin\b/gi, 'sa akin'],
  [/\bsayo\b/gi, 'sa iyo'], [/\bkse\b/gi, 'kasi'], [/\bpano\b/gi, 'paano'], [/\bbat\b/gi, 'bakit'], [/\bdiko\b/gi, 'hindi ko'], [/\bdi ko\b/gi, 'hindi ko']];

export function localClean(raw, lang = 'en') {
  let t = ' ' + String(raw).replace(/\s+/g, ' ').trim() + ' ';
  const before = t;
  if (lang === 'fil' || /\b(ako|ko|na|ng|sa|yung|kasi|naman|lang|pero|bukas|kanina)\b/i.test(t)) for (const [re, x] of FIL) t = t.replace(re, x);
  // Filipino self-corrections: "6 am, ay mali, 7 am" / "este"
  t = t.replace(/\b([\w:]+(?: (?:am|pm))?)[, ]+(?:ay mali|mali pala|este|i mean pala)[, ]+/gi, ' ');
  // self-corrections: "6 am I mean 7 am" -> "7 am"
  t = t.replace(/\b([\w:]+(?: (?:am|pm|a\.m\.|p\.m\.))?)[, ]+(?:i mean|i rather|or rather|no wait|sorry)[, ]+/gi, ' ');
  // filler words
  t = t.replace(/\b(u+h+m*|u+m+|e+r+m+|h+m+|a+h+)\b[,.]?/gi, ' ');
  t = t.replace(/\b(you know|i guess|basically|so yeah|yeah so|okay so|and stuff|or something)\b[,]?/gi, ' ');
  // filler "like" (keep it in "I like", "feel like", "looks like", "would like"…)
  t = t.replace(/(?<!\b(?:i|you|we|they|he|she|would|'d|feel|feels|felt|look|looks|looked|seem|seems|sound|sounds|don't|didn't|really|just|more|something|anything|nothing))\s+like,?(?=\s)/gi, '');
  t = t.replace(/,\s*like,/gi, ',');
  for (const [re, s] of SLANG) t = t.replace(re, s);
  t = t.replace(/\b(\w+)( \1\b)+/gi, '$1');                 // "the the" -> "the"
  t = t.replace(/\bi\b/g, 'I').replace(/\bi'(m|ll|ve|d)\b/gi, "I'$1");
  t = t.replace(/\s+([,.!?])/g, '$1').replace(/([,.!?])(?=\w)/g, '$1 ').replace(/\s+/g, ' ').trim();
  t = t.replace(/^[,.\s]+/, '');
  t = t.replace(/(^|[.!?]\s+)([a-z])/g, (m, a, b) => a + b.toUpperCase());
  if (t && !/[.!?]$/.test(t)) t += '.';
  const changed = before.trim().toLowerCase() !== t.toLowerCase();
  return { text: t, changes: changed ? 'Removed filler words and fixed capitalization and punctuation.' : 'Looks good, nothing to fix.' };
}

export async function cleanText(raw, taskName, lang = 'en') {
  const s = await aiStatus();
  if (s.enabled) {
    try { return { ...(await post('/api/ai/clean', { raw, taskName, lang })), source: 'ai' }; }
    catch { /* fall back to built-in */ }
  }
  return { ...localClean(raw, lang), source: 'auto' };
}

/* ------------------------------------------------- day summary + tips */

const MOODS = { 1: '😫', 2: '😐', 3: '😊', 4: '🔥' };
const fmtMins = m => { const h = Math.floor(m / 60), r = Math.round(m % 60); return h && r ? `${h}h ${r}m` : h ? `${h}h` : `${r}m`; };

function freeSlot(nextItems, len, prefer) {
  const busy = nextItems.filter(i => i.start && i.end).map(i => { const s = D.toMin(i.start); let e = D.toMin(i.end); if (e <= s) e = 1440; return [s, e]; });
  const free = s => !busy.some(([a, b]) => s < b && s + len > a);
  if (prefer != null && prefer + len <= 1440 && free(prefer)) return prefer;
  for (let s = 8 * 60; s + len <= 21 * 60 + 30; s += 30) if (!busy.some(([a, b]) => s < b && s + len > a)) return s;
  return null;
}

export function localDaySummary(p) {
  const mine = p.items.filter(i => i.kind !== 'gcal');
  const done = mine.filter(i => i.done), ahead = mine.filter(i => !i.done && i.status === 'upcoming'), missed = mine.filter(i => !i.done && i.status !== 'upcoming');
  const focus = mine.reduce((a, i) => a + (i.focusMin || 0), 0);
  const moods = mine.map(i => i.mood).filter(Boolean).concat(p.dayNote?.mood ? [p.dayNote.mood] : []);
  const avg = moods.length ? Math.round(moods.reduce((a, b) => a + b, 0) / moods.length) : 0;
  const parts = [];
  if (!mine.length) parts.push('Nothing was planned for this day.');
  else {
    parts.push(`You finished ${done.length} of ${mine.length} planned tasks (${Math.round(done.length / mine.length * 100)}%)${focus ? ` and focused for ${fmtMins(focus)}` : ''}.`);
    if (done.length) parts.push(`Done: ${done.map(i => i.name).join(', ')}.`);
    if (missed.length) parts.push(`Not done: ${missed.map(i => i.name).join(', ')}.`);
    if (ahead.length) parts.push(`Still ahead today: ${ahead.map(i => i.name).join(', ')}.`);
  }
  if (avg) parts.push(`Overall mood: ${MOODS[avg]}.`);
  const notes = mine.map(i => i.reflection).filter(Boolean);
  if (p.dayNote?.text) notes.push(p.dayNote.text);
  if (notes.length) parts.push(`In your words: “${notes[notes.length - 1]}”`);

  const tips = [];
  for (const m of missed.slice(0, 2)) {
    if (m.kind === 'routine') { tips.push({ text: `“${m.name}” was missed. It is on your routine again, so protect that time.`, task: null }); continue; }
    let len = D.toMin(m.end) - D.toMin(m.start); if (len <= 0) len += 1440;
    const s = freeSlot(p.nextItems, Math.min(len, 240), D.toMin(m.start));
    tips.push(s == null ? { text: `Find time for “${m.name}”, it was not finished.`, task: null }
      : { text: s === D.toMin(m.start) ? `Do “${m.name}” at the same time, ${D.fmt12(m.start)}. That slot is free.` : `Move “${m.name}” to ${D.fmt12(D.fromMin(s))}, a free slot.`, task: { name: m.name, start: D.fromMin(s), end: D.fromMin(s + Math.min(len, 240)) } });
  }
  const tired = /\b(tired|exhausted|sleepy|drained|pagod|antok)\b/i.test(notes.join(' ')) || avg === 1;
  if (tired) tips.push({ text: 'You sounded tired. Keep the evening light and sleep early.', task: null });
  const tomorrow = notes.join(' ').match(/[^.!?]*\b(tomorrow|bukas)\b[^.!?]*[.!?]?/i);
  if (tomorrow) tips.push({ text: `You said: “${tomorrow[0].trim()}” Plan a time for it.`, task: null });
  const sl = p.sleep?.lastNight;
  if (sl) {
    parts.push(`You slept ${fmtMins(sl.minutes)} last night.`);
    if (sl.minutes < 360) tips.unshift({ text: `Only ${fmtMins(sl.minutes)} of sleep. Aim for bed by ${p.sleep.tonightBedtime ? D.fmt12(p.sleep.tonightBedtime) : 'an earlier time'} tonight.`, task: null });
  }
  if (mine.length && !missed.length && !ahead.length) tips.push({ text: 'Every task done. Start with your ★ important task to keep the streak.', task: null });
  return { summary: parts.join(' '), suggestions: tips.slice(0, 3) };
}

export async function summarizeDay(payload) {
  const s = await aiStatus();
  if (s.enabled) {
    try { return { ...(await post('/api/ai/day', payload)), source: 'ai' }; }
    catch { /* fall back */ }
  }
  return { ...localDaySummary(payload), source: 'auto' };
}

export { MOODS, fmtMins };
