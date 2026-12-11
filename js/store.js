// All data lives in the browser (localStorage) for now.
import { iso, today } from './dates.js';

const KEY = 'taskking.v1';
export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

// The planner starts on this day. Days before it stay empty.
export const START = '2026-12-10';

const routine = (name, category, repeat, days, start, end, extra = {}) => ({
  id: uid(), name, category, repeat, days, monthDay: 1, start, end, since: START,
  active: true, priority: false, sync: true, gcalId: null, dirty: true, ...extra,
});
const byName = (st, re) => st.routines.find(r => re.test(r.name));
const step = (name, date) => ({ id: uid(), name, date, start: '', end: '', done: false, doneAt: null, gcalId: null, dirty: true });

// Changes given once to new and existing data. The keys done are kept in settings.presets.
const MIGRATIONS = [
  ['github', st => {
    if (!byName(st, /github/i)) st.routines.push(routine('Build a project & push to GitHub', 'work', 'weekly', [0, 2, 4], '20:00', '22:00', { notes: 'Create a small random project and save it to a GitHub repository.' }));
  }],
  ['start-dec10', st => {
    // nothing before Dec 10: routines begin that day
    for (const r of st.routines) if (!r.since || r.since < START) { r.since = START; r.dirty = true; }
    st.createdOn = START;
    const old = k => { const i = k.lastIndexOf('|'); return i > 0 && k.slice(i + 1) < START; };
    for (const box of [st.done, st.overrides, st.focus]) for (const k of Object.keys(box)) if (old(k)) delete box[k];
    for (const k of Object.keys(st.reflections)) if ((st.reflections[k].date || '9') < START) delete st.reflections[k];
    for (const k of Object.keys(st.days)) if (k < START) delete st.days[k];
    st.tasks = st.tasks.filter(t => t.date >= START);   // only removed here; copies in Google Calendar are left alone
    // what was done on Dec 10
    const sis = byName(st, /sister/i), gym = byName(st, /gym|workout/i);
    if (sis) { st.overrides[`${sis.id}|${START}`] = { date: START, start: '06:30', end: '07:00', dirty: true }; st.done[`${sis.id}|${START}`] = true; }
    if (gym) { st.overrides[`${gym.id}|${START}`] = { date: START, start: '17:00', end: '20:00', dirty: true }; st.done[`${gym.id}|${START}`] = true; }
    if (!st.tasks.some(t => t.date === START && /walk/i.test(t.name)))
      st.tasks.push({ id: uid(), name: 'Walking', date: START, start: '08:00', end: '09:30', category: 'health', priority: false, sync: true, done: true, gcalId: null, dirty: true });
  }],
  ['github-mwf', st => { const g = byName(st, /github/i); if (g) Object.assign(g, { repeat: 'weekly', days: [0, 2, 4], dirty: true }); }],
  ['goals-v1', st => {
    const yt = byName(st, /youtube/i), gh = byName(st, /github/i);
    if (!st.goals.some(g => /monetiz/i.test(g.name))) {
      for (const g of st.goals) if (g.type === 'main') g.type = 'general';
      st.goals.push({ id: uid(), createdOn: START, name: 'Monetize my YouTube channel', type: 'main', target: 'Post 1 video every week', deadline: '2027-01-10',
        routineId: yt?.id || null, hoursTarget: 40, sync: true, steps: [
          step('Pick the niche and plan 4 video ideas', '2026-12-13'), step('Post video 1', '2026-12-18'), step('Post video 2', '2026-12-25'),
          step('Post video 3', '2027-01-01'), step('Post video 4', '2027-01-08'), step('Check views, watch hours and next steps', '2027-01-10')] });
    }
    if (!st.goals.some(g => /github/i.test(g.name))) {
      st.goals.push({ id: uid(), createdOn: START, name: 'Push my GitHub project', type: 'general', target: 'Push code every Mon, Wed and Fri', deadline: '2027-02-10',
        routineId: gh?.id || null, hoursTarget: 50, sync: true, steps: [
          step('Pick the project idea and create the repository', '2026-12-14'), step('Build the first working version', '2026-12-28'),
          step('Add the main features', '2027-01-15'), step('Write the README and add screenshots', '2027-01-29'), step('Final push and share the link', '2027-02-10')] });
    }
  }],
];

function seed() {
  return {
    routines: [
      routine('Church service · worship duty', 'faith', 'weekly', [6], '06:00', '07:00'),
      routine('Send sister to school', 'family', 'weekdays', [], '07:00', '07:30'),
      routine('YouTube Automation', 'focus', 'weekly', [0, 2, 4, 5], '09:00', '12:00', { priority: true }),
      routine('Gym / workout', 'health', 'daily', [], '17:00', '19:00'),
    ],
    goals: [],
    tasks: [],
    done: {},          // "routineId|yyyy-mm-dd" -> true
    gcalDeletes: [],   // Google event ids waiting to be deleted
    overrides: {},     // "routineId|origDate" -> {date, start, end, dirty} : one routine day moved
    reflections: {},   // item key -> {raw, text, mood, at, date, name}
    focus: {},         // item key -> focused minutes (timer)
    days: {},          // "yyyy-mm-dd" -> {summary, suggestions, at, source, applied:[]}
    timer: null,       // running focus timer
    reminded: {},      // item key -> time a reminder was shown
    sleep: {},         // night start date -> {start, end} (only nights that differ from settings.sleep)
    settings: { clientId: '', voiceLang: 'en', presets: [], remindMins: 10, lastCal: 'month' },
    createdOn: START,
    updatedAt: 0,      // last real change on any device (used by Google Drive sync)
    owner: '',         // Google account this data belongs to
  };
}

function load() {
  let st;
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s && Array.isArray(s.routines)) { const base = seed(); st = { ...base, ...s, settings: { ...base.settings, ...s.settings, presets: s.settings?.presets || [] } }; }
  } catch { /* fall through to seed */ }
  st ||= seed();
  for (const [key, run] of MIGRATIONS) if (!st.settings.presets.includes(key)) { run(st); st.settings.presets.push(key); }
  return st;
}

export { seed };
export const state = load();
let hook = null;
/** Save to this browser. A real change (not quiet) is stamped and handed to Google Drive sync. */
export function save(quiet = false) {
  if (!quiet) { state.updatedAt = Date.now(); hook?.(); }
  localStorage.setItem(KEY, JSON.stringify(state));
}
export function onSave(fn) { hook = fn; }
/** Swap all data for another copy (from Google Drive, or a fresh start). */
export function replaceState(next) {
  const base = seed();
  for (const k of Object.keys(state)) delete state[k];
  Object.assign(state, base, next, { settings: { ...base.settings, ...next.settings } });
  for (const [key, run] of MIGRATIONS) if (!state.settings.presets.includes(key)) { run(state); state.settings.presets.push(key); }
  localStorage.setItem(KEY, JSON.stringify(state));
}
save(true);
