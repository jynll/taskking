// Data lives in this browser (localStorage) and, when signed in, in the person's Google Drive (see drive.js).
import { iso, today } from './dates.js';

const KEY = 'taskking.v1';
export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

// Changes given once to saved data (keys done are kept in settings.presets). New people start empty.
const MIGRATIONS = [];

function seed() {
  return {
    routines: [],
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
    createdOn: iso(today()),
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
/** True when there is something of the person's own (not just an empty planner). */
export const hasData = st => !!(st && ((st.routines || []).length || (st.tasks || []).length || (st.goals || []).length || Object.keys(st.reflections || {}).length));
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
