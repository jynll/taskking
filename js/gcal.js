// Google Calendar connection (runs fully in the browser with Google Identity Services).
import { state, save } from './store.js';
import { iso, fromIso, addDays, hm } from './dates.js';
import { firstOccurrence, timeGroups, hasDayTimes, timeOn } from './schedule.js';
import { CLIENT_ID } from './config.js';

const CAL_SCOPE = 'https://www.googleapis.com/auth/calendar.events', DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const SCOPE = `openid email profile ${CAL_SCOPE} ${DRIVE_SCOPE}`;
/** The Client ID in use: the one built into TasKing, or one typed in the setup window. */
export const clientId = () => state.settings.clientId || CLIENT_ID;
const API = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const BYDAY = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

export const gcal = { events: {}, connected: false, lastSync: null, error: null, busy: false, user: null, drive: false };
let token = null, exp = 0;
// remembered on this device: the Google account that signed in last (so TasKing can reconnect by itself)
export const account = () => { try { return JSON.parse(localStorage.getItem('tk.acct')); } catch { return null; } };

try {
  const t = JSON.parse(localStorage.getItem('tk.tok'));
  if (t && t.exp > Date.now()) { token = t.token; exp = t.exp; gcal.connected = true; gcal.drive = !!t.drive; gcal.user = account(); }
} catch { /* no saved session */ }

function loadGis() {
  return new Promise((res, rej) => {
    if (window.google?.accounts?.oauth2) return res();
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.onload = () => res();
    s.onerror = () => rej(new Error('Could not load Google sign-in. Check your internet connection.'));
    document.head.appendChild(s);
  });
}

/** Sign in with Google. `quiet` = the person already allowed TasKing, so Google only flashes and closes. */
export async function connect({ quiet = false } = {}) {
  if (!clientId()) throw new Error('Add your Google Client ID first.');
  await loadGis();
  const hint = account()?.email;
  await new Promise((res, rej) => {
    const client = google.accounts.oauth2.initTokenClient({
      client_id: clientId(),
      scope: SCOPE,
      include_granted_scopes: true,
      ...(quiet && hint ? { login_hint: hint } : {}),
      callback: r => {
        if (r.error) return rej(new Error(r.error_description || r.error));
        if (!google.accounts.oauth2.hasGrantedAllScopes(r, CAL_SCOPE)) return rej(new Error('TasKing needs permission to your Google Calendar. Tick the Calendar box when Google asks.'));
        token = r.access_token;
        exp = Date.now() + (Number(r.expires_in || 3600) - 60) * 1000;
        gcal.drive = google.accounts.oauth2.hasGrantedAllScopes(r, DRIVE_SCOPE);
        localStorage.setItem('tk.tok', JSON.stringify({ token, exp, drive: gcal.drive }));
        gcal.connected = true; gcal.error = null;
        res();
      },
      error_callback: e => rej(new Error(e?.type === 'popup_closed' ? 'The Google window was closed.' : e?.type === 'popup_failed_to_open' ? 'Your browser blocked the Google window. Allow pop-ups for TasKing.' : e?.message || 'Google sign-in was closed.')),
    });
    // signing in by hand: always let the person pick which Google account to use
    client.requestAccessToken(quiet ? { prompt: '' } : { prompt: 'select_account' });
  });
  try {
    const u = await (await authFetch('https://www.googleapis.com/oauth2/v3/userinfo')).json();
    gcal.user = { email: u.email, name: u.name || u.email, picture: u.picture || '' };
    localStorage.setItem('tk.acct', JSON.stringify(gcal.user));
  } catch { gcal.user = account(); }
}

/** Sign out on this device (your data stays in your Google account). */
export function disconnect() {
  if (token && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(token, () => {});
  token = null; gcal.connected = false; gcal.events = {}; gcal.lastSync = null; gcal.user = null; gcal.drive = false;
  localStorage.removeItem('tk.tok'); localStorage.removeItem('tk.acct');
}

function expired() {
  gcal.connected = false; token = null; localStorage.removeItem('tk.tok');
  return new Error('Google session ended. Tap to reconnect.');
}
export const tokenValid = () => !!token && Date.now() < exp;
/** ms left before Google's sign-in (1 hour) runs out. */
export const tokenLeft = () => (token ? exp - Date.now() : 0);
export function markExpired() { expired(); }

/** fetch() with the Google sign-in attached. */
export async function authFetch(url, opt = {}) {
  if (!tokenValid()) throw expired();
  const r = await fetch(url, { ...opt, headers: { Authorization: 'Bearer ' + token, ...(opt.headers || {}) } });
  if (r.status === 401) throw expired();
  return r;
}

async function api(url, opt = {}) {
  const r = await authFetch(url, { ...opt, headers: { 'Content-Type': 'application/json' } });
  if (r.status === 204) return null;
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    const err = new Error(j.error?.message || `Google error ${r.status}`); err.status = r.status; throw err;
  }
  return r.json();
}

/** Read Google events (not created by TasKing) in [from, to). */
export async function fetchRange(from, to) {
  const q = new URLSearchParams({ timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: '2500' });
  const d = await api(API + '?' + q);
  const ev = {};
  const add = (k, x) => (ev[k] ??= []).push(x);
  for (const e of d.items || []) {
    if (e.status === 'cancelled' || e.extendedProperties?.private?.taskking) continue;
    const name = e.summary || '(No title)';
    if (e.start.date) {
      for (let x = fromIso(e.start.date), end = fromIso(e.end.date); x < end; x = addDays(x, 1))
        add(iso(x), { kind: 'gcal', id: e.id, key: e.id + iso(x), name, allDay: true, link: e.htmlLink });
    } else {
      const s = new Date(e.start.dateTime), en = new Date(e.end.dateTime);
      add(iso(s), { kind: 'gcal', id: e.id, key: e.id, name, start: hm(s), end: iso(en) === iso(s) ? hm(en) : '24:00', link: e.htmlLink });
    }
  }
  gcal.events = ev; gcal.lastSync = new Date(); gcal.error = null;
}

function rrule(r) {
  const until = r.until ? ';UNTIL=' + r.until.replace(/-/g, '') + 'T235959Z' : '';
  switch (r.repeat) {
    case 'daily': return 'RRULE:FREQ=DAILY' + until;
    case 'weekdays': return 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR' + until;
    case 'weekly': return 'RRULE:FREQ=WEEKLY;BYDAY=' + [...r.days].sort().map(d => BYDAY[d]).join(',') + until;
    case 'monthly': return 'RRULE:FREQ=MONTHLY;BYMONTHDAY=' + Number(r.monthDay) + until;
  }
}

function body(name, date, start, end, { nudges = [], notes = '', ...extra } = {}) {
  const mins = [...new Set([...(state.settings.remindMins ? [state.settings.remindMins] : []), ...nudges.map(n => n.mins)])].slice(0, 5);
  const overnight = end === '24:00' || end <= start;
  const endDate = overnight ? iso(addDays(fromIso(date), 1)) : date;
  return {
    summary: name,
    start: { dateTime: `${date}T${start}:00`, timeZone: TZ },
    end: { dateTime: `${endDate}T${end === '24:00' ? '00:00' : end}:00`, timeZone: TZ },
    extendedProperties: { private: { taskking: '1' } },
    reminders: mins.length ? { useDefault: false, overrides: mins.map(m => ({ method: 'popup', minutes: m })) } : { useDefault: true },
    ...(nudges.length || notes ? { description: [notes, nudges.length ? '🦉 Reminders from TasKing:\n' + nudges.map(n => `• ${n.mins ? `${n.mins >= 60 && n.mins % 60 === 0 ? n.mins / 60 + ' h' : n.mins + ' min'} before` : 'At the start'}: ${n.text}`).join('\n') : ''].filter(Boolean).join('\n\n') } : {}),
    ...extra,
  };
}

async function upsert(item, b) {
  if (item.gcalId) {
    try { await api(`${API}/${encodeURIComponent(item.gcalId)}`, { method: 'PUT', body: JSON.stringify(b) }); return; }
    catch (e) { if (e.status !== 404 && e.status !== 410) throw e; }
  }
  const res = await api(API, { method: 'POST', body: JSON.stringify(b) });
  item.gcalId = res.id;
}

async function remove(id) {
  try { await api(`${API}/${encodeURIComponent(id)}`, { method: 'DELETE' }); }
  catch (e) { if (e.status !== 404 && e.status !== 410) throw e; }
}

/** Google can't give one repeating event different times per day, so a routine whose days differ becomes one event per time. */
async function syncRoutine(r) {
  r.gcalMore ||= {};
  if (!r.sync || !r.active) {
    if (r.gcalId) { await remove(r.gcalId); r.gcalId = null; }
    for (const id of Object.values(r.gcalMore)) await remove(id);
    r.gcalMore = {}; r.dirty = false; return;
  }
  const name = (r.priority ? '★ ' : '') + r.name;
  if (!hasDayTimes(r)) {
    await upsert(r, body(name, iso(firstOccurrence(r)), r.start, r.end, { recurrence: [rrule(r)], nudges: r.nudges }));
  } else {
    const keep = {};
    for (const g of timeGroups(r)) {
      const part = { ...r, repeat: 'weekly', days: g.days };
      if (g.usual) {
        if (!g.days.length) { if (r.gcalId) { await remove(r.gcalId); r.gcalId = null; } continue; }
        await upsert(r, body(name, iso(firstOccurrence(part)), g.start, g.end, { recurrence: [rrule(part)], nudges: r.nudges }));
      } else {
        const k = `${g.start}-${g.end}`, holder = { gcalId: r.gcalMore[k] || null };
        await upsert(holder, body(name, iso(firstOccurrence(part)), g.start, g.end, { recurrence: [rrule(part)], nudges: r.nudges }));
        keep[k] = holder.gcalId;
      }
    }
    for (const [k, id] of Object.entries(r.gcalMore)) if (!keep[k]) await remove(id);
    r.gcalMore = keep;
  }
  if (!hasDayTimes(r)) { for (const id of Object.values(r.gcalMore)) await remove(id); r.gcalMore = {}; }
  r.dirty = false;
}

/** Which Google event holds this routine's day. */
function eventFor(r, date) {
  if (!hasDayTimes(r)) return r.gcalId;
  const t = timeOn(r, fromIso(date));
  return t.start === r.start && t.end === r.end ? r.gcalId : r.gcalMore?.[`${t.start}-${t.end}`];
}

async function syncTask(t) {
  if (!t.sync) { if (t.gcalId) { await remove(t.gcalId); t.gcalId = null; } t.dirty = false; return; }
  await upsert(t, body((t.done ? '✓ ' : '') + (t.priority ? '★ ' : '') + t.name, t.date, t.start, t.end, { nudges: t.nudges, notes: t.notes || '' }));
  t.dirty = false;
}

/** A goal step: an all-day event, or a timed one when the step has a time. */
async function syncStep(g, st) {
  if (g.sync === false || !st.date) { if (st.gcalId) { await remove(st.gcalId); st.gcalId = null; } st.dirty = false; return; }
  const name = `${st.done ? '✓ ' : ''}🎯 ${st.name} · ${g.name}`;
  const b = st.start && st.end ? body(name, st.date, st.start, st.end, { colorId: '5' })
    : { summary: name, start: { date: st.date }, end: { date: iso(addDays(fromIso(st.date), 1)) }, colorId: '5', extendedProperties: { private: { taskking: '1' } } };
  await upsert(st, b);
  st.dirty = false;
}

/** One day of a routine was moved: change just that occurrence in Google. */
async function syncOverride(key, o) {
  const [rid, orig] = key.split('|');
  const r = state.routines.find(x => x.id === rid);
  const evId = r && eventFor(r, orig);
  if (!r || !evId || !r.sync || !r.active) { o.dirty = false; return; }
  const q = new URLSearchParams({ timeMin: fromIso(orig).toISOString(), timeMax: addDays(fromIso(orig), 1).toISOString(), maxResults: '5' });
  const res = await api(`${API}/${encodeURIComponent(evId)}/instances?${q}`);
  const inst = (res.items || []).find(i => i.status !== 'cancelled');
  if (inst) {
    const b = body((r.priority ? '★ ' : '') + r.name, o.date, o.start, o.end, { nudges: r.nudges });
    await api(`${API}/${encodeURIComponent(inst.id)}`, { method: 'PATCH', body: JSON.stringify({ start: b.start, end: b.end }) });
  }
  o.dirty = false;
}

/** Push every change made in TasKing to Google Calendar. */
export async function syncAll() {
  if (!gcal.connected || gcal.busy) return;
  gcal.busy = true;
  try {
    while (state.gcalDeletes.length) { await remove(state.gcalDeletes[0]); state.gcalDeletes.shift(); save(); }
    for (const r of state.routines) if (r.dirty || (r.sync && r.active && !r.gcalId)) {
      await syncRoutine(r);
      for (const k in state.overrides) if (k.startsWith(r.id + '|')) state.overrides[k].dirty = true;   // re-apply moved days
      save();
    }
    for (const [k, o] of Object.entries(state.overrides || {})) if (o.dirty) { await syncOverride(k, o); save(); }
    for (const t of state.tasks) if (t.dirty || (t.sync && !t.gcalId)) { await syncTask(t); save(); }
    for (const g of state.goals || []) for (const st of g.steps) if (st.dirty || (st.date && g.sync !== false && !st.gcalId)) { await syncStep(g, st); save(); }
    gcal.lastSync = new Date(); gcal.error = null;
  } catch (e) { gcal.error = e.message; throw e; }
  finally { gcal.busy = false; }
}
