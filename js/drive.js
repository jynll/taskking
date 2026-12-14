// Keeps TasKing's data the same on every device, through a hidden file in the person's own Google Drive
// (the "app data" folder: only TasKing can see it, and it does not show in their Drive).
//
// Changes from two devices are MERGED, not overwritten: each device remembers the last copy it synced
// (the "base"). Whatever changed on this device since then is kept, whatever changed on the other device is
// taken, and only when the very same item changed on both does the newer copy of that item win.
import { state, save, replaceState, seed, hasData } from './store.js';
import { gcal, authFetch, tokenValid } from './gcal.js';

const FILES = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const NAME = 'taskking.json';
const BASE_KEY = 'tk.base';

export const sync = { state: 'off', at: null, error: null };   // off | syncing | ok | error
let fileId = null, timer = null, busy = false, again = false, onChange = () => {};

export function onRemoteChange(fn) { onChange = fn; }
const ready = () => gcal.connected && gcal.drive && tokenValid();

/* ---- the last copy this device synced with Drive ---- */
function getBase() { try { const b = JSON.parse(localStorage.getItem(BASE_KEY)); return b && b.owner === state.owner ? b.data : null; } catch { return null; } }
function setBase(data) { try { localStorage.setItem(BASE_KEY, JSON.stringify({ owner: state.owner, data })); } catch { /* storage full: merge still works without it */ } }
const remoteStamp = () => getBase()?.updatedAt || 0;
const localChanged = () => state.updatedAt !== remoteStamp();

/* ---- merge ---- */
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
function pick(b, l, r, localWins) {
  const lc = !same(l, b), rc = !same(r, b);
  return !lc ? r : !rc ? l : localWins ? l : r;   // undefined = deleted
}
function mergeList(b, l = [], r = [], lw) {
  const B = b ? new Map(b.map(x => [x.id, x])) : null, L = new Map(l.map(x => [x.id, x])), R = new Map(r.map(x => [x.id, x]));
  const ids = [...new Set([...r.map(x => x.id), ...l.map(x => x.id)])], out = [];
  for (const id of ids) {
    // with no base we cannot tell "deleted there" from "new here", so keep it
    const v = B ? pick(B.get(id), L.get(id), R.get(id), lw) : (lw ? L.get(id) ?? R.get(id) : R.get(id) ?? L.get(id));
    if (v !== undefined) out.push(v);
  }
  return out;
}
function mergeMap(b, l = {}, r = {}, lw) {
  const out = {};
  for (const k of new Set([...Object.keys(r), ...Object.keys(l)])) {
    const v = b ? pick(b[k], l[k], r[k], lw) : (lw ? l[k] ?? r[k] : r[k] ?? l[k]);
    if (v !== undefined) out[k] = v;
  }
  return out;
}
const LISTS = ['routines', 'tasks', 'goals'];
const MAPS = ['done', 'overrides', 'reflections', 'focus', 'days', 'sleep', 'reminded', 'settings'];
export function merge(base, local, remote) {
  const lw = (local.updatedAt || 0) >= (remote.updatedAt || 0);
  const out = lw ? { ...remote, ...local } : { ...local, ...remote };
  // things deleted on either device stay deleted (kept 90 days)
  const gone = { ...(remote.deleted || {}), ...(local.deleted || {}) }, cut = Date.now() - 90 * 864e5;
  for (const k of Object.keys(gone)) if (gone[k] < cut) delete gone[k];
  out.deleted = gone;
  for (const k of LISTS) out[k] = mergeList(base?.[k], local[k], remote[k], lw).filter(x => !gone[x.id]);
  for (const k of MAPS) out[k] = mergeMap(base?.[k] || (base ? {} : null), local[k], remote[k], lw);
  out.gcalDeletes = [...new Set([...(remote.gcalDeletes || []), ...(local.gcalDeletes || [])])];
  out.updatedAt = Math.max(Date.now(), (local.updatedAt || 0) + 1, (remote.updatedAt || 0) + 1);
  return out;
}

/** Turn Google's error into words a person can act on. */
async function fail(what, r) {
  let msg = '';
  try { msg = (await r.json()).error?.message || ''; } catch { /* no details */ }
  if (/has not been used|is disabled|accessNotConfigured/i.test(msg)) return new Error('Google Drive API is off. Turn it on in Google Cloud Console (APIs → Google Drive API → Enable).');
  if (r.status === 403 && /insufficient|scope/i.test(msg)) return new Error('Drive was not allowed. Sign out, sign in again and tick the Drive box.');
  return new Error(`Drive ${what} failed (${r.status})${msg ? ': ' + msg : ''}`);
}

/* ---- Drive file ---- */
async function findFile() {
  const q = new URLSearchParams({ spaces: 'appDataFolder', q: `name='${NAME}'`, fields: 'files(id,appProperties)', pageSize: '1' });
  const res = await authFetch(`${FILES}?${q}`);
  if (!res.ok) throw await fail('read', res);
  const j = await res.json();
  const f = j.files?.[0];
  if (!f) return null;
  fileId = f.id;
  return { id: f.id, stamp: Number(f.appProperties?.updatedAt || 0) };
}

async function readFile() {
  const r = await authFetch(`${FILES}/${fileId}?alt=media`);
  if (!r.ok) throw await fail('read', r);
  return r.json();
}

function payload() {
  const { timer: _t, ...data } = state;   // a running focus timer stays on its own device
  return data;
}

async function writeFile() {
  const data = payload(), body = JSON.stringify(data);
  const meta = { name: NAME, mimeType: 'application/json', appProperties: { updatedAt: String(state.updatedAt) } };
  if (!fileId) {
    const b = 'tk' + Math.random().toString(36).slice(2);
    const multipart = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ ...meta, parents: ['appDataFolder'] })}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${b}--`;
    const r = await authFetch(`${UPLOAD}?uploadType=multipart&fields=id`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${b}` }, body: multipart });
    if (!r.ok) throw await fail('save', r);
    fileId = (await r.json()).id;
  } else {
    let r = await authFetch(`${UPLOAD}/${fileId}?uploadType=media`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body });
    if (!r.ok) throw await fail('save', r);
    r = await authFetch(`${FILES}/${fileId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ appProperties: meta.appProperties }) });
    if (!r.ok) throw await fail('save', r);
  }
  setBase(data);
}

function take(data) {
  const timer = state.timer;
  replaceState({ ...data, timer });
  setBase(payload());
  onChange();
}

/**
 * The one sync step: read what is on Drive, combine it with this device's changes, write back if needed.
 * Runs after sign-in, a moment after every change, on focus and every 30 seconds.
 */
async function syncNow() {
  const f = await findFile();
  if (!f) { await writeFile(); return; }
  const remoteNew = f.stamp !== remoteStamp(), mine = localChanged();
  if (!remoteNew && !mine) return;                                   // nothing new anywhere
  if (!remoteNew) { await writeFile(); return; }                      // only this device changed
  const remote = await readFile();
  if (!mine) { take({ ...remote, owner: state.owner }); return; }     // only the other device changed
  take({ ...merge(getBase(), payload(), remote), owner: state.owner }); // both changed: combine them
  await writeFile();
}

async function run(fn) {
  if (busy) { again = true; return; }
  busy = true; sync.state = 'syncing'; onChange(true);
  try { await fn(); sync.state = 'ok'; sync.at = new Date(); sync.error = null; }
  catch (e) { sync.state = 'error'; sync.error = e.message; }
  finally {
    busy = false; onChange(true);
    if (again) { again = false; queuePush(); }
  }
}

/**
 * After signing in. Each Google account has its own TasKing data.
 * - same account as before on this device: both copies are merged;
 * - another account's data on this device: it is put away and this account's data is loaded;
 * - first sign-in here: whichever side has something wins; if both do, `ask()` lets the person choose.
 */
export function start(ask) {
  if (!ready()) { sync.state = gcal.connected ? 'nodrive' : 'off'; return Promise.resolve(); }
  return run(async () => {
    const email = gcal.user?.email || '';
    if (state.owner && email && state.owner !== email) { localStorage.removeItem(BASE_KEY); take({ ...seed(), owner: email }); }
    if (state.owner && state.owner === email) { await syncNow(); return; }
    const f = await findFile();
    if (!f) { state.owner = email; save(true); await writeFile(); return; }
    const remote = await readFile();
    const useGoogle = !hasData(state) ? true : !hasData(remote) ? false : (await ask()) === 'google';
    if (useGoogle) take({ ...remote, owner: email });
    else { state.owner = email; save(true); await writeFile(); }
  });
}

/** Send anything not yet saved to Drive right now (before signing out). */
export async function flush() {
  clearTimeout(timer);
  if (ready() && state.owner) { try { await syncNow(); } catch { /* keep the local copy */ } }
}
/** Signed out: this device goes back to an empty planner (the data stays in that Google account). */
export function forget() { fileId = null; localStorage.removeItem(BASE_KEY); replaceState(seed()); sync.state = 'off'; sync.at = null; }

/** Called on every real change: send it to Drive a moment later. */
export function queuePush() {
  if (!ready() || !state.owner) return;
  clearTimeout(timer);
  timer = setTimeout(() => run(syncNow), 1500);
}

/** Look for changes made on another device (on focus and every 30 seconds). */
export function pull() {
  if (!ready() || !state.owner || busy) return;
  run(syncNow);
}
setInterval(pull, 30000);
addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') pull(); });
addEventListener('focus', pull);
