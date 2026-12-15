// Voice commands: turn one sentence into routines, tasks and goals.
// Built-in rules run in the browser; Claude (through the server) is used when it is set up.
import * as D from './dates.js';
import { localClean, aiStatus } from './ai.js';
import { suggestSteps } from './goals.js';

const NUM = { zero: 0, one: 1, a: 1, an: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, 'forty five': 45, 'forty-five': 45 };
const DAYS = { monday: 0, mon: 0, tuesday: 1, tue: 1, tues: 1, wednesday: 2, wed: 2, thursday: 3, thu: 3, thurs: 3, friday: 4, fri: 4, saturday: 5, sat: 5, sunday: 6, sun: 6 };
const MONTHS = { jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11 };
const DAYRE = '(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thurs?|fri|sat|sun)s?';
const MONRE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

const CAT_WORDS = [
  ['faith', /church|worship|mass|pray|bible|service|devotion/i],
  ['health', /gym|workout|work out|exercise|run|jog|walk|yoga|sleep|cardio/i],
  ['family', /sister|brother|mom|dad|mother|father|kids?|family|school run|wife|husband|lola|lolo/i],
  ['home', /clean|laundry|dishes|wash|chores?|sweep|mop|vacuum|groceries|grocery|cook|tidy|declutter|garden|house|home/i],
  ['focus', /youtube|\byt\b|video|thumbnail|vlog|upload|script|edit|record|content|study|read|write|focus|deep work/i],
  ['work', /github|repo|project|code|coding|work|meeting|client|email|app/i],
];
const catOf = t => (CAT_WORDS.find(([, re]) => re.test(t)) || ['other'])[0];

function words2num(t) {
  t = t.replace(/\bhalf an? hour\b/g, '30 minutes').replace(/\ban? hour\b/g, '1 hour').replace(/\bhalf past (\w+)/g, '$1:30');
  t = t.replace(/\b(forty[ -]five|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty)\b/g, w => NUM[w]);
  t = t.replace(/\b(\d{1,2}) (15|30|45)\b(?= ?(?:am|pm|a\.m\.|p\.m\.))/g, '$1:$2');      // "six thirty pm"
  return t.replace(/\ba\.m\.?/g, 'am').replace(/\bp\.m\.?/g, 'pm').replace(/\bnoon\b/g, '12 pm').replace(/\bmidnight\b/g, '12 am');
}

const to24 = (h, m, ap, ctx) => {
  h = Number(h); m = Number(m || 0);
  if (!ap) ap = ctx || (h === 12 || h <= 6 ? 'pm' : 'am');
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  return h * 60 + m;
};

function parseTimes(t) {
  const ctx = /\b(evening|night|afternoon|gabi|hapon)\b/.test(t) ? 'pm' : /\b(morning|umaga)\b/.test(t) ? 'am' : null;
  const rng = t.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:to|until|till|up to|upto|-|–|hanggang)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/);
  if (rng) {
    let [, h1, m1, a1, h2, m2, a2] = rng;
    if (!a1 && a2) a1 = Number(h1) <= Number(h2) || Number(h2) === 12 ? a2 : (a2 === 'pm' ? 'am' : 'pm');
    if (a1 && !a2) a2 = Number(h2) >= Number(h1) && Number(h2) !== 12 ? a1 : (a1 === 'am' ? 'pm' : 'am');
    return { start: to24(h1, m1, a1, ctx), end: to24(h2, m2, a2, ctx), used: rng[0] };
  }
  // single times: the last one wins ("6 am … I rather 7 am")
  const all = [...t.matchAll(/\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b|\bat\s+(\d{1,2})(?::(\d{2}))?\b/g)];
  if (!all.length) return null;
  const x = all[all.length - 1];
  return { start: x[1] ? to24(x[1], x[2], x[3], ctx) : to24(x[4], x[5], null, ctx), end: null, used: all.map(a => a[0]) };
}

function parseDuration(t) {
  const m = t.match(/\b(?:for\s+)?(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|oras)\b/);
  if (!m) return null;
  return { mins: Math.round(Number(m[1]) * (/^(h|hour|hours|hr|hrs|oras)$/.test(m[2]) ? 60 : 1)), used: m[0] };
}

function parseWhen(t, now) {
  const tdy = D.today();
  if (/\b(every ?day|everyday|daily|araw[- ]araw|each day)\b/.test(t)) return { repeat: 'daily' };
  if (/\b(weekdays?|every weekday|monday (?:to|through|-) friday|mon ?- ?fri|school days?)\b/.test(t)) return { repeat: 'weekdays' };
  const md = t.match(/\bevery (\d{1,2})(?:st|nd|rd|th)(?: of the month| of every month)?\b|\bevery (\d{1,2})(?: of the month| of every month)\b|\b(?:every|each) month\b|\bmonthly\b/);
  if (md) return { repeat: 'monthly', monthDay: md[1] || md[2] ? Number(md[1] || md[2]) : tdy.getDate() };
  const dayHits = [...t.matchAll(new RegExp(`\\b${DAYRE}\\b`, 'g'))].map(m => DAYS[m[1]]);
  const weekly = /\b(every|each|weekly|tuwing)\b/.test(t) || new RegExp(`\\b${DAYRE.replace(')s?', ')s')}\\b`).test(t);
  let date = null;
  if (/\bday after tomorrow\b/.test(t)) date = D.addDays(tdy, 2);
  else if (/\b(tomorrow|bukas)\b/.test(t)) date = D.addDays(tdy, 1);
  else if (/\b(today|tonight|ngayon|mamaya)\b/.test(t)) date = tdy;
  const dm = t.match(new RegExp(`\\b${MONRE}\\.? (\\d{1,2})(?:st|nd|rd|th)?\\b|\\b(\\d{1,2})(?:st|nd|rd|th)? (?:of )?${MONRE}\\b`));
  if (dm) {
    const mon = MONTHS[(dm[1] || dm[4]).slice(0, (dm[1] || dm[4]).length)] ?? MONTHS[(dm[1] || dm[4]).slice(0, 3)], day = Number(dm[2] || dm[3]);
    let d = new Date(tdy.getFullYear(), mon, day); if (d < tdy) d = new Date(tdy.getFullYear() + 1, mon, day);
    date = d;
  }
  if (weekly && (dayHits.length || date || /\bevery week\b/.test(t))) return { repeat: 'weekly', days: dayHits.length ? [...new Set(dayHits)].sort() : [D.wd(date || tdy)], daysNamed: dayHits.length > 0 };
  // "every 5 to 7 pm …" / "every 6 am …" with no day named = every day
  if (!dayHits.length && !date && /\bevery (?:\d{1,2}(?::\d{2})?\s*(?:am|pm)?\s*(?:to|-|–|until|up to)|\d{1,2}(?::\d{2})?\s*(?:am|pm)|morning|evening|night)\b/.test(t)) return { repeat: 'daily' };
  if (!date && dayHits.length) { // "on friday" / "next friday"
    let d = tdy; while (D.wd(d) !== dayHits[0]) d = D.addDays(d, 1);
    if (/\bnext\b/.test(t) && (d - tdy) / 864e5 < 7) d = D.addDays(d, 7);
    date = d;
  }
  return { repeat: null, date };
}

function parseDeadline(t) {
  const tdy = D.today();
  const m = t.match(/\b(?:in|within)\s+(\d+)\s+(days?|weeks?|months?|years?)\b/);
  if (m) {
    const n = Number(m[1]), u = m[2][0];
    return D.iso(u === 'd' ? D.addDays(tdy, n) : u === 'w' ? D.addDays(tdy, 7 * n) : u === 'm' ? D.addMonths(tdy, n) : D.addMonths(tdy, 12 * n));
  }
  if (/\bby next month\b/.test(t)) return D.iso(D.addMonths(tdy, 1));
  if (/\bby (?:the )?end of (?:the )?month\b/.test(t)) return D.iso(new Date(tdy.getFullYear(), tdy.getMonth() + 1, 0));
  if (/\bby (?:the )?end of (?:the )?year\b/.test(t)) return D.iso(new Date(tdy.getFullYear(), 11, 31));
  const bm = t.match(new RegExp(`\\bby ${MONRE}(?:\\.? (\\d{1,2}))?\\b`));
  if (bm) {
    const mon = MONTHS[bm[1]] ?? MONTHS[bm[1].slice(0, 3)];
    let d = bm[2] ? new Date(tdy.getFullYear(), mon, Number(bm[2])) : new Date(tdy.getFullYear(), mon + 1, 0);
    if (d < tdy) d = bm[2] ? new Date(tdy.getFullYear() + 1, mon, Number(bm[2])) : new Date(tdy.getFullYear() + 1, mon + 1, 0);
    return D.iso(d);
  }
  return '';
}

const LEAD = /^(?:(?:so|and|also|then|okay|ok|well|um|uh|like|i think)\b[, ]*|(?:i'm|i am|we're|we are) (?:going to|gonna)\s+|i'll\s+|i will\s+|we will\s+|i have to\s+|i need to\s+|i must\s+|i should\s+|i want to\s+|i'd like to\s+|we (?:got|have)\s+|i (?:do|go|got|have)\b\s*|i\s+|we\s+|going to\s+|gonna\s+|go to the\s+|go to\s+|do\s+|my\s+(?=(?:own)\b)|have\s+|there(?:'s| is)\s+)/i;
const EDGE = /^(?:at|on|in|from|for|every|each|the|and|also|then|up|to|until|by|of|with|is|are|a|an|it|this|that|week|weeks)\b\s*|\s*\b(?:at|on|in|from|for|every|each|the|and|also|then|up|to|until|by|of|with|is|are|it|this|that|week|weeks|weekly|always|every week|everyday)$/i;

function nameFrom(clause, used) {
  let t = ' ' + clause + ' ';
  for (const u of used.flat().filter(Boolean)) t = t.replace(u, ' ');
  t = t.replace(new RegExp(`\\b(?:every|each|on|this|next)?\\s*${DAYRE}\\b`, 'g'), ' ')
    .replace(/\b(every ?day|everyday|daily|weekdays?|every weekday|every week|weekly|every month|monthly|each week|every|tomorrow|today|tonight|day after tomorrow|in the (?:morning|afternoon|evening)|morning|evening|afternoon|at night|tuwing|bukas)\b/g, ' ')
    .replace(new RegExp(`\\b${MONRE}\\.? \\d{1,2}(?:st|nd|rd|th)?\\b`, 'g'), ' ')
    .replace(/\bin (?:the )?(?:weekdays?|week)\b/g, ' ')
    .replace(/\b\d{1,2}(?:st|nd|rd|th)\b(?: of (?:the|every) month)?/g, ' ')
    .replace(/[,.!?]/g, ' ').replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 6; i++) { const b = t; t = t.replace(LEAD, '').replace(EDGE, '').trim(); if (b === t) break; }
  t = t.replace(/\bin school\b/, 'to school').replace(/\bmy sister\b/, 'sister');
  return cap(t);
}
const BRANDS = [[/\byoutube\b/gi, 'YouTube'], [/\bgithub\b/gi, 'GitHub'], [/\btiktok\b/gi, 'TikTok'], [/\bfacebook\b/gi, 'Facebook'], [/\breadme\b/gi, 'README']];
function cap(t) { if (!t) return ''; for (const [re, b] of BRANDS) t = t.replace(re, b); return t[0].toUpperCase() + t.slice(1); }

const overlap = (a, b) => {
  const A = new Set(a.toLowerCase().match(/[a-z0-9]{3,}/g) || []), B = new Set(b.toLowerCase().match(/[a-z0-9]{3,}/g) || []);
  if (!A.size || !B.size) return 0;
  let n = 0; for (const w of A) if (B.has(w) || [...B].some(x => x.startsWith(w) || w.startsWith(x))) n++;
  return n / Math.min(A.size, B.size);
};

/** Built-in parser. Returns {cleaned, items}. */
export function localParse(raw, routines = [], goals = []) {
  const cleaned = localClean(raw).text;
  const t = words2num(cleaned.toLowerCase());
  const clauses = t.replace(/[.!?]+$/, '').split(/(?:,?\s+and also\s+|[.;!?]\s+|,\s+and\s+|,\s+also\s+|\s+and then\s+|,\s+then\s+|\s+tapos\s+)/).map(c => c.trim()).filter(c => c.length > 2);
  const now = new Date(), nowMin = now.getHours() * 60 + now.getMinutes();
  const items = [];
  for (const c of clauses) {
    const isGoal = (/\b(i want to|i wanna|my (?:main )?goal|goal is|i plan to|i'm aiming|target is|gusto kong)\b/.test(c)
      || (/\b(in|within) (\d+|a|one|two|three|six) (days?|weeks?|months?|years?)\b|\bby (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/.test(c) && /\b(monetiz|grow|reach|earn|launch|finish|build|channel|subscribers?|followers?|lose|save)/.test(c) && !/\b\d{1,2}(:\d\d)?\s*(am|pm)\b|\bevery\b/.test(c))) && (/\b(in|within) \d+ (days?|weeks?|months?|years?)\b|\bby\b|\bgoal\b|\bmonetiz|\breach|\bearn|\bsave|\blose|\bpost\b|\bfinish|\bpush\b/.test(c));
    if (isGoal) {
      const deadline = parseDeadline(c);
      let name = c.replace(/\b(?:i want to|i wanna|my (?:main )?goal is(?: to)?|goal is(?: to)?|i plan to|i'm aiming to|target is(?: to)?|gusto kong)\b/, ' ')
        .replace(/\b(?:in|within) \d+ (?:days?|weeks?|months?|years?)\b/g, ' ')
        .replace(/[,.]/g, ' ').replace(/\s+/g, ' ')
        .split(/\b(?:so|by|through|and|kasi)\b|\b(?:in|by) (?:posting|making|doing)\b/)[0].trim().replace(EDGE, '').trim();
      const tm = c.replace(/\b(post|upload|make|publish|write|read|finish|save|earn)(?:ing|ting)\b/g, (m, v) => v).match(/\b(?:post|upload|make|publish|write|read|finish|get|reach|save|earn|lose)\s+(\d+)\s+([a-z ]{2,30}?)(?=$|,| by| in| and| so| to)/);
      const target = tm ? `${tm[0].trim()}` : '';
      name = name.replace(/\byoutube$/, 'youtube channel');
      if (/youtube|video|channel/.test(c) && name.split(' ').length <= 2 && !/youtube|channel/.test(name)) name += ' my YouTube channel';
      name = cap(name) || 'My goal';
      items.push({ type: 'goal', name, goalType: /\bmain\b/.test(c) || !goals.some(g => g.type === 'main') ? 'main' : 'general', deadline, target: cap(target.replace(/\b(\w+) (\w+ )?\1\b/, '$2$1').trim()),
        steps: suggestSteps(name, deadline, target), category: catOf(c) });
      continue;
    }
    const tm = parseTimes(c), du = parseDuration(c), wh = parseWhen(c, now);
    const name = nameFrom(c, [tm?.used, du?.used]);
    if (!name || (!tm && !du && !wh.repeat && !wh.date)) continue;
    let start = tm?.start ?? null, end = tm?.end ?? null;
    const len = du?.mins || (start != null && end != null ? null : 60);
    if (start == null) start = 9 * 60;
    if (end == null) end = Math.min(start + len, 1439);
    const base = { name, category: catOf(c), start: D.fromMin(start % 1440), end: D.fromMin(end % 1440), timeGiven: !!tm, endGiven: tm?.end != null || !!du, durMins: du?.mins || null };
    const match = routines.map(r => [r, overlap(name, r.name)]).sort((a, b) => b[1] - a[1])[0];
    if (wh.repeat) {
      const it = { type: 'routine', ...base, repeat: wh.repeat, days: wh.days || [], daysNamed: !!wh.daysNamed, monthDay: wh.monthDay || 1 };
      if (match && match[1] >= 0.6) Object.assign(it, { updates: match[0].id, name: match[0].name, category: match[0].category });
      items.push(it);
    } else {
      let date = wh.date || (start > nowMin ? D.today() : D.addDays(D.today(), 1));
      items.push({ type: 'task', ...base, date: D.iso(date) });
    }
  }
  return { cleaned, items };
}

/** Parse with Claude when available, otherwise the built-in rules. */
export async function parseCommand(raw, routines, goals, lang = 'en') {
  const s = await aiStatus();
  if (s.enabled) {
    try {
      const n = new Date();
      const r = await fetch('/api/ai/command', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        raw, lang, today: D.iso(D.today()), weekday: D.DOW[D.wd(D.today())], now: D.fromMin(n.getHours() * 60 + n.getMinutes()),
        routines: routines.map(x => ({ id: x.id, name: x.name, repeat: x.repeat, start: x.start, end: x.end })), goals: goals.map(g => ({ name: g.name, type: g.type })),
      }) });
      if (r.ok) {
        const j = await r.json();
        const items = (j.items || []).map(i => i.type === 'goal'
          ? { type: 'goal', name: i.name, goalType: i.goalType || 'general', deadline: i.deadline || '', target: i.target || '', category: i.category || 'other', steps: (i.steps || []).map(s => ({ name: s.name, date: s.date || '', start: '', end: '' })) }
          : { ...i, days: i.days || [], daysNamed: true, monthDay: i.monthDay || 1, updates: routines.some(x => x.id === i.updates) ? i.updates : undefined });
        return { cleaned: j.cleaned, items, source: 'ai' };
      }
    } catch { /* fall back */ }
  }
  return { ...localParse(raw, routines, goals), source: 'auto' };
}
