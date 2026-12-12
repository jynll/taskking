// Keeps TaskKing's data the same on every device, through a hidden file in the person's own Google Drive
// (the "app data" folder: only TaskKing can see it, and it does not show in their Drive).
import { state, save, replaceState, seed, hasData } from './store.js';
import { gcal, authFetch, tokenValid } from './gcal.js';

const FILES = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const NAME = 'taskking.json';

export const sync = { state: 'off', at: null, error: null };   // off | syncing | ok | error
let fileId = null, remoteStamp = 0, timer = null, busy = false, onChange = () => {};

export function onRemoteChange(fn) { onChange = fn; }
const ready = () => gcal.connected && gcal.drive && tokenValid();

async function findFile() {
  const q = new URLSearchParams({ spaces: 'appDataFolder', q: `name='${NAME}'`, fields: 'files(id,appProperties)', pageSize: '1' });
  const j = await (await authFetch(`${FILES}?${q}`)).json();
  const f = j.files?.[0];
  if (!f) return null;
  fileId = f.id;
  return { id: f.id, stamp: Number(f.appProperties?.updatedAt || 0) };
}

async function readFile() {
  const r = await authFetch(`${FILES}/${fileId}?alt=media`);
  if (!r.ok) throw new Error(`Drive read failed (${r.status})`);
  return r.json();
}

function payload() {
  const { timer: _t, ...data } = state;   // a running focus timer stays on its own device
  return data;
}

async function writeFile() {
  const body = JSON.stringify(payload());
  const meta = { name: NAME, mimeType: 'application/json', appProperties: { updatedAt: String(state.updatedAt) } };
  if (!fileId) {
    const b = 'tk' + Math.random().toString(36).slice(2);
    const multipart = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ ...meta, parents: ['appDataFolder'] })}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${b}--`;
    const r = await authFetch(`${UPLOAD}?uploadType=multipart&fields=id`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${b}` }, body: multipart });
    if (!r.ok) throw new Error(`Drive save failed (${r.status})`);
    fileId = (await r.json()).id;
  } else {
    let r = await authFetch(`${UPLOAD}/${fileId}?uploadType=media`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body });
    if (!r.ok) throw new Error(`Drive save failed (${r.status})`);
    r = await authFetch(`${FILES}/${fileId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ appProperties: meta.appProperties }) });
    if (!r.ok) throw new Error(`Drive save failed (${r.status})`);
  }
  remoteStamp = state.updatedAt;
}

function take(data) {
  const timer = state.timer;
  replaceState({ ...data, timer });
  remoteStamp = state.updatedAt;
  onChange();
}

async function run(fn) {
  if (busy) return;
  busy = true; sync.state = 'syncing'; onChange(true);
  try { await fn(); sync.state = 'ok'; sync.at = new Date(); sync.error = null; }
  catch (e) { sync.state = 'error'; sync.error = e.message; }
  finally { busy = false; onChange(true); }
}

/**
 * After signing in. Each Google account has its own TaskKing data. Decides which copy wins:
 * - same account as before on this device: the newer copy wins;
 * - another account's data on this device: it is put away and this account's data is loaded;
 * - first sign-in here: whichever side has something wins; if both do, `ask()` lets the person choose.
 */
export function start(ask) {
  if (!ready()) { sync.state = gcal.connected ? 'nodrive' : 'off'; return Promise.resolve(); }
  return run(async () => {
    const email = gcal.user?.email || '';
    if (state.owner && email && state.owner !== email) take({ ...seed(), owner: email });   // another person's data on this device
    const f = await findFile();
    if (!f) { state.owner = email; save(); await writeFile(); return; }
    const sameOwner = state.owner && state.owner === email;
    let useGoogle, remote = null;
    if (sameOwner) useGoogle = f.stamp > state.updatedAt;
    else {
      remote = await readFile();
      useGoogle = !hasData(state) ? true : !hasData(remote) ? false : (await ask()) === 'google';
    }
    if (useGoogle) { take({ ...(remote || await readFile()), owner: email }); }
    else { state.owner = email; save(true); await writeFile(); }
  });
}

/** Send anything not yet saved to Drive right now (before signing out). */
export async function flush() {
  clearTimeout(timer);
  if (ready() && state.owner) { try { await writeFile(); } catch { /* keep the local copy */ } }
}
/** Signed out: this device goes back to an empty planner (the data stays in that Google account). */
export function forget() { fileId = null; remoteStamp = 0; replaceState(seed()); sync.state = 'off'; sync.at = null; }

/** Called on every real change: send it to Drive a moment later. */
export function queuePush() {
  if (!ready() || !state.owner) return;
  clearTimeout(timer);
  timer = setTimeout(() => run(async () => { if (!fileId) await findFile(); await writeFile(); }), 1500);
}

/** Look for changes made on another device (on focus and every minute). */
export function pull() {
  if (!ready() || !state.owner || busy) return;
  run(async () => {
    const f = await findFile();
    if (f && f.stamp > state.updatedAt && f.stamp !== remoteStamp) take({ ...(await readFile()), owner: state.owner });
  });
}
setInterval(pull, 60000);
addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') pull(); });
