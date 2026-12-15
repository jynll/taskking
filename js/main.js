import { state, save, uid, onSave } from './store.js';
import * as D from './dates.js';
import { routineOn, repeatLabel, CATS, timeOn, routineDays, hasDayTimes } from './schedule.js';
import { gcal, connect, disconnect, fetchRange, syncAll, clientId, account, tokenLeft, markExpired } from './gcal.js';
import { sync, start as startDrive, queuePush, onRemoteChange, flush, forget } from './drive.js';
import { CLIENT_ID } from './config.js';
import { owlSVG } from './owl.js';
import * as T from './timer.js';
import { cleanText, summarizeDay, MOODS } from './ai.js';
import { listen, speechSupported, NO_VOICE } from './voice.js';
import { goalProgress, daysLeft, suggestSteps } from './goals.js';
import { parseCommand } from './command.js';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isMobile = () => matchMedia('(max-width:860px)').matches;
const pxPerHour = () => isMobile() ? 44 : 48;

let view = 'month';
let cur = D.today();          // the date the calendar is looking at
let pMode = 'week', pAnchor = null;
let rkDays = 14;   // Routines page: how many days the "kept" grid shows   // which week / month the Progress page shows
const REM_OPTS = [[0, 'Off'], [5, '5 min'], [10, '10 min'], [15, '15 min'], [30, '30 min'], [60, '1 hour']];

/* ---- custom reminders ("nudges"): your own words, at the time you pick, delivered by King the owl ---- */
const NUDGE_WHEN = [[0, 'When it starts'], [5, '5 min before'], [10, '10 min before'], [15, '15 min before'], [30, '30 min before'], [45, '45 min before'],
  [60, '1 hour before'], [90, '1½ hours before'], [120, '2 hours before'], [180, '3 hours before'], [240, '4 hours before'], [480, '8 hours before'], [1440, '1 day before']];
const NUDGE_IDEAS = {
  health: [[60, 'Eat a heavy meal 🍗'], [30, 'Drink a glass of water 💧'], [45, 'Pack your gym bag 🎒'], [10, 'Stretch and warm up 🧘']],
  work: [[10, 'Close distracting tabs 🔕'], [15, 'Get your coffee ☕'], [5, 'Write 1 goal for this session ✍️']],
  focus: [[10, 'Phone on silent 🔕'], [5, 'Clear your desk 🧹'], [15, 'Get water and a snack 🍎']],
  faith: [[60, 'Get dressed and ready 👔'], [30, 'Leave the house now 🚶']],
  family: [[30, 'Prepare their things 🎒'], [15, 'Start the car 🚗']],
  other: [[15, 'Get ready, you’ve got this! 💪'], [5, 'Phone on silent 🔕']],
};
const whenLabel = m => (NUDGE_WHEN.find(o => o[0] === m) || [m, `${fmtMins(m)} before`])[1];
function nudgeRow(n = { mins: 60, text: '' }) {
  const opts = NUDGE_WHEN.some(o => o[0] === n.mins) ? NUDGE_WHEN : [...NUDGE_WHEN, [n.mins, whenLabel(n.mins)]];
  return `<div class="nrow"><select aria-label="When">${opts.map(([v, l]) => `<option value="${v}"${v === n.mins ? ' selected' : ''}>${l}</option>`).join('')}</select>
    <input type="text" maxlength="90" value="${esc(n.text)}" placeholder="What should King tell you? e.g. Eat a heavy meal 🍗"><button type="button" class="ib" data-rmn aria-label="Remove">✕</button></div>`;
}
function nudgesField(list = []) {
  return `<div class="nfield"><label class="l">🦉 Custom reminders <span class="note">King reminds you in your own words</span></label>
    <div id="nlist">${list.map(nudgeRow).join('')}</div>
    <div class="nideas" id="nideas"></div>
    <button type="button" class="btn ghost sm" data-addn>＋ Add a reminder</button></div>`;
}
function wireNudges(card, catOf) {
  const list = card.querySelector('#nlist'), ideas = card.querySelector('#nideas');
  const add = n => { list.insertAdjacentHTML('beforeend', nudgeRow(n)); const r = list.lastElementChild; r.classList.add('new'); return r; };
  const drawIdeas = () => {
    const have = new Set([...list.querySelectorAll('input')].map(i => i.value.trim()));
    const pool = (NUDGE_IDEAS[catOf()] || NUDGE_IDEAS.other).filter(([, t]) => !have.has(t));
    ideas.innerHTML = pool.length ? `<span>Ideas:</span>${pool.map(([m, t]) => `<button type="button" data-idea="${m}">${esc(t)}</button>`).join('')}` : '';
  };
  card.querySelector('[data-addn]').onclick = () => add().querySelector('input').focus();
  card.addEventListener('click', e => {
    const rm = e.target.closest('[data-rmn]'); if (rm) { rm.parentElement.remove(); drawIdeas(); return; }
    const idea = e.target.closest('[data-idea]'); if (idea) { add({ mins: Number(idea.dataset.idea), text: idea.textContent }); drawIdeas(); return; }
    if (e.target.closest('.chips')) setTimeout(drawIdeas, 0);
  });
  list.addEventListener('input', drawIdeas);
  drawIdeas();
}
const readNudges = card => [...card.querySelectorAll('#nlist .nrow')].map(r => ({ mins: Number(r.querySelector('select').value), text: r.querySelector('input').value.trim() }))
  .filter(n => n.text).sort((a, b) => b.mins - a.mins);

/* ------------------------------------------------------------------ data */

/** Days from date b to date a (yyyy-mm-dd). */
const dayDiff = (a, b) => Math.round((D.fromIso(a) - D.fromIso(b)) / 864e5);
function routinesOn(d) {
  const s = D.iso(d), out = [], ov = state.overrides;
  // a routine day can be moved on its own (drag in week/day view): state.overrides["id|originalDate"]
  const mk = (r, orig, o) => {
    const key = `${r.id}|${orig}`, u = timeOn(r, D.fromIso(orig));
    return { kind: 'routine', id: r.id, key, orig, moved: !!o && (o.date !== orig || o.start !== u.start || o.end !== u.end), name: r.name, cat: r.category,
      start: o ? o.start : u.start, end: o ? o.end : u.end, priority: r.priority, done: !!state.done[key], rep: repeatLabel(r), nudges: r.nudges || [], linkGoal: goalOf(r)?.name || '' };
  };
  for (const r of state.routines) if (routineOn(r, d)) { const o = ov[`${r.id}|${s}`]; if (!o || o.date === s) out.push(mk(r, s, o)); }
  for (const [k, o] of Object.entries(ov)) {
    if (o.date !== s) continue;
    const i = k.lastIndexOf('|'), rid = k.slice(0, i), orig = k.slice(i + 1);
    if (orig === s) continue;
    const r = state.routines.find(x => x.id === rid);
    if (r && routineOn(r, D.fromIso(orig))) out.push(mk(r, orig, o));
  }
  return out;
}
/** Where a goal step sits inside its linked routine: minutes from the start of the routine's day (can pass midnight). */
function stepInRoutine(st, host) {
  const rs = D.toMin(host.start), rl = lenOf(host);
  const len = Math.min(Math.max(st.pos?.len || 60, 15), rl), off = Math.min(Math.max(st.pos?.off || 0, 0), rl - len);
  return { a: rs + off, len };
}
function itemsFor(d) {
  const s = D.iso(d), out = routinesOn(d), y = D.iso(D.addDays(d, -1));
  let yRoutines = null;
  for (const t of state.tasks) if (t.date === s) out.push({
    kind: 'task', id: t.id, key: t.id, orig: t.date, name: t.name, cat: t.category, notes: t.notes || '',
    start: t.start, end: t.end, priority: t.priority, done: !!t.done, nudges: t.nudges || [],
  });
  for (const g of state.goals) for (const st of g.steps) {
    if (st.date !== s && st.date !== y) continue;
    const it = { kind: 'goal', id: st.id, gid: g.id, key: 'gs:' + st.id, orig: st.date, name: st.name, goal: g.name, cat: 'goal',
      start: st.start || '', end: st.end || '', allDay: !st.start, done: !!st.done };
    const linked = !st.start && g.routineId;
    if (st.date === y) {   // yesterday's step placed after midnight inside an overnight routine shows today
      if (!linked) continue;
      const host = (yRoutines ||= routinesOn(D.fromIso(y))).find(x => x.id === g.routineId); if (!host) continue;
      const p = stepInRoutine(st, host); if (p.a < 1440) continue;
      out.push(Object.assign(it, { start: D.fromMin(p.a - 1440), end: D.fromMin(Math.min(p.a + p.len - 1440, 1439)), allDay: false, inRoutine: host.key, hostDate: y }));
      continue;
    }
    const host = linked && out.find(x => x.kind === 'routine' && x.id === g.routineId);
    if (host) {   // placed inside the routine
      const p = stepInRoutine(st, host); if (p.a >= 1440) continue;   // shown on the next day
      Object.assign(it, { start: D.fromMin(p.a), end: D.fromMin((p.a + p.len) % 1440), allDay: false, inRoutine: host.key, hostDate: s });
    }
    out.push(it);
  }
  for (const e of gcal.events[s] || []) out.push({ ...e, key: 'g:' + e.id, cat: 'gcal' });
  for (const i of out) { i.focusMin = state.focus[i.key] || 0; i.refl = state.reflections[i.key] || null; }
  return out.sort((a, b) => (b.allDay ? 1 : 0) - (a.allDay ? 1 : 0) || D.toMin(a.start || '00:00') - D.toMin(b.start || '00:00'));
}
/** The focus timer is only for Focus items (and goal steps). */
const canTime = i => i && (i.cat === 'focus' || i.kind === 'goal');
/** A day's to-do list: steps placed after midnight inside that night's routine count for this day, not the next. */
function todoFor(d) {
  const s = D.iso(d), n = D.iso(D.addDays(d, 1));
  return [...itemsFor(d).filter(i => !i.hostDate || i.hostDate === s),
    ...itemsFor(D.fromIso(n)).filter(i => i.hostDate === s).map(i => ({ ...i, showDate: n }))];
}
/** When a goal step is planned, as text. */
function stepWhen(g, st) {
  if (!st.date) return 'Not on the calendar';
  if (st.start) return `${fmtDay(st.date)} · ${D.fmt12(st.start)}`;
  const host = g.routineId && routinesOn(D.fromIso(st.date)).find(x => x.id === g.routineId);
  if (!host) return `${fmtDay(st.date)} · all day`;
  const p = stepInRoutine(st, host);
  return `${fmtDay(st.date)}${p.a >= 1440 ? ' night' : ''} · ${D.fmt12(D.fromMin(p.a % 1440))} – ${D.fmt12(D.fromMin((p.a + p.len) % 1440))}`;
}
const findItem = (key, date) => itemsFor(D.fromIso(date)).find(i => i.key === key);
const lenOf = i => { let m = D.toMin(i.end) - D.toMin(i.start); if (m <= 0) m += 1440; return m; };
const fmtMins = m => { const h = Math.floor(m / 60), r = m % 60; return h && r ? `${h}h ${r}m` : h ? `${h}h` : `${r}m`; };
// colors by kind: goal = yellow, routine = cyan (church in white text), own task = solid blue
const ROUTINE_TINT = { faith: 'rt-faith', youtube: 'rt-fblue', family: 'rt-family', health: 'rt-gym', work: 'rt-focus', focus: 'rt-fblue', home: 'rt-home' };
// routines are see-through glass; my own tasks use the same colours, filled in; a task with no category is white with blue writing
const clsOf = i => i.cat === 'gcal' ? 'c-gcal' : i.kind === 'goal' ? 'c-goal' : i.kind === 'routine' ? `c-cyan ${ROUTINE_TINT[i.cat] || ''}`
  : ROUTINE_TINT[i.cat] ? `c-cyan ${ROUTINE_TINT[i.cat]} tk` : 'c-cyan t-plain tk';
const goalOf = r => r.goalId && state.goals.find(g => g.id === r.goalId);
const isToday = date => date === D.iso(D.today());
const timeText = i => i.allDay ? 'All day' : `${D.fmt12(i.start)} – ${D.fmt12(i.end)}`;
const isLive = (i, d) => {
  if (i.allDay || !D.sameDay(d, D.today())) return false;
  const n = new Date(), m = n.getHours() * 60 + n.getMinutes();
  let e = D.toMin(i.end); if (e <= D.toMin(i.start)) e = 1440;
  return m >= D.toMin(i.start) && m < e && !i.done;
};

/* --------------------------------------------------------------- routing */

function parseHash() {
  const [v, date] = location.hash.slice(1).split('/');
  view = ['month', 'week', 'day', 'routines', 'goals', 'progress', 'reminders'].includes(v) ? v : (state.settings.lastCal || 'month');
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) cur = D.fromIso(date);
}
function go(v, d = cur) { cur = d; const h = `#${v}/${D.iso(d)}`; if (location.hash === h) render(); else location.hash = h; }
addEventListener('hashchange', () => { parseHash(); render(); });

/* ------------------------------------------------------------- rendering */

function render() {
  const cal = !['routines', 'goals', 'progress', 'reminders'].includes(view);
  if (cal && state.settings.lastCal !== view && !(isMobile() && view === 'day' && D.sameDay(cur, D.today()))) { state.settings.lastCal = view; save(true); }
  $$('[data-nav=cal]').forEach(a => a.href = `#${state.settings.lastCal || 'month'}/${D.iso(cur)}`);
  $('#app').classList.toggle('wide', !cal);
  $('#app').classList.toggle('noright', cal && !!state.settings.rightHidden);
  $$('.view').forEach(v => v.classList.toggle('on', v.id === 'v-' + view));
  $$('[data-v]').forEach(a => { a.classList.toggle('on', a.dataset.v === view); a.href = `#${a.dataset.v}/${D.iso(cur)}`; });
  $$('[data-nav]').forEach(a => a.classList.toggle('on',
    (a.dataset.nav === 'cal' && cal && !(isMobile() && view === 'day' && D.sameDay(cur, D.today()))) ||
    (a.dataset.nav === 'routines' && view === 'routines') || (a.dataset.nav === 'goals' && view === 'goals') || (a.dataset.nav === 'progress' && view === 'progress') || (a.dataset.nav === 'reminders' && view === 'reminders') ||
    (a.dataset.nav === 'today' && view === 'day' && D.sameDay(cur, D.today()))));
  const t = title(); $('#ttl').textContent = t; $('#mttl').textContent = t.replace(/\b(January|February|March|April|May|June|July|August|September|October|November|December|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b/g, w => w.slice(0, 3)); document.title = `${t} · TasKing`;
  if (view === 'month') renderMonth();
  if (view === 'week') renderWeek();
  if (view === 'day') renderDay();
  if (view === 'routines') renderRoutines();
  if (view === 'goals') renderGoals();
  if (view === 'progress') renderProgress();
  if (view === 'reminders') renderReminders();
  renderRemb();
  renderRight();
  renderGsync();
  maybeFetch();
}

function title() {
  if (view === 'month') return `${D.MONTHS[cur.getMonth()]} ${cur.getFullYear()}`;
  if (view === 'week') {
    const s = D.startOfWeek(cur), e = D.addDays(s, 6);
    return s.getMonth() === e.getMonth()
      ? `${D.MON3[s.getMonth()]} ${s.getDate()} – ${e.getDate()}, ${e.getFullYear()}`
      : `${D.MON3[s.getMonth()]} ${s.getDate()} – ${D.MON3[e.getMonth()]} ${e.getDate()}, ${e.getFullYear()}`;
  }
  if (view === 'day') return cur.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
  return view === 'goals' ? 'Goals' : view === 'progress' ? 'Progress' : view === 'reminders' ? 'Reminders' : 'Routines';
}

function monthRange() {
  const first = new Date(cur.getFullYear(), cur.getMonth(), 1);
  const start = D.startOfWeek(first);
  const days = new Date(cur.getFullYear(), cur.getMonth() + 1, 0).getDate();
  const rows = Math.ceil((D.wd(first) + days) / 7);
  return [start, D.addDays(start, rows * 7)];
}

function renderMonth() {
  const [start, end] = monthRange(), tdy = D.today();
  let h = '';
  for (let d = start; d < end; d = D.addDays(d, 1)) {
    const items = itemsFor(d), out = d.getMonth() !== cur.getMonth();
    const cls = ['cell', out && 'out', D.sameDay(d, tdy) && 'today', isMobile() && D.sameDay(d, cur) && !D.sameDay(d, tdy) && 'sel'].filter(Boolean).join(' ');
    h += `<button class="${cls}" data-act="pick-day" data-date="${D.iso(d)}"><span class="n">${d.getDate()}</span>`;
    const mine = items.filter(i => i.kind !== 'gcal');
    if (d <= tdy && D.iso(d) >= state.createdOn && mine.length && !out) {
      const dn = mine.filter(i => i.done).length, rf = mine.some(i => i.refl) || state.reflections[`day|${D.iso(d)}`] || state.days[D.iso(d)];
      h += `<span class="pct${dn === mine.length ? ' all' : ''}${rf ? ' rf' : ''}" title="${dn} of ${mine.length} done">${dn}/${mine.length}</span>`;
    }
    const max = 3;
    items.slice(0, max).forEach(i => h += `<span class="chip ${clsOf(i)}${i.done ? ' isdone' : ''}">${i.priority ? '★ ' : ''}${esc(i.name)}</span>`);
    if (items.length > max) h += `<span class="more">+${items.length - max} more</span>`;
    h += `<span class="dots">${items.slice(0, 6).map(i => `<i class="${clsOf(i)}"></i>`).join('')}</span></button>`;
  }
  $('#mgrid').innerHTML = h;
  // mobile: list of the selected day under the grid
  const items = todoFor(cur);
  $('#mdetail').innerHTML = `<div class="owlmini"><button class="o" data-act="owl-next" aria-label="Next message">${owlSVG(58)}</button><div class="bubble" id="owlmsg2">${owlHTML}</div></div><div class="lbl">${cur.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}${D.sameDay(cur, tdy) ? ' · Today' : ''}</div>`
    + (cur < tdy ? `<button class="btn ghost refl" data-act="past-day" data-date="${D.iso(cur)}">✦ See what you did · summary</button><button class="btn ghost refl" data-act="new-task" data-date="${D.iso(cur)}">＋ Add what you did</button>` : '')
    + (items.length ? items.map(i => taskRow(i, cur)).join('') : `<div class="empty">Nothing planned. Tap ＋ to add a task.</div>`);
}

function hoursCol(mid = '') {
  let h = '<div class="hrs">';
  for (let i = 0; i < 24; i++) h += `<div${i === 0 && mid ? ' class="mid"' : ''}>${i === 0 ? mid : D.fmt12(D.fromMin(i * 60))}</div>`;
  return h + '</div>';
}

/** Lay out timed items in side-by-side lanes when they overlap. */
function lanes(items) {
  const ev = items.filter(i => !i.allDay && i.start).map(i => {
    const s = D.toMin(i.start); let e = D.toMin(i.end || i.start); if (e <= s) e = 1440;
    return { ...i, s, e: Math.max(e, s + 20) };
  }).sort((a, b) => a.s - b.s || b.e - a.e);
  for (const x of ev) if (x.inRoutine) { const host = ev.find(r => r.kind === 'routine' && r.key === x.inRoutine && r.s <= x.s && x.s < r.e) || ev.find(r => r.kind === 'routine' && r.key === x.inRoutine); if (host) x.inside = host; }
  for (const x of ev) if (x.kind === 'task' || (x.kind === 'goal' && !x.inRoutine)) {
    const host = ev.find(r => r.kind === 'routine' && !r.cont === !x.cont && r.s <= x.s && x.e <= r.e && r.e - r.s > x.e - x.s);
    if (host) x.inside = host;
  }
  const outer = ev.filter(x => !x.inside);
  let group = [], gEnd = -1; const groups = [];
  for (const x of outer) { if (group.length && x.s >= gEnd) { groups.push(group); group = []; gEnd = -1; } group.push(x); gEnd = Math.max(gEnd, x.e); }
  if (group.length) groups.push(group);
  for (const g of groups) {
    const ends = [];
    for (const x of g) { let l = ends.findIndex(e => e <= x.s); if (l < 0) { l = ends.length; ends.push(0); } ends[l] = x.e; x.lane = l; }
    g.forEach(x => x.lanes = ends.length);
  }
  for (const x of ev) if (x.inside) { x.lane = x.inside.lane; x.lanes = x.inside.lanes; }
  return [...outer, ...ev.filter(x => x.inside)];
}

/** Items from the day before that run past midnight (e.g. 10 PM – 3 AM): shown again from 12 AM, still belonging to the first day. */
function carryOver(d) {
  const y = D.addDays(d, -1), yIso = D.iso(y);
  return itemsFor(y).filter(i => !i.allDay && i.start && i.end && D.toMin(i.end) < D.toMin(i.start) && D.toMin(i.end) > 0)
    .map(i => ({ ...i, cont: yIso, start: '00:00', realStart: i.start }));
}
/** Sleep for the night that starts on this date (bedtime this evening, wake-up next morning). */
const sleepFor = date => state.sleep?.[date] || state.settings.sleep || null;
function sleepBands(d) {
  const PX = pxPerHour(), s = sleepFor(D.iso(d)), y = sleepFor(D.iso(D.addDays(d, -1)));
  let h = '';
  const band = (a, b, txt) => b > a ? `<div class="sleepband" style="top:${a / 60 * PX}px;height:${(b - a) / 60 * PX}px">${txt ? `<span>${txt}</span>` : ''}</div>` : '';
  if (y) { const ys = D.toMin(y.start), ye = D.toMin(y.end); if (ye < ys) h += band(0, ye, ''); }
  if (s) { const a = D.toMin(s.start), b = D.toMin(s.end); h += b < a ? band(a, 1440, `😴 Sleep · ${D.fmt12(s.start)} – ${D.fmt12(s.end)}`) : band(a, b, `😴 Sleep · ${D.fmt12(s.start)} – ${D.fmt12(s.end)}`); }
  return h;
}

function column(d, label = '', opt = {}) {
  const PX = pxPerHour(), s = D.iso(d), tdy = D.sameDay(d, D.today());
  let h = `<div class="col${tdy ? ' today' : ''}${label ? ' dstart' : ''}" data-date="${s}" style="height:${24 * PX}px">${sleepBands(d)}`;
  for (const x of lanes([...carryOver(d), ...itemsFor(d)])) {
    let top = x.s / 60 * PX + 1, ht = Math.max((x.e - x.s) / 60 * PX - 3, 16);
    if (x.inside && !x.cont && !x.inside.cont) { const gap = 20 - (x.s - x.inside.s) / 60 * PX; if (gap > 0) { top += gap; ht = Math.max(ht - gap, 16); } }   // keep the routine's name visible
    const w = 100 / x.lanes, inn = x.inside ? 12 : 0, jn = x.cont && opt.join;
    h += `<div class="blk ${clsOf(x)}${x.done ? ' isdone' : ''}${x.cont ? ' cont' : ''}${jn ? ' joined' : ''}${x.inside ? ' inner' : ''}${opt.join !== undefined && !x.cont && x.e === 1440 && D.toMin(x.end) > 0 ? ' runsj' : ''}${!x.cont && x.e === 1440 && D.toMin(x.end) > 0 ? ' runs' : ''}${isLive(x, d) ? ' live' : ''}${state.timer?.key === x.key ? ' timing' : ''}" data-kind="${x.kind}" data-id="${esc(x.id)}" data-key="${esc(x.key)}" data-date="${x.cont || s}"${x.cont ? ' data-cont="1"' : ''}
      style="top:${top}px;height:${ht}px;left:calc(${x.lane * w}% + ${3 + inn}px);width:calc(${w}% - ${6 + inn * 2}px)" title="${esc(x.name)} · ${x.cont ? `${D.fmt12(x.realStart)} – ${D.fmt12(x.end)} (from ${D.DOW[D.wd(D.fromIso(x.cont))]})` : timeText(x)}">
      ${jn ? '' : `<b>${x.cont ? '↳ ' : ''}${x.priority ? '★ ' : ''}${esc(x.name)}</b>${x.linkGoal && x.e - x.s >= 30 ? `<span class="gtag" title="Counts toward your goal">🎯 ${esc(x.linkGoal)}</span>` : ''}${x.e - x.s >= 45 ? `<small>${x.cont ? `${D.fmt12(x.realStart)} – ${D.fmt12(x.end)} · from ${D.DOW[D.wd(D.fromIso(x.cont))]}` : `${D.fmt12(x.start)} – ${D.fmt12(x.end)}`}</small>` : ''}${x.kind === 'routine' ? `<span class="rep" title="${x.moved ? 'Moved for this day only' : 'Routine'}">${x.moved ? '⇄' : '↻'}</span>` : ''}`}${x.kind === 'goal' && !x.cont ? '<button class="unplace" data-act="unplace" title="Take off the calendar">✕</button>' : ''}${x.kind === 'routine' && !x.cont && x.e - x.s >= 60 ? `<button class="addin" data-act="add-inside" title="Add a task inside ${esc(x.name)}">＋</button>` : ''}${((!x.cont && x.e < 1440) || jn) && (x.kind === 'task' || x.kind === 'routine' || x.kind === 'goal') ? '<span class="rsz" title="Drag to change the end time"></span>' : ''}</div>`;
  }
  if (tdy) { const n = new Date(); h += `<div class="now" style="top:${(n.getHours() + n.getMinutes() / 60) * PX}px"></div>`; }
  return h + '</div>';
}

function scrollToMorning(el, key) {
  if (el.dataset.scrolled === key) return;
  el.dataset.scrolled = key;
  const PX = pxPerHour(), n = new Date();
  const hour = n.getHours() > 8 && (view === 'week' || D.sameDay(cur, D.today())) ? n.getHours() - 3 : 5;
  if (isMobile()) { if (view === 'week') requestAnimationFrame(() => { const top = $('#wtl').getBoundingClientRect().top + scrollY; scrollTo(0, top + hour * PX - 150); }); }
  else el.scrollTop = (view === 'day' ? 24 : 0) * PX + hour * PX;
}

function renderWeek() {
  const s = D.startOfWeek(cur);
  let head = '<div></div>', cols = hoursCol();
  for (let i = 0; i < 7; i++) {
    const d = D.addDays(s, i), allDay = itemsFor(d).filter(x => x.allDay);
    head += `<div class="${D.sameDay(d, D.today()) ? 'today' : ''}" data-act="open-day" data-date="${D.iso(d)}">${D.DOW[i]}<b>${d.getDate()}</b>
      <span class="ad">${allDay.slice(0, 2).map(x => `<span class="chip ${clsOf(x)}${x.done ? ' isdone' : ''}" data-act="open-item-chip" data-key="${esc(x.key)}" data-date="${D.iso(d)}">${x.kind === 'goal' ? '🎯 ' : ''}${esc(x.name)}</span>`).join('')}</span></div>`;
    cols += column(d);
  }
  $('#whead').innerHTML = head;
  $('#wtl').innerHTML = cols;
  scrollToMorning($('#v-week'), 'w' + D.iso(s));
}

function taskRow(i, d) {
  const live = isLive(i, d), eff = i.hostDate || D.iso(d);
  const today = isToday(eff);
  const ck = i.kind === 'gcal' ? `<span class="gd" title="From Google Calendar">G</span>`
    : today || eff < D.iso(D.today()) ? `<button class="ck" data-act="toggle-done" aria-label="Mark done">${i.done ? '✓' : ''}</button>`
    : `<span class="ck off" title="You can check this off on the day">${i.done ? '✓' : ''}</span>`;
  const sub = [timeText(i), i.kind === 'routine' ? (i.moved ? '⇄ moved this day' : `↻ ${i.rep}`) : i.kind === 'gcal' ? 'Google Calendar' : '', i.focusMin ? `◆ ${fmtMins(i.focusMin)} focus` : ''].filter(Boolean).join(' · ');
  const timing = state.timer?.key === i.key;
  const play = !today || !canTime(i) || i.allDay || i.done ? '' : `<button class="play${timing ? ' on' : ''}" data-act="timer" aria-label="Focus timer" title="Focus timer">${timing ? '◆' : '▶'}</button>`;
  const note = i.refl?.text ? `<span class="note1">${i.refl.mood ? MOODS[i.refl.mood] + ' ' : ''}“${esc(i.refl.text)}”</span>` : '';
  return `<div class="task${i.done ? ' done' : ''}${i.kind === 'goal' ? ' goalrow' : ''}${live ? ' now' : ''}" data-kind="${i.kind}" data-id="${esc(i.id)}" data-key="${esc(i.key)}" data-date="${i.showDate || D.iso(d)}">
    ${ck}<div class="t" data-act="open-item"><b>${i.priority ? '<span class="star">★</span> ' : ''}${esc(i.name)}</b><small>${esc(sub)}</small>${note}</div>
    ${play}${i.allDay ? '' : `<span class="dur">${live ? 'Now' : D.dur(i.start, i.end)}</span>`}</div>`;
}

function renderDay() {
  // week strip (phone)
  const s = D.startOfWeek(cur); let strip = '';
  for (let i = 0; i < 7; i++) { const d = D.addDays(s, i); strip += `<button class="${D.sameDay(d, cur) ? 'on' : ''}${D.sameDay(d, D.today()) ? ' td' : ''}" data-act="open-day" data-date="${D.iso(d)}">${D.DOW[i]}<b>${d.getDate()}</b></button>`; }
  $('#strip').innerHTML = strip;
  // continuous timeline: yesterday, this day and tomorrow stacked, so scrolling past midnight runs into the next day
  $('#dtl').innerHTML = [-1, 0, 1].map(o => {
    const d = D.addDays(cur, o), lab = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) + (D.sameDay(d, D.today()) ? ' · Today' : '');
    return hoursCol(`${D.DOW[D.wd(d)]} ${d.getDate()}`) + column(d, lab, { join: o >= 0 });
  }).join('');
  const ad = itemsFor(cur).filter(x => x.allDay);
  $('#dad').innerHTML = ad.length ? `<span class="adl">All day</span>${ad.map(x => `<span class="chip ${clsOf(x)}${x.done ? ' isdone' : ''}" data-act="open-item-chip" data-key="${esc(x.key)}" data-date="${D.iso(cur)}">${x.kind === 'goal' ? '🎯 ' : ''}${esc(x.name)}</span>`).join('')}` : '';
  $('#dad').hidden = !ad.length;
  const items = todoFor(cur), mine = items.filter(i => i.kind !== 'gcal');
  const done = mine.filter(i => i.done).length;
  const mins = mine.filter(i => !i.allDay).reduce((a, i) => { let m = D.toMin(i.end) - D.toMin(i.start); if (m <= 0) m += 1440; return a + m; }, 0);
  $('#dtodo').innerHTML = `<h3>To-do · ${D.DOW[D.wd(cur)]} ${cur.getDate()} <small>${done} of ${mine.length} done · ${fmtMins(mins)} planned</small></h3>
    <form class="addt" data-form="quick"><input name="q" placeholder="＋ Add a task for this day…" autocomplete="off"><button>Add</button></form>
    ${prevSuggestions(D.iso(cur))}
    ${items.length ? items.map(i => taskRow(i, cur)).join('') : '<div class="empty">Nothing planned yet.</div>'}
    ${cur > D.today() ? sleepLine(D.iso(cur)) : ''}
    ${cur <= D.today() ? `${dayNoteHTML(D.iso(cur))}${summaryCard(D.iso(cur))}` : ''}`;
  scrollToMorning($('#dscroll'), 'd' + D.iso(cur));
}

/* Day view: when the middle of the timeline crosses midnight, that day becomes the current day. */
$('#dscroll').addEventListener('scroll', () => {
  if (view !== 'day' || drag) return;
  const el = $('#dscroll'), DAY = 24 * pxPerHour();
  const idx = Math.floor((el.scrollTop + el.clientHeight / 2) / DAY);
  if (idx === 1 || idx < 0 || idx > 2) return;
  const shift = idx - 1, top = el.scrollTop - shift * DAY;
  cur = D.addDays(cur, shift);
  el.dataset.scrolled = 'd' + D.iso(cur);
  history.replaceState(null, '', `#day/${D.iso(cur)}`);
  render();
  el.scrollTop = top;
}, { passive: true });

/* Right panel: goal rings (goals running on the day you look at) + King the owl. */
function renderRight() {
  const r = $('#right');
  if (!r.querySelector('#rgoals')) {
    r.innerHTML = `<div id="rgoals"></div><div class="owlbox" id="owlbox"><div class="bubble" id="owlmsg"></div><button class="owlwrap" data-act="owl-next" aria-label="King the owl: next message">${owlSVG(118)}</button></div>`;
    owlTick(true);
  }
  const html = goalRingsHTML();
  const g = $('#rgoals'); if (g._html !== html) { g.innerHTML = html; g._html = html; }
  const day = cur && ['month', 'week', 'day'].includes(view) ? cur : D.today();
  let rail = $('#rail'); if (!rail) { rail = document.createElement('div'); rail.id = 'rail'; rail.className = 'rail'; $('#app').appendChild(rail); }
  const rh = `<button class="gtog" data-act="right-show" title="Show the Goals panel">‹</button>${activeGoals(day).map(x => { const p = goalProgress(x);
    return `<a class="rr" href="#goals" title="${esc(x.name)} · ${p.pct}%">${ringSVG(p.pct, 34, 4, x.type === 'main' ? '#ffd23f' : '#2f7bff')}<b>${p.pct}</b></a>`; }).join('')}`;
  if (rail._html !== rh) { rail.innerHTML = rh; rail._html = rh; }
}

function activeGoals(day) {
  const iso = D.iso(day);
  return state.goals.filter(g => (g.createdOn || '0') <= iso && (!g.deadline || g.deadline >= iso || goalProgress(g).pct < 100))
    .sort((a, b) => (a.type === 'main' ? 0 : 1) - (b.type === 'main' ? 0 : 1) || (a.deadline || '9').localeCompare(b.deadline || '9'));
}
function ringSVG(pct, size, stroke, color) {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r;
  return `<svg class="pring" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="#18223d" stroke-width="${stroke}"/>
    <circle class="arc" cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${color}" stroke-width="${stroke}" stroke-linecap="round" style="--c:${c.toFixed(1)}" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${(c * (1 - pct / 100)).toFixed(1)}" transform="rotate(-90 ${size / 2} ${size / 2})"/></svg>`;
}
function goalRingsHTML() {
  const day = cur && ['month', 'week', 'day'].includes(view) ? cur : D.today();
  const list = activeGoals(day);
  const when = D.sameDay(day, D.today()) ? 'today' : day.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  if (!list.length) return `<h3 class="rh3">Goals <span class="rh3r"><small>${when}</small><button class="gtog" data-act="right-hide" title="Hide this panel">Hide ›</button></span></h3><button class="gmini" data-act="new-goal"><small>★ Main goal</small><b>Set your main goal</b><em>e.g. “Monetize my YouTube channel in 1 month”</em></button>`;
  const left = g => { const l = daysLeft(g); return l == null ? 'No deadline' : l > 1 ? `${l} days left` : l === 1 ? '1 day left' : l === 0 ? 'Due today' : 'Late'; };
  const next = g => g.steps.find(s => !s.done);
  const [main, ...rest] = list[0].type === 'main' ? list : [null, ...list];
  let h = `<h3 class="rh3">Goals <span class="rh3r"><small>${when}</small><button class="gtog" data-act="right-hide" title="Hide this panel">Hide ›</button></span></h3>`;
  if (main) { const p = goalProgress(main), n = next(main);
    h += `<a class="gbig" href="#goals"><div class="gtop"><div class="rw">${ringSVG(p.pct, 64, 8, '#ffd23f')}<b>${p.pct}%</b></div>
      <div><small>★ Main goal</small><em>${p.done} of ${p.total} steps</em><em>${left(main)}</em></div></div>
      <strong>${esc(main.name)}</strong>${n ? `<span class="nx"><u>Next</u>${esc(n.name)}${n.date ? ` · ${fmtDay(n.date)}` : ''}</span>` : ''}</a>`;
    if (main.steps.length) h += `<div class="gsteps"><div class="gsh">Steps <small>drag onto the calendar</small></div>${main.steps.map(st =>
      `<div class="gst${st.done ? ' done' : ''}${st.date ? '' : ' free'}" data-sid="${st.id}" title="Drag onto the calendar"><button class="ck" data-act="goal-step" data-sid="${st.id}" aria-label="Step done">${st.done ? '✓' : ''}</button><span><b>${esc(st.name)}</b><em>${esc(stepWhen(main, st))}</em></span><i class="grip">⋮⋮</i></div>`).join('')}</div>`; }
  if (rest.length) h += `<div class="gsmall">${rest.slice(0, 4).map(g => { const p = goalProgress(g);
    return `<a class="gs" href="#goals" title="${esc(g.name)}"><div class="rw">${ringSVG(p.pct, 58, 7, '#2f7bff')}<b>${p.pct}%</b></div><span>${esc(g.name)}</span><em>${left(g)}</em></a>`; }).join('')}</div>`;
  return h;
}

/* King the owl: cheers you on and reminds you of what is next. */
const BOOSTS = ['Small steps every day build a kingdom. 👑', 'You don’t need to be perfect, just consistent.', 'Future you is watching. Make them proud.',
  'Kaya mo ’yan! One task at a time.', 'Discipline is choosing what you want most over what you want now.', 'Done is better than perfect. Start the next one.',
  'Kings and queens keep their promises, especially to themselves.', 'Focus on the next 25 minutes. That’s all.'];
let owlI = -1, owlTimer = null, owlHTML = '';
function owlMessages() {
  const t = D.today(), now = new Date(), nm = now.getHours() * 60 + now.getMinutes(), h = now.getHours();
  const items = itemsFor(t).filter(i => i.kind !== 'gcal'), timed = items.filter(i => !i.allDay && i.start);
  const done = items.filter(i => i.done).length, first = (gcal.user?.name || account()?.name || '').split(' ')[0];
  const out = [];
  out.push({ text: `${h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'}${first ? `, <b>${esc(first)}</b>` : ''}! ${items.length ? `You have <b>${items.length}</b> thing${items.length > 1 ? 's' : ''} today.` : 'Nothing planned yet. Add one small win.'}`, act: items.length ? null : { label: '＋ Add a task', a: 'new-task' } });
  const live = timed.find(i => isLive(i, t));
  if (live) out.push({ text: `You’re on <b>${esc(live.name)}</b> right now. Finish strong! 💪`, act: canTime(live) ? { label: '▶ Focus timer', a: 'owl-timer', key: live.key } : null });
  const nx = timed.filter(i => !i.done && D.toMin(i.start) > nm).sort((a, b) => D.toMin(a.start) - D.toMin(b.start))[0];
  if (nx) { const m = D.toMin(nx.start) - nm; out.push({ text: `Next up: <b>${esc(nx.name)}</b> at ${D.fmt12(nx.start)} <span class="dim">(in ${fmtMins(m)})</span>. You’ve got this.` }); }
  if (items.length) out.push(done === items.length ? { text: `All <b>${done}</b> done today! You kept every promise. 👑`, cheer: true } : { text: `<b>${done} of ${items.length}</b> done today. Every check counts. ✓` });
  const step = state.goals.flatMap(g => g.steps.filter(s => !s.done && s.date === D.iso(t)).map(s => ({ g, s })))[0];
  if (step) out.push({ text: `Goal step for today: <b>${esc(step.s.name)}</b>. It moves “${esc(step.g.name)}” forward.` });
  const best = state.routines.filter(r => r.active).map(r => ({ r, n: streak(r) })).sort((a, b) => b.n - a.n)[0];
  if (best?.n >= 2) out.push({ text: `🔥 <b>${best.n} in a row</b> on ${esc(best.r.name)}. Don’t break the chain!` });
  if (h >= 20 && !state.reflections[`day|${D.iso(t)}`]) out.push({ text: 'Before bed, tell me how your day went.', act: { label: '📝 Reflect', a: 'reflect-day' } });
  out.push({ text: BOOSTS[Math.floor(Date.now() / 864e5 + out.length) % BOOSTS.length] });
  return out;
}
function owlTick(first = false) {
  const msgs = owlMessages(); owlI = (owlI + 1) % msgs.length; const m = msgs[owlI];
  const html = owlHTML = `<p>${m.text}</p>${m.act ? `<button class="btn ghost sm" data-act="${m.act.a}"${m.act.key ? ` data-key="${esc(m.act.key)}"` : ''} data-date="${D.iso(D.today())}">${m.act.label}</button>` : ''}`;
  for (const id of ['#owlmsg', '#owlmsg2']) { const b = $(id); if (!b) continue; b.innerHTML = html; b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop'); }
  $$('.owlbox .owl, .owlmini .owl').forEach(o => { o.classList.toggle('cheer', !!m.cheer); if (!first) { o.classList.remove('talk'); void o.getBoundingClientRect(); o.classList.add('talk'); } });
  clearTimeout(owlTimer); owlTimer = setTimeout(() => owlTick(), 9000);
}

function renderRoutines() {
  const list = state.routines;
  $('#rlist').innerHTML = list.length ? list.map(r => {
    const c = CATS[r.category] || CATS.other;
    const days = r.repeat === 'monthly' ? '' : `<div class="days">${D.DOW1.map((l, i) => `<span class="${routineOn({ ...r, active: true, since: '' }, D.addDays(D.startOfWeek(D.today()), i)) ? 'on' : ''}">${l}</span>`).join('')}</div>`;
    const sync = !r.sync ? '<span class="badge local">Only here</span>' : r.gcalId && !r.dirty ? '<span class="badge ok">✓ In Google</span>' : '<span class="badge wait">Waits for Google</span>';
    const lg = goalOf(r);
    return `<div class="rcard ${ROUTINE_TINT[r.category] || ''}${r.priority ? ' imp' : ''}${r.active ? '' : ' off'}" data-kind="routine" data-id="${r.id}">
      <div class="rh"><div class="ic">${c.icon}</div><div><b>${r.priority ? '<span class="star">★</span> ' : ''}${esc(r.name)}</b><small>${c.label} · ${hasDayTimes(r) ? 'Times differ by day' : `${D.fmt12(r.start)} – ${D.fmt12(r.end)}`}</small></div>
      <label class="sw" title="Routine on/off"><input type="checkbox" data-act="toggle-active" ${r.active ? 'checked' : ''}><i></i></label></div>
      ${days}
      ${lg ? `<div class="gtag big">🎯 Toward your goal: <b>${esc(lg.name)}</b></div>` : ''}
      ${hasDayTimes(r) ? `<div class="dtimes">${routineDays(r).map(w => { const t = r.times?.[w] || r; return `<span><b>${D.DOW[w]}</b> ${D.fmt12(t.start)} – ${D.fmt12(t.end)}</span>`; }).join('')}</div>` : ''}
      <div class="rmeta"><span>${repeatLabel(r)}${hasDayTimes(r) ? '' : ' · ' + D.dur(r.start, r.end)}</span>${sync}<button class="lk" data-act="open-item">Edit</button></div></div>`;
  }).join('') : '<div class="empty">No routines yet. Add your first one.</div>';
  renderKept();
}

/** Routines page: did I do my routines? Rows = routines, columns = days, with % kept and streak. */
function renderKept() {
  const t = D.today(), list = state.routines.filter(r => r.active);
  let from = D.addDays(t, -(rkDays - 1));
  if (D.iso(from) < state.createdOn) from = D.fromIso(state.createdOn);
  const days = []; for (let d = from; d <= t; d = D.addDays(d, 1)) days.push(d);
  if (!list.length || !days.length) { $('#rkept').innerHTML = ''; return; }
  const now = new Date(), nm = now.getHours() * 60 + now.getMinutes();
  let allDue = 0, allDone = 0;
  const rows = list.map(r => {
    let due = 0, done = 0;
    const cells = days.map(d => {
      const iso = D.iso(d), label = `${r.name} · ${d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}`;
      if (!routineOn(r, d) || iso < (r.since || '')) return `<i class="k ns" title="${esc(label)} · not scheduled"></i>`;
      const ok = !!state.done[`${r.id}|${iso}`];
      const ov = state.overrides[`${r.id}|${iso}`] || timeOn(r, d), end = D.toMin(ov.end), st = D.toMin(ov.start);
      const pending = !ok && D.sameDay(d, t) && (end <= st ? true : nm < end);
      if (!pending) { due++; if (ok) done++; }
      return `<i class="k ${ok ? 'ok' : pending ? 'pend' : 'miss'}" title="${esc(label)} · ${ok ? 'done ✓' : pending ? 'still to do today' : 'missed'}"></i>`;
    }).join('');
    allDue += due; allDone += done;
    const pct = due ? Math.round(done / due * 100) : null, s = streak(r);
    return `<div class="kname" title="${esc(r.name)}">${r.priority ? '★ ' : ''}${esc(r.name)}</div>${cells}
      <div class="kpct"><div class="kbar"><i style="width:${pct ?? 0}%"></i></div><em>${pct == null ? '–' : pct + '%'}</em>${s >= 2 ? `<span class="fire" title="${s} in a row">🔥${s}</span>` : ''}</div>`;
  }).join('');
  const head = `<div></div>${days.map(d => `<div class="kd${D.sameDay(d, t) ? ' td' : ''}">${D.DOW1[D.wd(d)]}<b>${d.getDate()}</b></div>`).join('')}<div class="kd">Kept</div>`;
  const pctAll = allDue ? Math.round(allDone / allDue * 100) : null;
  $('#rkept').innerHTML = `<div class="chartcard kept2">
    <div class="kh"><h3>Did I keep my routines?</h3>
      <div class="seg pseg">${[[7, '7 days'], [14, '14 days'], [30, '30 days']].map(([n, l]) => `<a href="#routines" data-act="rk-days" data-n="${n}" class="${rkDays === n ? 'on' : ''}">${l}</a>`).join('')}</div></div>
    <p class="ksum">${pctAll == null ? 'Your first days are still running. Check off your routines and the squares fill up.' : `You kept <b>${allDone} of ${allDue}</b> routine promises <b class="${pctAll >= 80 ? 'good' : ''}">(${pctAll}%)</b> ${days.length > 1 ? `in the last ${days.length} days` : 'today'}.`}</p>
    <div class="kscroll"><div class="kgrid" style="grid-template-columns:minmax(110px,170px) repeat(${days.length}, 22px) 120px">${head}${rows}</div></div>
    <div class="legend"><span><i class="k ok"></i>Done</span><span><i class="k miss"></i>Missed</span><span><i class="k pend"></i>Still to do today</span><span><i class="k ns"></i>Not scheduled</span></div>
  </div>`;
}

function renderGsync() {
  let sub;
  const acct = gcal.user || account();
  const t = d => d ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  if (!clientId() && !gcal.connected) sub = '<small class="warn">Not connected · tap to set up</small>';
  else if (gcal.error) sub = `<small class="err">${esc(gcal.error)}</small>`;
  else if (gcal.busy || sync.state === 'syncing') sub = '<small>Syncing…</small>';
  else if (gcal.connected) sub = sync.state === 'error' ? `<small class="err">Phone/PC sync: ${esc(sync.error)}</small>`
    : `<small class="ok">● ${gcal.drive ? 'Synced' : 'Calendar synced'} ${t(sync.at || gcal.lastSync)}</small>`;
  else sub = acct ? '<small class="warn">Tap to reconnect</small>' : '<small class="warn">Sign in with Google</small>';
  const pic = acct?.picture ? `<img class="g av" src="${esc(acct.picture)}" alt="" referrerpolicy="no-referrer">` : '<span class="g">G</span>';
  $('#gsync').innerHTML = `${pic}<span class="gname" title="${acct ? esc(acct.email) : ''}"><span class="em">${acct ? esc(acct.email.split('@')[0]) : 'Google Calendar'}</span>${sub}</span>`;
  // phone top bar: your Google picture when signed in, a "G" otherwise (green dot = connected)
  const m = $('#macct');
  if (m) { m.innerHTML = acct?.picture ? `<img src="${esc(acct.picture)}" alt="" referrerpolicy="no-referrer">` : 'G'; m.classList.toggle('on', gcal.connected); m.title = acct ? acct.email : 'Sign in with Google'; }
}

/* ------------------------------------------------ Google account + sync */

/** After Google sign-in: bring this device's data in line with the account, then sync Calendar. */
let hadSession = false, refreshArmed = false;
/**
 * Google's sign-in lasts 1 hour. Shortly before it runs out (or right after), the next click anywhere
 * renews it for the same account, so syncing never stops quietly. The browser only allows Google's
 * window after a click, which is why it waits for one.
 */
function keepAlive() {
  if (!hadSession || !account() || !clientId()) return;
  const left = tokenLeft();
  if (gcal.connected && left <= 0) { markExpired(); renderGsync(); toast('🔄 Google sign-in timed out. Tap anywhere to reconnect and keep your devices in sync.'); }
  if (left > 10 * 6e4 || refreshArmed) return;
  refreshArmed = true;
  const go = e => {
    if (e.target.closest?.('#modal, .nudge')) return;
    removeEventListener('click', go, true);
    connect({ quiet: true }).then(afterConnect).catch(err => { gcal.error = err.message; renderGsync(); }).finally(() => { refreshArmed = false; });
  };
  addEventListener('click', go, true);
}
setInterval(keepAlive, 20000);

async function afterConnect() {
  hadSession = true;
  render();
  await startDrive(askWhichData);
  render();
  await pushChanges();
  maybeFetch(true);
}
async function signIn(quiet = false) {
  await connect({ quiet });
  localStorage.removeItem('tk.guest');
  await afterConnect();
  // without Drive access the phone and PC cannot share data: say so clearly (the sidebar is hidden on phones)
  if (!gcal.drive) setTimeout(() => toast('⚠ Phone & PC sync is <b>off</b>: Google Drive was not allowed. Tap your account (top right), Sign out, sign in again and tick the <b>Drive</b> box.'), 1500);
  else if (sync.state === 'error') setTimeout(() => toast(`⚠ Phone & PC sync failed: ${esc(sync.error)}`), 1500);
}
// remembered account + session ended: the next tap anywhere reconnects (Google opens and closes by itself)
/** Ask "are you sure?" inside the open form (browser pop-ups can be switched off by the person, which would silently block deleting). */
function askInForm(card, html, yesLabel, onYes) {
  card.querySelector('.ask')?.remove();
  const acts = card.querySelector('.acts');
  acts.insertAdjacentHTML('beforebegin', `<div class="ask"><span>${html}</span><div><button type="button" class="btn ghost sm" data-no>Keep it</button><button type="button" class="btn danger sm" data-yes>${yesLabel}</button></div></div>`);
  const box = card.querySelector('.ask');
  box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  box.querySelector('[data-no]').onclick = () => box.remove();
  box.querySelector('[data-yes]').onclick = onYes;
}
/** Deleted things are remembered for a while, so another device's copy cannot bring them back. */
function markDeleted(...ids) { state.deleted ||= {}; for (const id of ids) state.deleted[id] = Date.now(); }

function askWhichData() {
  return new Promise(res => openModal(`<div class="frm">
    <div class="hd"><div><small>Google account</small><h2>Which TasKing data should this device use?</h2></div></div>
    <p class="help">Your Google account already has TasKing data from another device, and this device has its own tasks too.</p>
    <div class="acts col"><button class="btn pri" data-g>Use my data from Google</button><button class="btn ghost" data-d>Keep this device's data (replaces the copy in Google)</button></div></div>`, card => {
    card.querySelector('[data-g]').onclick = () => { closeModal(); res('google'); };
    card.querySelector('[data-d]').onclick = () => { closeModal(); res('device'); };
  }));
}
function welcomeModal() {
  const last = account();
  openModal(`<div class="frm welcome">
    <div class="wlogo">${owlSVG(64)}<b>Tas<span>King</span></b></div>
    <h2>Plan your day. Keep your routines.</h2>
    ${last ? `<p class="help">Welcome back! Continue with the account you used last time, or pick a different one.</p>`
      : `<p class="help">Sign in with Google to connect your <b>Google Calendar</b> and keep the same tasks on your phone and PC. Google will ask you to allow TasKing once.</p>`}
    <div class="err" id="werr"></div>
    <div class="acts col">${last ? `<button class="btn pri gbtn" data-again>${last.picture ? `<img class="av" src="${esc(last.picture)}" alt="" referrerpolicy="no-referrer">` : '<span class="g">G</span>'} Continue as ${esc(last.email)}</button>
      <button class="btn ghost gbtn" data-in><span class="g">G</span> Use another Google account</button>`
      : `<button class="btn pri gbtn" data-in><span class="g">G</span> Continue with Google</button>`}<button class="btn ghost" data-guest>Use without signing in</button></div>
    <p class="note">Your tasks stay private: they are saved in this browser and in your own Google account.</p></div>`, card => {
    card.querySelector('[data-guest]').onclick = () => { localStorage.setItem('tk.guest', '1'); closeModal(); };
    // "Use another" / first sign-in: Google always shows its account picker. "Continue as": quick, no picker.
    const go = quiet => async e => {
      e.currentTarget.disabled = true;
      try { closeModal(); await signIn(quiet); toast(`Signed in as <b>${esc(gcal.user?.email || '')}</b> ✓`); }
      catch (err) { welcomeModal(); $('#werr').textContent = err.message; }
    };
    card.querySelector('[data-in]').onclick = go(false);
    card.querySelector('[data-again]')?.addEventListener('click', go(true));
  });
}

/* --------------------------------------------------------- Google fetch */

let lastKey = '', lastAt = 0, fetching = false;
function visibleRange() {
  if (view === 'month') return monthRange();
  if (view === 'week') { const s = D.startOfWeek(cur); return [s, D.addDays(s, 7)]; }
  if (view === 'day') return [D.addDays(cur, -1), D.addDays(cur, 2)];
  return [D.today(), D.addDays(D.today(), 1)];
}
async function maybeFetch(force = false) {
  if (!gcal.connected || fetching) return;
  let [a, b] = visibleRange(); const t = D.today();
  if (t < a) a = t; if (D.addDays(t, 1) > b) b = D.addDays(t, 1);
  const key = D.iso(a) + D.iso(b);
  if (!force && key === lastKey && Date.now() - lastAt < 120000) return;
  fetching = true; lastKey = key; lastAt = Date.now();
  try { await fetchRange(a, b); } catch (e) { gcal.error = e.message; }
  fetching = false; render();
}
async function pushChanges() {
  if (!gcal.connected) return;
  renderGsync();
  try { await syncAll(); } catch { /* error shown in sidebar */ }
  render();
}

/* ---------------------------------------------------------------- modal */

function openModal(html, onMount) {
  $('#mcard').innerHTML = html; $('#modal').classList.add('on');
  onMount?.($('#mcard'));
  $('#mcard').querySelector('input[type=text]')?.focus({ preventScroll: true });
}
let stopVoice = null;
function closeModal() { stopVoice?.(); stopVoice = null; $('#modal').classList.remove('on'); $('#mcard').innerHTML = ''; T.tick(); }
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });
addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

const chips = (field, opts, val) => `<div class="chips" data-field="${field}">${opts.map(([v, l, g]) => `<button type="button" data-v="${v}" class="${String(v) === String(val) ? 'on' : ''}${g ? ' gold' : ''}">${l}</button>`).join('')}</div>`;
const sw = (name, on) => `<label class="sw"><input type="checkbox" name="${name}" ${on ? 'checked' : ''}><i></i></label>`;
const pick = (form, field) => form.querySelector(`[data-field=${field}] .on`)?.dataset.v;
function wireChips(card, onChange) {
  card.querySelectorAll('.chips button').forEach(b => b.onclick = () => {
    b.parentElement.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    onChange?.();
  });
}
const catOpts = Object.entries(CATS).map(([k, c]) => [k, `${c.icon} ${c.label}`]);

function routineForm(r, opts = {}) {
  const isNew = opts.isNew ?? !r;
  r ||= { name: '', category: 'focus', repeat: 'weekly', days: [D.wd(D.today())], monthDay: D.today().getDate(), start: '09:00', end: '10:00', since: D.iso(D.today()), active: true, priority: false, sync: true };
  openModal(`<form class="frm" id="f">
    <div class="hd"><div><small>${isNew ? 'New routine' : 'Edit routine'}</small><h2>${isNew ? 'Set a repeating task' : esc(r.name)}</h2></div><button type="button" class="ib" data-close>✕</button></div>
    <label class="l">Name</label><input type="text" name="name" value="${esc(r.name)}" placeholder="e.g. Church service, Gym, YouTube Automation" maxlength="80">
    <label class="l">Category</label>${chips('category', catOpts, r.category)}
    <label class="l">Repeats</label>${chips('repeat', [['daily', 'Every day'], ['weekdays', 'Weekdays'], ['weekly', 'Weekly'], ['monthly', 'Monthly']], r.repeat)}
    <div id="daysRow" class="days" style="margin-top:10px">${D.DOW1.map((l, i) => `<button type="button" data-day="${i}" class="${r.days.includes(i) ? 'on' : ''}" title="${D.DOW[i]}">${l}</button>`).join('')}</div>
    <div id="mdRow" style="margin-top:10px"><input type="number" name="monthDay" min="1" max="31" value="${r.monthDay}" style="width:110px"> <span class="note">day of every month</span></div>
    <div class="two"><div><label class="l">Starts</label><input type="time" name="start" value="${r.start}" step="300"></div><div><label class="l">Ends</label><input type="time" name="end" value="${r.end}" step="300"></div></div>
    <div id="dtRow"><div class="row"><span><b>Different time on some days</b> <span class="opt">e.g. Tue evening, Sat morning</span></span>${sw('dtOn', hasDayTimes(r))}</div><div id="dtList" class="dtlist"></div></div>
    <div class="two"><div><label class="l">Starting from</label><input type="date" name="since" value="${r.since || D.iso(D.today())}"></div>
      <div><label class="l">Ends on <span class="opt">optional</span></label><input type="date" name="until" value="${r.until || ''}"></div></div>
    <div class="chips untilq" style="margin-top:8px"><button type="button" data-until="">No end</button><button type="button" data-until="7">1 week</button><button type="button" data-until="30">1 month</button><button type="button" data-until="90">3 months</button></div>
    <div class="row"><span><b>★ Important</b> (shows a star)</span>${sw('priority', r.priority)}</div>
    ${state.goals.length ? `<label class="l">🎯 Counts toward a goal <span class="opt">optional</span></label><select name="goalId"><option value="">No goal</option>${state.goals.map(g => `<option value="${g.id}" ${g.id === r.goalId ? 'selected' : ''}>${g.type === 'main' ? '★ ' : ''}${esc(g.name)}</option>`).join('')}</select>` : ''}
    ${nudgesField(r.nudges)}
    <div class="row"><span>Add to Google Calendar</span>${sw('sync', r.sync)}</div>
    <div class="err" id="ferr"></div>
    <div class="acts">${isNew ? '' : '<button type="button" class="btn danger" data-del>Delete</button>'}<button type="button" class="btn ghost" data-close>Cancel</button><button class="btn pri">✓ Save routine</button></div>
  </form>`, card => {
    const f = card.querySelector('#f');
    const sync = () => { const rep = pick(f, 'repeat'); card.querySelector('#daysRow').style.display = rep === 'weekly' ? 'flex' : 'none'; card.querySelector('#mdRow').style.display = rep === 'monthly' ? 'block' : 'none'; };
    // per-day times: one row per day the routine falls on, filled with the usual time until changed
    const dt = { ...(r.times || {}) };
    const curDays = () => routineDays({ repeat: pick(f, 'repeat'), days: [...card.querySelectorAll('#daysRow .on')].map(b => Number(b.dataset.day)) });
    const keepDt = () => card.querySelectorAll('#dtList [data-w]').forEach(row => { dt[row.dataset.w] = { start: row.querySelector('.t1').value, end: row.querySelector('.t2').value }; });
    const drawDt = () => {
      keepDt();
      const ds = curDays(), on = f.dtOn.checked && ds.length > 1;
      card.querySelector('#dtRow').style.display = ds.length > 1 ? 'block' : 'none';
      card.querySelector('#dtList').innerHTML = on ? ds.map(w => { const t = dt[w] || { start: f.start.value, end: f.end.value };
        return `<div class="dtr" data-w="${w}"><b>${D.DOW[w]}</b><input class="t1" type="time" value="${t.start}" step="300" aria-label="${D.DOW[w]} start"><span>to</span><input class="t2" type="time" value="${t.end}" step="300" aria-label="${D.DOW[w]} end"></div>`; }).join('') : '';
    };
    const sync2 = () => { sync(); drawDt(); };
    wireChips(card, sync2); sync2();
    f.dtOn.onchange = drawDt;
    // changing the usual time also moves the days that still had the usual time
    let was = { start: r.start, end: r.end };
    f.start.onchange = f.end.onchange = () => {
      card.querySelectorAll('#dtList [data-w]').forEach(row => {
        if (row.querySelector('.t1').value === was.start && row.querySelector('.t2').value === was.end) { row.querySelector('.t1').value = f.start.value; row.querySelector('.t2').value = f.end.value; }
      });
      was = { start: f.start.value, end: f.end.value };
    };
    wireNudges(card, () => pick(f, 'category'));
    card.querySelectorAll('[data-until]').forEach(b => b.onclick = () => {
      const from = f.since.value ? D.fromIso(f.since.value) : D.today();
      f.until.value = b.dataset.until ? D.iso(D.addDays(from, Number(b.dataset.until) - 1)) : '';
    });
    card.querySelectorAll('#daysRow button').forEach(b => b.onclick = () => { b.classList.toggle('on'); drawDt(); });
    card.querySelectorAll('[data-close]').forEach(b => b.onclick = closeModal);
    card.querySelector('[data-del]')?.addEventListener('click', () => askInForm(card, `Delete the routine <b>${esc(r.name)}</b>? It also leaves Google Calendar.`, 'Yes, delete', () => {
      if (r.gcalId) state.gcalDeletes.push(r.gcalId);
      state.gcalDeletes.push(...Object.values(r.gcalMore || {}));
      state.routines = state.routines.filter(x => x.id !== r.id);
      markDeleted(r.id);
      Object.keys(state.done).forEach(k => k.startsWith(r.id + '|') && delete state.done[k]);
      Object.keys(state.overrides).forEach(k => k.startsWith(r.id + '|') && delete state.overrides[k]);
      save(); closeModal(); render(); toast(`Deleted <b>${esc(r.name)}</b>`); pushChanges();
    }));
    f.onsubmit = e => {
      e.preventDefault();
      const fd = new FormData(f), name = fd.get('name').trim(), repeat = pick(f, 'repeat');
      const days = [...card.querySelectorAll('#daysRow .on')].map(b => Number(b.dataset.day));
      const start = fd.get('start'), end = fd.get('end'), md = Number(fd.get('monthDay'));
      const err = !name ? 'Give the routine a name.' : !start || !end ? 'Set a start and end time.' : start === end ? 'End time must be different from start time.'
        : fd.get('until') && fd.get('until') < (fd.get('since') || D.iso(D.today())) ? 'The end date must be after the start date.'
        : repeat === 'weekly' && !days.length ? 'Pick at least one day.' : repeat === 'monthly' && !(md >= 1 && md <= 31) ? 'Day of month must be 1 – 31.' : '';
      // own times only for days that differ from the usual time
      const times = {};
      let dtErr = '';
      card.querySelectorAll('#dtList [data-w]').forEach(row => {
        const a = row.querySelector('.t1').value, b = row.querySelector('.t2').value, w = Number(row.dataset.w);
        if (!a || !b || a === b) dtErr ||= `${D.DOW[w]}: set a start and end time.`;
        else if (a !== start || b !== end) times[w] = { start: a, end: b };
      });
      if (!err && dtErr) { card.querySelector('#ferr').textContent = dtErr; return; }
      if (err) { card.querySelector('#ferr').textContent = err; return; }
      const data = { name, category: pick(f, 'category'), repeat, days, monthDay: md || 1, start, end, times, goalId: fd.get('goalId') || '', since: fd.get('since') || D.iso(D.today()), until: fd.get('until') || '', priority: f.priority.checked, sync: f.sync.checked, nudges: readNudges(card), dirty: true };
      if (isNew) state.routines.push({ id: uid(), active: true, gcalId: null, ...data });
      else Object.assign(state.routines.find(x => x.id === r.id), data, { active: true });
      save(); closeModal(); render(); toast(`${isNew ? 'Added' : 'Saved'} routine <b>${esc(name)}</b>`); pushChanges(); opts.onSaved?.();
    };
  });
}

function taskForm(t, defaults = {}) {
  const isNew = !t;
  const base = D.today();
  t ||= { name: '', date: D.iso(base), start: '10:00', end: '11:00', category: 'other', priority: false, sync: true, ...defaults };
  openModal(`<form class="frm" id="f">
    <div class="hd"><div><small>${isNew ? 'New task' : 'Edit task'}</small><h2>${isNew ? (t.date < D.iso(base) ? 'What did you do?' : 'What do you need to do?') : esc(t.name)}</h2></div><button type="button" class="ib" data-close>✕</button></div>
    <label class="l">Task</label><input type="text" name="name" value="${esc(t.name)}" placeholder="e.g. Edit YouTube video" maxlength="80">
    <label class="l">Description <span class="opt">optional</span></label><textarea name="notes" rows="2" maxlength="1000" placeholder="Details, links, what to bring…">${esc(t.notes || '')}</textarea>
    <label class="l">Day</label><input type="date" name="date" value="${t.date}">
    <div class="two"><div><label class="l">Starts</label><input type="time" name="start" value="${t.start}" step="300"></div><div><label class="l">Ends</label><input type="time" name="end" value="${t.end}" step="300"></div></div>
    <div class="chips" data-field="len" style="margin-top:10px">${[[30, '30 min'], [60, '1 h'], [120, '2 h'], [180, '3 h']].map(([m, l]) => `<button type="button" data-m="${m}">${l}</button>`).join('')}</div>
    <label class="l">Category</label>${chips('category', catOpts, t.category)}
    <div class="row"><span><b>★ Important</b> (shows a star)</span>${sw('priority', t.priority)}</div>
    ${nudgesField(t.nudges)}
    <div class="row"><span>Add to Google Calendar</span>${sw('sync', t.sync)}</div>
    <p class="note" id="pastnote" ${t.date < D.iso(base) ? '' : 'hidden'}>This day has passed, so the task is saved as done.</p>
    <div class="err" id="ferr"></div>
    <div class="acts">${isNew ? '' : '<button type="button" class="btn danger" data-del>Delete</button>'}<button type="button" class="btn ghost" data-close>Cancel</button><button class="btn pri">✓ Save task</button></div>
  </form>`, card => {
    const f = card.querySelector('#f');
    wireChips(card);
    wireNudges(card, () => pick(f, 'category'));
    if (isNew) f.date.addEventListener('change', () => card.querySelector('#pastnote').hidden = !(f.date.value < D.iso(D.today())));
    card.querySelectorAll('[data-field=len] button').forEach(b => b.onclick = () => {
      const s = f.start.value || '09:00'; f.end.value = D.fromMin(Math.min(D.toMin(s) + Number(b.dataset.m), 1439));
    });
    card.querySelectorAll('[data-close]').forEach(b => b.onclick = closeModal);
    card.querySelector('[data-del]')?.addEventListener('click', () => askInForm(card, `Delete <b>${esc(t.name)}</b>?`, 'Yes, delete', () => {
      if (t.gcalId) state.gcalDeletes.push(t.gcalId);
      state.tasks = state.tasks.filter(x => x.id !== t.id);
      markDeleted(t.id);
      save(); closeModal(); render(); toast(`Deleted <b>${esc(t.name)}</b>`); pushChanges();
    }));
    f.onsubmit = e => {
      e.preventDefault();
      const fd = new FormData(f), name = fd.get('name').trim(), start = fd.get('start'), end = fd.get('end');
      const err = !name ? 'Give the task a name.' : !fd.get('date') ? 'Pick a day.' : !start || !end ? 'Set a start and end time.' : start === end ? 'End time must be different from start time.' : '';
      if (err) { card.querySelector('#ferr').textContent = err; return; }
      const data = { name, notes: (fd.get('notes') || '').trim(), date: fd.get('date'), start, end, category: pick(f, 'category'), priority: f.priority.checked, sync: f.sync.checked, nudges: readNudges(card), dirty: true };
      if (isNew) state.tasks.push({ id: uid(), done: data.date < D.iso(D.today()), gcalId: null, ...data });
      else Object.assign(state.tasks.find(x => x.id === t.id), data);
      save(); closeModal(); render(); toast(`${isNew ? 'Added' : 'Saved'} <b>${esc(name)}</b> · ${D.fromIso(data.date).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}`); pushChanges(); defaults.onSaved?.();
    };
  });
}

function googleModal() {
  if (!gcal.connected && CLIENT_ID && !state.settings.clientId) return welcomeModal();
  const origin = location.origin;
  const has = !!clientId();
  openModal(`<div class="frm">
    <div class="hd"><div><small>Google account</small><h2>${gcal.connected ? `Connected ✓` : 'Connect your Google Calendar'}</h2></div><button type="button" class="ib" data-close>✕</button></div>
    ${gcal.connected ? `<p class="help">Signed in as <b>${esc(gcal.user?.email || '')}</b>.</p>
      <p class="help">Your Google events show on the calendar with a dashed outline. Routines and tasks you create here are added to Google Calendar (you can turn that off per task).</p>
      <p class="help">${gcal.drive ? `📱 Phone & PC sync is on: your tasks, routines, goals, notes and sleep are saved in your Google account${sync.at ? ` (last ${sync.at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })})` : ''}.` : '📱 Phone & PC sync is off, because Google Drive access was not allowed. Sign out and sign in again, and tick the Drive box.'}</p>
      <div class="acts"><button class="btn danger" data-disc>Sign out</button><button class="btn pri" data-sync>⟳ Sync now</button></div>`
    : `<div class="help">One-time setup (about 5 minutes). Google needs a <b>Client ID</b> that belongs to you:
      <ol>
        <li>Open <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noopener">Google Cloud Console</a> and create a project (name: TasKing).</li>
        <li>Turn on the <a href="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com" target="_blank" rel="noopener">Google Calendar API</a>.</li>
        <li>Open <a href="https://console.cloud.google.com/auth/overview" target="_blank" rel="noopener">Google Auth Platform</a>, set it up as <b>External</b>, and add your own Gmail under <b>Audience → Test users</b>.</li>
        <li>Go to <b>Clients → Create client → Web application</b>. Under <b>Authorized JavaScript origins</b> add <code>${esc(origin)}</code></li>
        <li>Copy the <b>Client ID</b> (ends with <code>.apps.googleusercontent.com</code>) and paste it below.</li>
      </ol></div>
      <label class="l">Client ID</label><input type="text" id="cid" value="${esc(state.settings.clientId)}" placeholder="1234…apps.googleusercontent.com">
      <p class="note">When you connect, your routines and tasks marked “Add to Google Calendar” are copied to your Google Calendar.</p>
      <div class="err" id="ferr"></div>
      <div class="acts"><button class="btn ghost" data-close>Later</button><button class="btn pri" data-conn>${has ? 'Connect Google' : 'Save & connect'}</button></div>`}
  </div>`, card => {
    card.querySelectorAll('[data-close]').forEach(b => b.onclick = closeModal);
    card.querySelector('[data-conn]')?.addEventListener('click', async e => {
      const id = card.querySelector('#cid').value.trim();
      if (!/\.apps\.googleusercontent\.com$/.test(id)) { card.querySelector('#ferr').textContent = 'That does not look like a Client ID. It should end with .apps.googleusercontent.com'; return; }
      state.settings.clientId = id; save();
      e.target.disabled = true; e.target.textContent = 'Opening Google…';
      try { closeModal(); await signIn(); toast('Google Calendar connected ✓'); }
      catch (err) { card.querySelector('#ferr').textContent = err.message; e.target.disabled = false; e.target.textContent = 'Try again'; }
    });
    card.querySelector('[data-disc]')?.addEventListener('click', async e => {
      e.currentTarget.disabled = true; e.currentTarget.textContent = 'Saving…';
      const synced = gcal.drive && state.owner;
      if (synced) await flush();
      disconnect(); if (synced) forget();
      closeModal(); render(); toast(synced ? 'Signed out · your data is saved in your Google account' : 'Signed out of Google on this device');
      if (synced) welcomeModal();
    });
    card.querySelector('[data-sync]')?.addEventListener('click', async () => { closeModal(); await afterConnect(); toast('Synced with Google ✓'); });
  });
}

/* ---------------------------------------------------------------- toast */

let toastTimer;
function toast(html, undo, more = []) {
  const t = $('#toast');
  t.innerHTML = `<span>${html}</span>${undo ? '<button data-undo>Undo</button>' : ''}${more.map((m, i) => `<button class="more2" data-more="${i}">${m.label}</button>`).join('')}`;
  t.classList.add('on');
  if (undo) t.querySelector('[data-undo]').onclick = () => { undo(); t.classList.remove('on'); };
  more.forEach((m, i) => t.querySelector(`[data-more="${i}"]`).onclick = () => { t.classList.remove('on'); m.fn(); });
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), undo || more.length ? 8000 : 2800);
}

/* --------------------------------------------------------------- events */

function openItem(kind, id, date, key) {
  const it = key && date && kind !== 'gcal' ? findItem(key, date) : null;
  if (it) return itemSheet(it, date);
  if (kind === 'routine') routineForm(state.routines.find(r => r.id === id));
  else if (kind === 'task') taskForm(state.tasks.find(t => t.id === id));
  else if (kind === 'goal') { const [g] = findGoalStep(id); if (g) goalForm(g); }
  else if (kind === 'gcal') { const e = (gcal.events[date] || []).find(x => x.id === id); if (e?.link) open(e.link, '_blank', 'noopener'); }
}

document.addEventListener('click', e => {
  const a = e.target.closest('[data-act]');
  if (!a) {
    // click on an empty spot of a timeline column -> new task at that time
    const col = e.target.closest('.col');
    if (col && e.target === col && !dragJustEnded) {
      const PX = pxPerHour(), y = e.clientY - col.getBoundingClientRect().top;
      const m = Math.floor(y / PX * 2) * 30;
      taskForm(null, { date: col.dataset.date, start: D.fromMin(m), end: D.fromMin(Math.min(m + 60, 1439)) });
    } else {
      const b = e.target.closest('.blk');
      if (b && b.dataset.kind === 'gcal') openItem('gcal', b.dataset.id, b.dataset.date);
    }
    return;
  }
  const host = a.closest('[data-kind]');
  switch (a.dataset.act) {
    case 'prev': case 'next': {
      const n = a.dataset.act === 'next' ? 1 : -1;
      go(view, view === 'month' ? D.addMonths(cur, n) : D.addDays(cur, view === 'week' ? 7 * n : n)); break;
    }
    case 'today': go(view, D.today()); break;
    case 'today-day': e.preventDefault(); go('day', D.today()); break;
    case 'pick-day': {
      const d = D.fromIso(a.dataset.date);
      if (isMobile()) {
        const sameMonth = d.getMonth() === cur.getMonth() && d.getFullYear() === cur.getFullYear();
        cur = d;
        if (sameMonth) { history.replaceState(null, '', `#month/${D.iso(d)}`); render(); } else go('month', d);
      }
      else if (d < D.today()) pastDayModal(a.dataset.date);
      else go('day', d);
      break;
    }
    case 'open-day': go('day', D.fromIso(a.dataset.date)); break;
    case 'new-task': taskForm(null, { date: a.dataset.date || D.iso(view === 'routines' ? D.today() : cur) }); break;
    case 'new-routine': routineForm(); break;
    case 'new-goal': goalForm(); break;
    case 'unplace': e.stopPropagation(); unplaceStep(a.closest('.blk').dataset.id); break;
    case 'add-inside': {
      e.stopPropagation();
      const b = a.closest('.blk'), it = findItem(b.dataset.key, b.dataset.date); if (!it) break;
      const s0 = D.toMin(it.start); let e0 = D.toMin(it.end); if (e0 <= s0) e0 = 1440;
      taskForm(null, { date: b.dataset.date, start: it.start, end: D.fromMin(Math.min(s0 + 60, e0) % 1440), category: it.cat || 'other' });
      break;
    }
    case 'right-hide': case 'right-show': e.preventDefault(); state.settings.rightHidden = a.dataset.act === 'right-hide'; save(true); render(); break;
    case 'edit-goal': goalForm(state.goals.find(g => g.id === a.dataset.gid)); break;
    case 'goal-step': toggleGoalStep(a.dataset.sid); break;
    case 'voice': voiceModal(a.dataset.mode); break;
    case 'reminders': case 'go-reminders': e.preventDefault(); go('reminders'); break;
    case 'owl-next': owlTick(); break;
    case 'owl-timer': { const it = findItem(a.dataset.key, a.dataset.date); if (it) timerModal(it, a.dataset.date); break; }
    case 'rem-min': {
      const m = Number(a.dataset.v); if (m === state.settings.remindMins) break;
      state.settings.remindMins = m;
      for (const r of state.routines) r.dirty = true;
      for (const t of state.tasks) if (t.date >= D.iso(D.today())) t.dirty = true;
      save(); render(); pushChanges();
      toast(m ? `🔔 Reminders ${REM_OPTS.find(o => o[0] === m)[1]} before each task` : 'Reminders off');
      if (m && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission().then(render);
      break;
    }
    case 'rem-allow': Notification.requestPermission().then(render); break;
    case 'rem-test': owlNudge({ text: 'Eat a heavy meal 🍗', sub: 'GYM starts at 7:00 PM · in 1 hour', tag: 'test' }); break;
    case 'rk-days': e.preventDefault(); rkDays = Number(a.dataset.n); renderRoutines(); break;
    case 'sleep': sleepModal(a.dataset.date || D.iso(cur)); break;
    case 'p-mode': e.preventDefault(); pMode = a.dataset.m; pAnchor = null; render(); break;
    case 'p-prev': case 'p-next': {
      const k = a.dataset.act === 'p-next' ? 1 : -1, b = pAnchor || D.today();
      pAnchor = pMode === 'week' ? D.addDays(b, 7 * k) : new Date(b.getFullYear(), b.getMonth() + k, 1); render(); break;
    }
    case 'google': e.preventDefault(); googleModal(); break;
    case 'open-item-chip': openItem(null, null, a.dataset.date, a.dataset.key); break;
    case 'open-item': if (host) openItem(host.dataset.kind, host.dataset.id, host.dataset.date, host.dataset.key); break;
    case 'toggle-done': {
      const it = findItem(host.dataset.key, host.dataset.date); if (!it) break;
      const eff = it.hostDate || host.dataset.date, past = eff < D.iso(D.today());
      if (!isToday(eff) && !past) break;
      const now = !it.done;
      setDone(it, now);
      if (past) { toast(`Marked <b>${esc(it.name)}</b> as ${now ? 'done' : 'not done'}`, () => setDone(it, !now)); break; }
      if (now) { if (state.timer?.key === it.key) T.finish(); reflectModal({ ...it, done: true }, host.dataset.date, true); }
      else toast(`Marked <b>${esc(it.name)}</b> as not done`);
      break;
    }
    case 'timer': { const it = findItem(host.dataset.key, host.dataset.date); if (it && isToday(it.hostDate || host.dataset.date)) timerModal(it, host.dataset.date); break; }
    case 'open-timer': timerModal(null); break;
    case 'reflect-day': reflectModal({ kind: 'day', key: `day|${a.dataset.date}`, name: 'My day', refl: state.reflections[`day|${a.dataset.date}`] }, a.dataset.date); break;
    case 'past-day': pastDayModal(a.dataset.date); break;
    case 'refresh-sum': {
      const d = a.dataset.date; a.disabled = true; a.textContent = 'Writing…';
      refreshSummary(d).then(() => { render(); if ($('#mcard [data-past]')) pastDayModal(d); });
      break;
    }
    case 'apply-sug': applySuggestion(a.dataset.date, Number(a.dataset.i)); break;
  }
});

document.addEventListener('change', e => {
  if (e.target.dataset.act === 'toggle-active') {
    const r = state.routines.find(x => x.id === e.target.closest('[data-id]').dataset.id);
    r.active = e.target.checked; r.dirty = true; save(); render();
    toast(`${r.active ? 'Turned on' : 'Turned off'} <b>${esc(r.name)}</b>`); pushChanges();
  }
});

document.addEventListener('submit', e => {
  if (e.target.dataset.form !== 'quick') return;
  e.preventDefault();
  const name = e.target.q.value.trim();
  taskForm(null, { name, date: D.iso(cur) });
});

/* ------------------------------------------------- done / item sheet */

function setDone(it, val) {
  if (it.kind === 'routine') { if (val) state.done[it.key] = true; else delete state.done[it.key]; }
  else if (it.kind === 'task') { const t = state.tasks.find(x => x.id === it.id); if (!t) return; t.done = val; t.dirty = true; }
  else if (it.kind === 'goal') { const [, st] = findGoalStep(it.id); if (!st) return; st.done = val; st.doneAt = val ? D.iso(D.today()) : null; st.dirty = true; }
  save(); render(); if (it.kind !== 'routine') pushChanges();
}

function itemSheet(it, date) {
  const c = it.kind === 'goal' ? { icon: '🎯', label: `Goal step · ${esc(it.goal)}` } : CATS[it.cat] || CATS.other, r = it.kind === 'routine' ? state.routines.find(x => x.id === it.id) : null;
  const dl = D.fromIso(date).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
  const timing = state.timer?.key === it.key, eff = it.hostDate || date;
  openModal(`<div class="frm sheet">
    <div class="hd"><div><small>${c.icon} ${c.label}${r ? ` · ↻ ${esc(it.rep)}` : ''}</small><h2>${it.priority ? '<span class="star">★</span> ' : ''}${esc(it.name)}</h2>
      <div class="when">${dl} · ${timeText(it)}${it.allDay ? '' : ' · ' + D.dur(it.start, it.end)}</div>${it.linkGoal ? `<div class="gtag big">🎯 Toward your goal: <b>${esc(it.linkGoal)}</b></div>` : ''}${it.notes ? `<p class="tnotes">${esc(it.notes)}</p>` : ''}</div><button type="button" class="ib" data-close>✕</button></div>
    ${it.moved ? `<div class="moved"><span>⇄ Moved for this day only (usually ${D.fmt12(timeOn(r, D.fromIso(it.orig)).start)}${it.orig !== date ? `, ${D.DOW[D.wd(D.fromIso(it.orig))]}` : ''})</span><button class="lk" data-reset>Put back</button></div>` : ''}
    ${it.done || it.focusMin ? `<div class="gain">${it.done ? '<div class="y"><b>✓ Done</b>finished</div>' : ''}${it.focusMin ? `<div><b>${fmtMins(it.focusMin)}</b>focused</div>` : ''}</div>` : ''}
    ${it.refl?.text || it.refl?.mood ? `<div class="rnote"><span class="rl">Your reflection ${it.refl.mood ? MOODS[it.refl.mood] : ''}</span>${esc(it.refl.text || '')}</div>` : ''}
    <div class="acts">
      <button class="btn ${isToday(eff) ? 'ghost' : 'pri'}" data-edit>Edit${r ? ' routine' : it.kind === 'goal' ? ' goal' : ''}</button>
      ${eff < D.iso(D.today()) ? `${it.refl?.text ? '<button class="btn ghost" data-refl>📝 Reflection</button>' : ''}${it.done ? '<button class="btn ghost" data-undone>Not done</button>' : '<button class="btn ghost" data-pdone>✓ Mark done</button>'}`
        : !isToday(eff) ? (it.refl?.text ? '<button class="btn ghost" data-refl>📝 Reflection</button>' : '')
        : it.done ? '<button class="btn ghost" data-undone>Not done</button><button class="btn pri" data-refl>📝 Reflection</button>'
        : `<button class="btn ghost" data-done>✓ Done</button>${canTime(it) || timing ? `<button class="btn pri" data-timer>${timing ? '◆ Open timer' : '▶ Focus timer'}</button>` : ''}`}
    </div></div>`, card => {
    card.querySelectorAll('[data-close]').forEach(b => b.onclick = closeModal);
    card.querySelector('[data-edit]').onclick = () => { closeModal(); if (r) routineForm(r); else if (it.kind === 'goal') goalForm(state.goals.find(g => g.id === it.gid)); else taskForm(state.tasks.find(t => t.id === it.id)); };
    card.querySelector('[data-timer]')?.addEventListener('click', () => timerModal(it, date));
    card.querySelector('[data-done]')?.addEventListener('click', () => { setDone(it, true); if (state.timer?.key === it.key) T.finish(); reflectModal({ ...it, done: true }, date, true); });
    card.querySelector('[data-pdone]')?.addEventListener('click', () => { setDone(it, true); closeModal(); toast(`Marked <b>${esc(it.name)}</b> as done`, () => setDone(it, false)); });
    card.querySelector('[data-undone]')?.addEventListener('click', () => { setDone(it, false); closeModal(); toast(`Marked <b>${esc(it.name)}</b> as not done`); });
    card.querySelector('[data-refl]')?.addEventListener('click', () => reflectModal(it, date));
    card.querySelector('[data-reset]')?.addEventListener('click', () => {
      const u = timeOn(r, D.fromIso(it.orig));
      state.overrides[it.key] = { date: it.orig, start: u.start, end: u.end, dirty: true };
      save(); closeModal(); render(); pushChanges(); toast(`Put <b>${esc(it.name)}</b> back to ${D.fmt12(u.start)}`);
    });
  });
}

/* ---------------------------------------------------------- focus timer */

function timerModal(it, date, opts = {}) {
  if (!it && !state.timer) return;
  if (state.timer && (!it || state.timer.key === it.key)) return runningModal();
  if (state.timer && it && !opts.switchOk) {
    return openModal(`<div class="frm"><div class="hd"><div><small>Focus timer</small><h2>Switch timers?</h2></div><button type="button" class="ib" data-close>✕</button></div>
      <p class="help">Stop the timer for <b>${esc(state.timer.name)}</b> and start <b>${esc(it.name)}</b>?</p>
      <div class="acts"><button type="button" class="btn ghost" data-close>Keep the current one</button><button type="button" class="btn pri" data-sw>Switch</button></div></div>`, card => {
      card.querySelectorAll('[data-close]').forEach(b => b.onclick = closeModal);
      card.querySelector('[data-sw]').onclick = () => timerModal(it, date, { switchOk: true });
    });
  }
  openModal(`<div class="frm">${T.setupHTML(it, date)}</div>`, card => {
    card.querySelectorAll('[data-close]').forEach(b => b.onclick = closeModal);
    const fb = card.querySelector('#finishBy');
    card.querySelectorAll('[data-field=len] button').forEach(b => b.onclick = () => { card.querySelectorAll('[data-field=len] button').forEach(x => x.classList.toggle('on', x === b)); fb.value = ''; });
    fb.oninput = () => card.querySelectorAll('[data-field=len] button').forEach(x => x.classList.remove('on'));
    card.querySelector('[data-start]').onclick = () => {
      let ms;
      if (fb.value) {
        const n = new Date(), t = new Date(n); const [h, m] = fb.value.split(':').map(Number); t.setHours(h, m, 0, 0);
        if (t <= n) t.setDate(t.getDate() + 1);
        ms = t - n;
      } else {
        const on = card.querySelector('[data-field=len] .on');
        if (!on) { card.querySelector('#ferr').textContent = 'Pick how long, or a time to finish by.'; return; }
        ms = Number(on.dataset.m) * 60000;
      }
      if (ms < 60000) { card.querySelector('#ferr').textContent = 'Pick at least 1 minute.'; return; }
      T.start({ ...it, orig: it.orig || date }, ms);
      runningModal(); render();
    };
  });
}

function runningModal() {
  const t = state.timer; if (!t) return;
  openModal(`<div class="frm">${T.runningHTML()}</div>`, card => {
    card.querySelectorAll('[data-min]').forEach(b => b.onclick = closeModal);
    card.querySelector('[data-add]').onclick = () => T.addMinutes(15);
    card.querySelector('[data-pause]').onclick = () => state.timer.pausedLeft != null ? T.resume() : T.pause();
    card.querySelector('[data-stop]').onclick = () => {
      const res = T.finish(); closeModal(); render();
      toast(`Stopped <b>${esc(t.name)}</b>${res?.minutes ? ` · ${fmtMins(res.minutes)} focus saved` : ''}`);
    };
    card.querySelector('[data-done]').onclick = () => {
      const res = T.finish();
      const date = t.kind === 'routine' ? (state.overrides[t.key]?.date || t.orig) : t.kind === 'goal' ? (findGoalStep(t.id)[1]?.date || t.orig) : (state.tasks.find(x => x.id === t.id)?.date || t.orig);
      const it = findItem(t.key, date) || { ...t, done: false };
      if (!it.done) setDone(it, true);
      reflectModal({ ...it, done: true, focusMin: state.focus[t.key] || res?.minutes || 0 }, date, true);
    };
    T.tick();
  });
}

/* ----------------------------------------------------------- reflection */

function confetti() {
  const cols = ['#ffd23f', '#5ea3ff', '#3fd5ff', '#ffe58a', '#2f7bff'];
  return `<div class="confetti">${Array.from({ length: 18 }, (_, i) => `<i style="left:${5 + i * 5.2}%;background:${cols[i % 5]};animation-delay:${(i % 6) * 60}ms"></i>`).join('')}</div>`;
}

function reflectModal(it, date, justDone = false) {
  const prev = it.refl || state.reflections[it.key] || {};
  const isDay = it.kind === 'day';
  let mood = prev.mood || 0, raw = prev.raw || '', listening = false, cleanedFor = prev.text || '', keepExact = false;
  const lang = () => state.settings.voiceLang || 'en';
  openModal(`<div class="frm">
    ${justDone ? confetti() : ''}
    <div class="hd"><div><small>${isDay ? 'Reflect on your day' : justDone ? 'Nice work!' : 'Reflection'}</small><h2>${isDay ? D.fromIso(date).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' }) : `<span class="star">✓</span> ${esc(it.name)}`}</h2></div><button type="button" class="ib" data-close>✕</button></div>
    ${!isDay && (it.focusMin || justDone) ? `<div class="gain"><div class="y"><b>✓ Done</b>${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</div>${it.focusMin ? `<div><b>${fmtMins(it.focusMin)}</b>focused</div>` : ''}<div><b>${D.dur(it.start, it.end)}</b>planned</div></div>` : ''}
    <label class="l">How did it go?</label>
    <div class="emo">${[1, 2, 3, 4].map(m => `<button type="button" data-mood="${m}" class="${mood === m ? 'on' : ''}" aria-label="mood ${m}">${MOODS[m]}</button>`).join('')}</div>
    <label class="l">${isDay ? 'What did you do today? What will you do tomorrow?' : 'What did you do? Anything to fix next time?'}</label>
    <div class="ta"><textarea id="rt" placeholder="Type here, or tap the mic and just talk…">${esc(prev.text || '')}</textarea>
      <button type="button" class="micb" id="mic" aria-label="Talk">🎤</button></div>
    <div class="langrow"><span class="vstate" id="vs">${speechSupported ? 'Tap 🎤 and talk. Grammar is fixed automatically.' : NO_VOICE}</span>
      <span class="lang" role="group" aria-label="Language I speak"><button type="button" data-lang="en" class="${lang() === 'en' ? 'on' : ''}">English</button><button type="button" data-lang="fil" class="${lang() === 'fil' ? 'on' : ''}">Filipino</button></span></div>
    <div id="cl" hidden><div class="raw"><span class="rl">You said</span><span id="rawt"></span></div>
      <div class="fixd"><span class="rl" id="cls">✦ Cleaned up</span><span id="fixt"></span><small id="chg"></small></div>
      <button type="button" class="btn ghost keepb" id="keep">↶ Keep my exact words</button></div>
    <div class="err" id="ferr"></div>
    <div class="acts"><button type="button" class="btn ghost" data-close>${justDone ? 'Skip' : 'Cancel'}</button><button type="button" class="btn pri" id="sv">✓ Save</button></div>
  </div>`, card => {
    const rt = card.querySelector('#rt'), vs = card.querySelector('#vs'), mic = card.querySelector('#mic');
    card.querySelectorAll('[data-close]').forEach(b => b.onclick = () => { closeModal(); if (justDone) toast(`✓ Done: <b>${esc(it.name)}</b>`); });
    card.querySelectorAll('[data-mood]').forEach(b => b.onclick = () => { mood = mood === +b.dataset.mood ? 0 : +b.dataset.mood; card.querySelectorAll('[data-mood]').forEach(x => x.classList.toggle('on', +x.dataset.mood === mood)); });
    card.querySelectorAll('[data-lang]').forEach(b => b.onclick = () => {
      state.settings.voiceLang = b.dataset.lang; save();
      card.querySelectorAll('[data-lang]').forEach(x => x.classList.toggle('on', x === b));
    });
    const clean = async src => {
      const text = src.trim(); if (!text) return;
      raw = text; keepExact = false; vs.classList.remove('live'); vs.textContent = 'Fixing grammar…';
      const res = await cleanText(text, it.name, lang());
      if (!card.isConnected) return null;
      rt.value = res.text; cleanedFor = res.text;
      card.querySelector('#cl').hidden = false;
      card.querySelector('#rawt').textContent = text;
      card.querySelector('#fixt').textContent = res.text;
      card.querySelector('#chg').textContent = res.changes || '';
      card.querySelector('#cls').textContent = res.source === 'ai' ? '✦ Cleaned up by Claude' : '✦ Cleaned up';
      vs.textContent = res.text === text ? 'Looks good.' : res.source === 'ai' ? 'Grammar fixed.' : 'Grammar fixed (basic).';
      return res;
    };
    card.querySelector('#keep').onclick = () => { rt.value = raw; cleanedFor = raw; keepExact = true; card.querySelector('#cl').hidden = true; vs.textContent = 'Keeping your exact words.'; };
    rt.addEventListener('blur', () => setTimeout(() => { if (card.isConnected && !listening && !keepExact && rt.value.trim() && rt.value.trim() !== cleanedFor.trim()) clean(rt.value); }, 200));
    mic.onclick = () => {
      if (!speechSupported) { vs.textContent = NO_VOICE; card.querySelector('textarea')?.focus(); return; }
      if (listening) { stopVoice?.(); return; }
      const base = rt.value.trim() ? rt.value.trim() + ' ' : '';
      listening = true; mic.classList.add('on'); vs.classList.add('live'); vs.textContent = '● Listening… tap the mic again when you are done.';
      stopVoice = listen({
        lang: lang() === 'fil' ? 'fil-PH' : 'en-US',
        onText: t => { rt.value = base + t; },
        onError: m => { vs.classList.remove('live'); vs.textContent = m; },
        onEnd: () => { listening = false; stopVoice = null; mic.classList.remove('on'); if (card.isConnected && rt.value.trim() !== base.trim()) clean(rt.value); else if (card.isConnected && vs.classList.contains('live')) { vs.classList.remove('live'); vs.textContent = 'Stopped.'; } },
      });
    };
    card.querySelector('#sv').onclick = async () => {
      // fix the grammar automatically unless "Keep my exact words" was chosen
      if (!keepExact && rt.value.trim() && rt.value.trim() !== cleanedFor.trim()) {
        const sv = card.querySelector('#sv'); sv.disabled = true; sv.textContent = 'Fixing grammar…';
        const res = await clean(rt.value); if (!res) return;
      }
      const text = rt.value.trim();
      if (!text && !mood) { if (state.reflections[it.key]) delete state.reflections[it.key]; save(); closeModal(); render(); if (justDone) toast(`✓ Done: <b>${esc(it.name)}</b>`); return; }
      state.reflections[it.key] = { text, raw: raw && raw !== text ? raw : '', mood, at: Date.now(), date, name: it.name };
      save(); closeModal(); render();
      toast('Reflection saved · writing your day summary…');
      refreshSummary(date).then(() => { render(); toast(`✦ Day summary updated${state.days[date]?.suggestions?.length ? ' · suggestions for tomorrow ready' : ''}`, null, [{ label: 'View', fn: () => pastDayModal(date) }]); });
    };
  });
}

/* ---------------------------------------------- day summary + suggestions */

function dayPayload(date) {
  const d = D.fromIso(date);
  const n = new Date(), nowMin = n.getHours() * 60 + n.getMinutes(), isToday = date === D.iso(D.today());
  const items = itemsFor(d).filter(i => !i.allDay).map(i => ({
    name: i.name, kind: i.kind, start: i.start, end: i.end, priority: !!i.priority, done: !!i.done,
    status: i.done ? 'done' : isToday && D.toMin(i.start) + lenOf(i) > nowMin ? 'upcoming' : 'missed',
    focusMin: i.focusMin || 0, mood: i.refl?.mood || null, reflection: i.refl?.text || null,
  }));
  const nextItems = itemsFor(D.addDays(d, 1)).filter(i => !i.allDay).map(i => ({ name: i.name, kind: i.kind, start: i.start, end: i.end }));
  const dn = state.reflections[`day|${date}`];
  const ls = sleepFor(D.iso(D.addDays(d, -1))), tn = sleepFor(date);
  const sleep = ls || tn ? { lastNight: ls ? { bedtime: ls.start, wake: ls.end, minutes: lenOf(ls) } : null, tonightBedtime: tn?.start || null } : null;
  return { date, weekday: D.DOW[D.wd(d)], now: isToday ? D.fromMin(nowMin) : null, items, nextItems, dayNote: dn ? { text: dn.text, mood: dn.mood || null } : null, sleep };
}

const sumBusy = new Set();
async function refreshSummary(date) {
  if (sumBusy.has(date)) return;
  sumBusy.add(date);
  try {
    const res = await summarizeDay(dayPayload(date));
    state.days[date] = { summary: res.summary, suggestions: res.suggestions || [], source: res.source, at: Date.now(), applied: [] };
    save();
  } finally { sumBusy.delete(date); }
}

function sleepLine(date) {
  const ls = sleepFor(D.iso(D.addDays(D.fromIso(date), -1))), tn = sleepFor(date);
  if (!ls && !tn) return `<button class="sleepln" data-act="sleep" data-date="${date}">😴 Set your sleep time</button>`;
  return `<button class="sleepln" data-act="sleep" data-date="${date}" title="Edit sleep"><i>😴 ${ls ? `Slept <b>${fmtMins(lenOf(ls))}</b> last night (${D.fmt12(ls.start)} – ${D.fmt12(ls.end)})` : 'Sleep'}${tn ? ` · bedtime tonight <b>${D.fmt12(tn.start)}</b>` : ''}</i><span>Edit</span></button>`;
}
function summaryCard(date) {
  const s = state.days[date], next = D.DOW[D.wd(D.addDays(D.fromIso(date), 1))];
  if (!s) return `<div class="sumcard empty2">${sleepLine(date)}<p>Reflect on your tasks and a short summary of the day appears here, with suggestions for ${next}.</p>
    <button class="btn ghost" data-act="refresh-sum" data-date="${date}">✦ Write day summary</button></div>`;
  return `<div class="sumcard"><h4>✦ Day summary <small>${s.source === 'ai' ? 'by Claude' : 'auto'}</small><button class="lk" data-act="refresh-sum" data-date="${date}">↻ Update</button></h4>
    ${sleepLine(date)}<p>${esc(s.summary)}</p>
    ${s.suggestions.length ? `<h5>Suggestions for ${next}</h5>${s.suggestions.map((g, i) => sugRow(date, g, i, s)).join('')}` : ''}</div>`;
}
const sugRow = (date, g, i, s) => `<div class="sug"><span>${esc(g.text)}</span>${g.task ? (s.applied.includes(i) ? '<span class="ok">✓ Added</span>'
  : `<button data-act="apply-sug" data-date="${date}" data-i="${i}">＋ Add ${D.fmt12(g.task.start)}</button>`) : ''}</div>`;

/** On a day, show the suggestions written the evening before. */
function prevSuggestions(date) {
  const y = D.iso(D.addDays(D.fromIso(date), -1)), s = state.days[y];
  if (!s?.suggestions?.length || D.fromIso(date) < D.today()) return '';
  return `<div class="sumcard"><h4>✦ From yesterday's reflection</h4>${s.suggestions.map((g, i) => sugRow(y, g, i, s)).join('')}</div>`;
}

function dayNoteHTML(date) {
  const n = state.reflections[`day|${date}`];
  return n ? `<div class="rnote" data-act="reflect-day" data-date="${date}" style="cursor:pointer"><span class="rl">My day ${n.mood ? MOODS[n.mood] : ''} · tap to edit</span>${esc(n.text)}</div>`
    : `<button class="btn ghost refl" data-act="reflect-day" data-date="${date}">📝 Reflect on the day</button>`;
}

function applySuggestion(date, i) {
  const s = state.days[date], g = s?.suggestions?.[i];
  if (!g?.task || s.applied.includes(i)) return;
  const next = D.iso(D.addDays(D.fromIso(date), 1));
  const src = itemsFor(D.fromIso(date)).find(i => i.name.toLowerCase() === g.task.name.toLowerCase());
  const t = { id: uid(), name: g.task.name.slice(0, 80), date: next, start: g.task.start, end: g.task.end, category: src?.cat && src.cat !== 'gcal' ? src.cat : 'other', priority: !!src?.priority, sync: true, done: false, gcalId: null, dirty: true };
  state.tasks.push(t); s.applied.push(i); save(); render(); pushChanges();
  if ($('#mcard [data-past]')) pastDayModal(date);
  toast(`Added <b>${esc(t.name)}</b> · ${D.DOW[D.wd(D.fromIso(next))]} ${D.fmt12(t.start)}`, () => {
    state.tasks = state.tasks.filter(x => x.id !== t.id); s.applied = s.applied.filter(x => x !== i); save(); render();
  });
}

function pastDayModal(date) {
  const d = D.fromIso(date), items = itemsFor(d), mine = items.filter(i => i.kind !== 'gcal');
  const done = mine.filter(i => i.done), focus = mine.reduce((a, i) => a + (i.focusMin || 0), 0);
  const moods = mine.map(i => i.refl?.mood).concat(state.reflections[`day|${date}`]?.mood).filter(Boolean);
  const avg = moods.length ? Math.round(moods.reduce((a, b) => a + b, 0) / moods.length) : 0;
  openModal(`<div class="frm" data-past="${date}">
    <div class="hd"><div><small>What you did</small><h2>${d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</h2></div><button type="button" class="ib" data-close>✕</button></div>
    <div class="gain"><div class="${mine.length && done.length === mine.length ? 'y' : ''}"><b>${done.length} of ${mine.length}</b>done</div><div><b>${focus ? fmtMins(focus) : '–'}</b>focused</div><div><b>${avg ? MOODS[avg] : '–'}</b>mood</div></div>
    <label class="l">Tasks</label>
    <div class="pastlist">${items.length ? items.map(i => `<div class="task${i.done ? ' done' : ''}${i.priority ? ' imp' : ''}">
      ${i.kind === 'gcal' ? '<span class="gd">G</span>' : i.done ? '<span class="ck">✓</span>' : '<span class="x">✕</span>'}
      <div class="t"><b>${i.priority ? '<span class="star">★</span> ' : ''}${esc(i.name)}</b><small>${timeText(i)}${i.focusMin ? ` · ◆ ${fmtMins(i.focusMin)} focus` : ''}</small>
      ${i.refl?.text ? `<span class="note1" style="white-space:normal">${i.refl.mood ? MOODS[i.refl.mood] + ' ' : ''}“${esc(i.refl.text)}”</span>` : ''}</div></div>`).join('') : '<div class="empty">Nothing was planned.</div>'}</div>
    ${state.reflections[`day|${date}`]?.text ? `<div class="rnote"><span class="rl">My day</span>${esc(state.reflections[`day|${date}`].text)}</div>` : ''}
    <label class="l">Summary</label>
    <div id="sumslot">${summaryCard(date)}</div>
    <div class="acts"><button class="btn ghost" data-add>＋ Add what you did</button><button class="btn ghost" data-reflect>📝 Reflect</button><button class="btn pri" data-open>Open day →</button></div>
  </div>`, card => {
    card.querySelector('[data-add]').onclick = () => taskForm(null, { date, start: '09:00', end: '10:00', onSaved: () => setTimeout(() => pastDayModal(date), 0) });
    card.querySelectorAll('[data-close]').forEach(b => b.onclick = closeModal);
    card.querySelector('[data-open]').onclick = () => { closeModal(); go('day', d); };
    card.querySelector('[data-reflect]').onclick = () => reflectModal({ kind: 'day', key: `day|${date}`, name: 'My day', refl: state.reflections[`day|${date}`] }, date);
    // first visit to a past day with tasks: write the summary automatically
    if (!state.days[date] && mine.length) {
      card.querySelector('#sumslot').innerHTML = '<div class="sumcard empty2"><p>✦ Writing the summary…</p></div>';
      refreshSummary(date).then(() => {
        const slot = document.querySelector(`#mcard [data-past="${date}"] #sumslot`);
        if (slot) slot.innerHTML = summaryCard(date);
        render();
      });
    }
  });
}

/* ----------------------------------- drag tasks and routines to a new time */

let drag = null, dragJustEnded = false;
document.addEventListener('pointerdown', e => {
  const b = e.target.closest('.blk[data-kind=task], .blk[data-kind=routine], .blk[data-kind=goal]');
  if (!b || e.button > 0 || e.target.closest('.addin, .unplace')) return;
  const item = findItem(b.dataset.key, b.dataset.date);
  if (!item) return;
  const r = b.getBoundingClientRect();
  drag = { b, item, date: b.dataset.date, x0: e.clientX, y0: e.clientY, offY: e.clientY - r.top, moved: false, target: null, resize: !!e.target.closest('.rsz') };
  drag.nodrag = !!b.dataset.cont && !drag.resize;
  if (drag.resize) e.preventDefault();
  b.setPointerCapture(e.pointerId);
});
document.addEventListener('pointermove', e => {
  if (!drag || drag.nodrag) return;
  const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
  if (!drag.moved && Math.hypot(dx, dy) < 6) return;
  drag.moved = true;
  if (drag.resize) {
    const PX = pxPerHour(), s0 = D.toMin(drag.item.start), own = drag.b.closest('.col');
    let col = document.elementFromPoint(e.clientX, e.clientY)?.closest('.col');
    if (!col || !col.closest('#dtl') || !own.closest('#dtl')) col = own;   // only the Day view runs on past midnight
    let m = Math.round((e.clientY - col.getBoundingClientRect().top) / PX * 60 / 15) * 15 + 1440 * dayDiff(col.dataset.date, drag.date);
    m = Math.max(s0 + 15, Math.min(m, own.closest('#dtl') ? s0 + 1425 : 1440));
    const bTop = Math.max(s0, 1440 * dayDiff(own.dataset.date, drag.date));
    drag.b.classList.add('sizing');
    drag.b.style.height = Math.max((m - bTop) / 60 * PX - 3, 16) + 'px';
    drag.target = { date: drag.date, start: s0, len: m - s0 };
    let z = drag.b.querySelector('.sztip'); if (!z) { z = document.createElement('em'); z.className = 'sztip'; drag.b.appendChild(z); }
    z.textContent = `${D.fmt12(drag.item.start)} – ${D.fmt12(D.fromMin(m % 1440))}`;
    return;
  }
  drag.b.classList.add('lift');
  drag.b.style.transform = `translate(${dx}px,${dy}px) rotate(-2deg)`;
  drag.b.style.pointerEvents = 'none';
  const col = document.elementFromPoint(e.clientX, e.clientY)?.closest('.col');
  $$('.drop').forEach(x => x.remove());
  if (!col) { drag.target = null; return; }
  const PX = pxPerHour(), len = lenOf(drag.item);
  let m = Math.round(((e.clientY - drag.offY) - col.getBoundingClientRect().top) / PX * 60 / 15) * 15;
  m = Math.max(0, Math.min(m, 1440 - 15));
  drag.target = { date: col.dataset.date, start: m, len };
  const z = document.createElement('div'); z.className = 'drop';
  z.style.top = m / 60 * PX + 'px'; z.style.height = Math.max(Math.min(len, 1440 - m) / 60 * PX - 3, 16) + 'px';
  z.innerHTML = `<span>${D.DOW[D.wd(D.fromIso(col.dataset.date))]} ${D.fmt12(D.fromMin(m))} – ${D.fmt12(D.fromMin((m + len) % 1440))}</span>`;
  col.appendChild(z);
});
const whenText = (date, start) => `${D.DOW[D.wd(D.fromIso(date))]} ${D.fmt12(start)}`;
function endDrag(e, cancelled) {
  if (!drag) return;
  const d = drag; drag = null;
  $$('.drop').forEach(x => x.remove());
  if (!d.moved) { if (!cancelled) itemSheet(d.item, d.date); return; }
  dragJustEnded = true; setTimeout(() => dragJustEnded = false, 50);
  if (cancelled || !d.target) { render(); return; }
  const start = D.fromMin(d.target.start), end = D.fromMin((d.target.start + d.target.len) % 1440), date = d.target.date;
  if (d.item.inRoutine) { placeInRoutine(d, date); return; }
  if (d.item.kind === 'goal' && d.resize) {
    const [, st] = findGoalStep(d.item.id); if (!st) return render();
    const before = st.end; st.end = end; st.dirty = true; save(); render(); pushChanges();
    toast(`<b>${esc(st.name)}</b> now ends at ${D.fmt12(end)}`, () => { st.end = before; st.dirty = true; save(); render(); pushChanges(); });
    return;
  }
  if (d.item.kind === 'goal') { dropStep(d.item.id, date, d.target.start); return; }
  if (d.resize) {
    if (end === d.item.end) { render(); return; }
    if (d.item.kind === 'task') {
      const t = state.tasks.find(x => x.id === d.item.id); if (!t) return render();
      const before = t.end; t.end = end; t.dirty = true;
      save(); render(); pushChanges();
      toast(`<b>${esc(t.name)}</b> now ends at ${D.fmt12(end)}${gcal.connected && t.sync !== false ? ' · Google updated' : ''}`, () => { t.end = before; t.dirty = true; save(); render(); pushChanges(); });
      return;
    }
    moveRoutineDay(d.item, d.date, d.item.start, end, true);
    return;
  }
  if (date === d.date && start === d.item.start) { render(); return; }
  if (d.item.kind === 'task' || d.item.kind === 'goal') {
    const t = d.item.kind === 'goal' ? findGoalStep(d.item.id)[1] : state.tasks.find(x => x.id === d.item.id); if (!t) return render();
    const before = { date: t.date, start: t.start, end: t.end };
    Object.assign(t, { date, start, end, dirty: true });
    save(); render(); pushChanges();
    toast(`Moved <b>${esc(t.name)}</b> to ${whenText(date, start)}${gcal.connected && t.sync !== false ? ' · Google updated' : ''}`, () => {
      Object.assign(t, before, { dirty: true }); save(); render(); pushChanges();
    });
    return;
  }
  moveRoutineDay(d.item, date, start, end);
}

/** A goal step dropped on the calendar: inside its linked routine when the time falls in it, else at that time. */
function dropStep(sid, date, m) {
  const [g, st] = findGoalStep(sid); if (!st) return render();
  const before = { date: st.date, start: st.start, end: st.end, pos: st.pos ? { ...st.pos } : undefined };
  let host = null;
  if (g.routineId) for (const [hd, abs] of [[date, m], [D.iso(D.addDays(D.fromIso(date), -1)), m + 1440]]) {
    const r = routinesOn(D.fromIso(hd)).find(x => x.id === g.routineId); if (!r) continue;
    const rs = D.toMin(r.start), rl = lenOf(r);
    if (abs >= rs && abs < rs + rl) { const len = Math.min(st.pos?.len || 60, rl); Object.assign(st, { date: hd, start: '', end: '', pos: { off: Math.min(abs - rs, rl - len), len } }); host = r; break; }
  }
  if (!host) { Object.assign(st, { date, start: D.fromMin(m), end: D.fromMin(Math.min(m + 60, 1439)) }); delete st.pos; }
  st.dirty = true; save(); render(); pushChanges();
  toast(`Placed <b>${esc(st.name)}</b> ${host ? `inside <b>${esc(host.name)}</b>` : `on ${whenText(st.date, st.start)}`}`, () => {
    Object.assign(st, before); if (!before.pos) delete st.pos; st.dirty = true; save(); render(); pushChanges();
  });
}
/** Take a goal step off the calendar; it stays in the goal's list. */
function unplaceStep(sid) {
  const [, st] = findGoalStep(sid); if (!st) return;
  const before = { date: st.date, start: st.start, end: st.end, pos: st.pos ? { ...st.pos } : undefined };
  Object.assign(st, { date: '', start: '', end: '' }); delete st.pos; st.dirty = true; save(); render(); pushChanges();
  toast(`Took <b>${esc(st.name)}</b> off the calendar`, () => { Object.assign(st, before); if (!before.pos) delete st.pos; st.dirty = true; save(); render(); pushChanges(); });
}

/* drag a step from the right panel onto the calendar */
let sdrag = null;
document.addEventListener('pointerdown', e => {
  const r = e.target.closest('.gst[data-sid]'); if (!r || e.button > 0 || e.target.closest('.ck')) return;
  sdrag = { sid: r.dataset.sid, r, x0: e.clientX, y0: e.clientY, moved: false, ghost: null, target: null };
  r.setPointerCapture(e.pointerId); e.preventDefault();
});
document.addEventListener('pointermove', e => {
  if (!sdrag) return;
  if (!sdrag.moved && Math.hypot(e.clientX - sdrag.x0, e.clientY - sdrag.y0) < 6) return;
  if (!sdrag.moved) { sdrag.moved = true; const g = document.createElement('div'); g.className = 'sghost'; g.textContent = '🎯 ' + sdrag.r.querySelector('b').textContent; document.body.appendChild(g); sdrag.ghost = g; sdrag.r.classList.add('dragging'); }
  sdrag.ghost.style.left = e.clientX + 12 + 'px'; sdrag.ghost.style.top = e.clientY - 14 + 'px';
  $$('.drop').forEach(x => x.remove());
  const col = document.elementFromPoint(e.clientX, e.clientY)?.closest('#dtl .col, #wtl .col');
  if (!col) { sdrag.target = null; sdrag.ghost.classList.remove('ok'); return; }
  const PX = pxPerHour(); let m = Math.round((e.clientY - col.getBoundingClientRect().top) / PX * 60 / 15) * 15;
  m = Math.max(0, Math.min(m, 1440 - 15));
  sdrag.target = { date: col.dataset.date, m }; sdrag.ghost.classList.add('ok');
  const z = document.createElement('div'); z.className = 'drop';
  z.style.top = m / 60 * PX + 'px'; z.style.height = Math.max(Math.min(60, 1440 - m) / 60 * PX - 3, 16) + 'px';
  z.innerHTML = `<span>${D.DOW[D.wd(D.fromIso(col.dataset.date))]} ${D.fmt12(D.fromMin(m))}</span>`;
  col.appendChild(z);
});
const endSdrag = drop => {
  if (!sdrag) return;
  const s = sdrag; sdrag = null;
  s.ghost?.remove(); s.r.classList.remove('dragging'); $$('.drop').forEach(x => x.remove());
  if (drop && s.moved && s.target) dropStep(s.sid, s.target.date, s.target.m);
  else if (drop && s.moved) toast('Drop it on the Day or Week timeline');
};
document.addEventListener('pointerup', () => endSdrag(true));
document.addEventListener('pointercancel', () => endSdrag(false));

/** A goal step inside its routine: moved or resized, it stays within the routine's time. Google keeps the step as an all-day item. */
function placeInRoutine(d, date) {
  const hd = d.item.hostDate || d.date;
  const [, st] = findGoalStep(d.item.id), host = findItem(d.item.inRoutine, hd); if (!st || !host) return render();
  const rs = D.toMin(host.start), rl = lenOf(host), before = st.pos ? { ...st.pos } : null;
  const cur = { off: D.toMin(d.item.start) + 1440 * dayDiff(d.date, hd) - rs, len: lenOf(d.item) };
  let pos;
  if (d.resize) pos = { off: cur.off, len: Math.min(Math.max(d.target.len, 15), rl - cur.off) };
  else pos = { off: Math.min(Math.max(d.target.start + 1440 * dayDiff(date, hd) - rs, 0), rl - cur.len), len: cur.len };
  pos.off = Math.round(pos.off / 15) * 15;
  if (pos.off === cur.off && pos.len === cur.len) return render();
  st.pos = pos; save(); render();
  const t0 = D.fromMin((rs + pos.off) % 1440), t1 = D.fromMin((rs + pos.off + pos.len) % 1440);
  toast(`<b>${esc(st.name)}</b> · ${D.fmt12(t0)} – ${D.fmt12(t1)} inside <b>${esc(host.name)}</b>`, () => { st.pos = before; save(); render(); });
}

/** A routine was dropped somewhere else: move only that day, and offer to change every repeat. */
function moveRoutineDay(it, date, start, end, resized = false) {
  const r = state.routines.find(x => x.id === it.id); if (!r) return;
  const prev = state.overrides[it.key] ? { ...state.overrides[it.key] } : null;
  state.overrides[it.key] = { date, start, end, dirty: true };
  save(); render(); pushChanges();
  const every = { daily: 'Every day', weekdays: 'Every weekday', weekly: 'Every week', monthly: 'Every month' }[r.repeat] || 'Always';
  toast(resized ? `<b>${esc(r.name)}</b> ends at ${D.fmt12(end)} · this day only` : `Moved <b>${esc(r.name)}</b> to ${whenText(date, start)} · this day only`, () => {
    state.overrides[it.key] = prev ? { ...prev, dirty: true } : { date: it.orig, ...timeOn(r, D.fromIso(it.orig)), dirty: true };
    save(); render(); pushChanges();
  }, [{ label: every, fn: () => applyToAll(r, it, date, start, end, prev) }]);
}

function applyToAll(r, it, date, start, end, prevOverride) {
  const before = { start: r.start, end: r.end, days: [...r.days], monthDay: r.monthDay, times: r.times ? JSON.parse(JSON.stringify(r.times)) : undefined };
  const od = D.wd(D.fromIso(it.orig)), nd = D.wd(D.fromIso(date)), usual = timeOn(r, D.fromIso(it.orig));
  if (hasDayTimes(r)) {   // only that weekday's time changes
    r.times ||= {}; delete r.times[od];
    if (start !== r.start || end !== r.end) r.times[nd] = { start, end }; else delete r.times[nd];
  } else { r.start = start; r.end = end; }
  if (date !== it.orig) {
    if (r.repeat === 'weekly') { const od = D.wd(D.fromIso(it.orig)), nd = D.wd(D.fromIso(date)); r.days = [...new Set(r.days.filter(x => x !== od).concat(nd))].sort((a, b) => a - b); }
    else if (r.repeat === 'monthly') r.monthDay = D.fromIso(date).getDate();
  }
  delete state.overrides[it.key];
  r.dirty = true; save(); render(); pushChanges();
  toast(`<b>${esc(r.name)}</b> is now ${esc(repeatLabel(r))} at ${D.fmt12(start)}`, () => {
    Object.assign(r, before, { dirty: true });
    state.overrides[it.key] = prevOverride ? { ...prevOverride, dirty: true } : { date: it.orig, start: usual.start, end: usual.end, dirty: true };
    save(); render(); pushChanges();
  });
}
document.addEventListener('pointerup', e => endDrag(e, false));
document.addEventListener('pointercancel', e => endDrag(e, true));

{ let moved = false; for (const x of [...state.routines, ...state.tasks]) if (x.category === 'youtube') { x.category = 'focus'; x.dirty = true; moved = true; } if (moved) save(); }
if (gcal.connected) pushChanges();
setInterval(() => { if (!drag && !$('#modal').classList.contains('on')) render(); }, 60000);
matchMedia('(max-width:860px)').addEventListener('change', render);

/* ---------------------------------------------------------------- goals */

const findGoalStep = id => { for (const g of state.goals) { const st = g.steps.find(x => x.id === id); if (st) return [g, st]; } return [null, null]; };
const fmtDay = iso => iso ? D.fromIso(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : '—';

function ring(pct, gold) {
  const c = 2 * Math.PI * 50;
  return `<div class="ring"><svg width="120" height="120" viewBox="0 0 120 120"><circle cx="60" cy="60" r="50" fill="none" stroke="#18223d" stroke-width="10"/>
    <circle cx="60" cy="60" r="50" fill="none" stroke="${gold ? '#ffd23f' : '#2f7bff'}" stroke-width="10" stroke-linecap="round" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${(c * (1 - pct / 100)).toFixed(1)}"/></svg><b>${pct}%</b></div>`;
}

function goalCard(g) {
  const p = goalProgress(g), left = daysLeft(g), r = g.routineId && state.routines.find(x => x.id === g.routineId);
  const dl = g.deadline ? `Deadline <b>${fmtDay(g.deadline)} · ${left > 1 ? `${left} days left` : left === 1 ? '1 day left' : left === 0 ? 'today' : `${-left} days late`}</b>` : 'No deadline';
  return `<div class="gcard${g.type === 'main' ? ' key' : ''}" data-gid="${g.id}">
    <div class="gtop">${ring(p.pct, g.type === 'main')}</div>
    <div>
      <h3>${g.type === 'main' ? '<span class="star">★</span> ' : '🎯 '}${esc(g.name)} <span class="tag ${g.type === 'main' ? 'y' : 'b'}">${g.type === 'main' ? 'Main goal' : 'General'}</span>${left != null && left < 0 && p.pct < 100 ? '<span class="tag r">Late</span>' : ''}
        <button class="lk" data-act="edit-goal" data-gid="${g.id}">Edit</button></h3>
      <div class="meta">${dl}${g.target ? ` · Target: ${esc(g.target)}` : ''}${r ? ` · Linked routine: ${esc(r.name)}` : ''} · ${p.done} of ${p.total} steps</div>
      ${g.steps.map(st => `<div class="ms${st.done ? ' done' : ''}"><button class="ck" data-act="goal-step" data-sid="${st.id}" aria-label="Step done">${st.done ? '✓' : ''}</button><span>${esc(st.name)}</span>
        <em class="${!st.done && st.date === D.iso(D.today()) ? 'y' : ''}">${st.done ? '✓ ' + fmtDay(st.doneAt || st.date) : st.date ? (st.date === D.iso(D.today()) ? 'Today · ' + stepWhen(g, st).split(' · ')[1] : stepWhen(g, st)) : 'Not on the calendar'}</em></div>`).join('')}
      ${g.hoursTarget > 0 ? `<div class="ms"><span>◆ Focus hours${r ? ` (${esc(r.name)})` : ''}</span><div class="bar"><i style="width:${Math.min(100, p.mins / 60 / g.hoursTarget * 100)}%"></i></div><em class="y">${(p.mins / 60).toFixed(1).replace('.0', '')}h / ${g.hoursTarget}h</em></div>` : ''}
    </div></div>`;
}

function renderGoals() {
  const list = [...state.goals].sort((a, b) => (a.type === 'main' ? 0 : 1) - (b.type === 'main' ? 0 : 1) || (a.deadline || '9') .localeCompare(b.deadline || '9'));
  $('#glist').innerHTML = list.map(goalCard).join('')
    + `<button class="newgoal" data-act="voice" data-mode="goal">🎤 <span>Say: <i>“I want to post 4 videos by February”</i>. I'll split it into steps and put them on your calendar.</span></button>`;
}

function mainGoalMini() {
  const g = state.goals.find(x => x.type === 'main') || state.goals[0];
  if (!g) return `<button class="gmini" data-act="new-goal"><small>★ Main goal</small><b>Set your main goal</b><em>e.g. “Monetize my YouTube channel in 1 month”</em></button>`;
  const p = goalProgress(g), left = daysLeft(g);
  return `<a class="gmini" href="#goals"><small>${g.type === 'main' ? '★ Main goal' : '🎯 Goal'}</small><b>${esc(g.name)}</b><div class="bar"><i style="width:${p.pct}%"></i></div>
    <em>${p.pct}% · ${p.done} of ${p.total} steps${left != null ? ` · ${left >= 0 ? left + ' days left' : 'late'}` : ''}</em></a>`;
}

function toggleGoalStep(sid) {
  const [g, st] = findGoalStep(sid); if (!st) return;
  st.done = !st.done; st.doneAt = st.done ? D.iso(D.today()) : null; st.dirty = true;
  save(); render(); pushChanges();
  if (st.done) toast(`✓ Step done: <b>${esc(st.name)}</b> · ${esc(g.name)} is at ${goalProgress(g).pct}%`);
}

function goalForm(g, draft) {
  const isNew = !g;
  const d = g || { name: '', type: state.goals.some(x => x.type === 'main') ? 'general' : 'main', deadline: D.iso(D.addMonths(D.today(), 1)), target: '', routineId: null, hoursTarget: 0, steps: [], sync: true, ...draft };
  let steps = (d.steps || []).map(s => ({ ...s }));
  const stepRow = (s, i) => `<div class="srow" data-i="${i}"><input class="nm" type="text" value="${esc(s.name)}" placeholder="Step" maxlength="80"><input type="date" value="${s.date || ''}"><input class="t1" type="time" value="${s.start || ''}" step="300" title="Start (optional)"><input class="t2" type="time" value="${s.end || ''}" step="300" title="End (optional)"><button type="button" class="ib" data-rm="${i}" aria-label="Remove step">✕</button></div>`;
  openModal(`<form class="frm" id="f">
    <div class="hd"><div><small>${isNew ? 'New goal' : 'Edit goal'}</small><h2>${isNew ? 'What do you want to reach?' : esc(d.name)}</h2></div><button type="button" class="ib" data-close>✕</button></div>
    ${draft?.said ? `<div class="raw"><span class="rl">What you said</span>${esc(draft.said)}</div>` : ''}
    <label class="l">Goal</label><input type="text" name="name" value="${esc(d.name)}" placeholder="e.g. Monetize my YouTube channel" maxlength="90">
    <label class="l">Type</label>${chips('type', [['main', '★ Main goal', true], ['general', 'General']], d.type)}
    <label class="l">Target (optional)</label><input type="text" name="target" value="${esc(d.target || '')}" placeholder="e.g. Post 1 YouTube video" maxlength="80">
    <label class="l">Deadline</label>
    <div class="two"><div><input type="date" name="deadline" value="${d.deadline || ''}"></div><div class="chips" data-field="dl">${[[7, '1 week'], [30, '1 month'], [90, '3 months'], [0, 'None']].map(([n, l]) => `<button type="button" data-n="${n}">${l}</button>`).join('')}</div></div>
    <div class="two"><div><label class="l">Linked routine (its focus time counts)</label><select name="routineId"><option value="">None</option>${state.routines.map(r => `<option value="${r.id}" ${r.id === d.routineId ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select></div>
      <div><label class="l">Focus hours target</label><input type="number" name="hoursTarget" min="0" max="999" value="${d.hoursTarget || ''}" placeholder="e.g. 24"></div></div>
    <label class="l">Steps (they go on your calendar in yellow)</label>
    <div class="steps" id="steps"></div>
    <div style="display:flex;gap:10px;margin-top:8px"><button type="button" class="btn ghost" id="addStep">＋ Add step</button><button type="button" class="btn ghost" id="sugg">✦ Suggest steps</button></div>
    <div class="row"><span>Add steps to Google Calendar</span>${sw('sync', d.sync !== false)}</div>
    <div class="err" id="ferr"></div>
    <div class="acts">${isNew ? '' : '<button type="button" class="btn danger" data-del>Delete</button>'}<button type="button" class="btn ghost" data-close>Cancel</button><button class="btn goldb">★ Save goal</button></div>
  </form>`, card => {
    const f = card.querySelector('#f'), box = card.querySelector('#steps');
    const readSteps = () => { steps = [...box.querySelectorAll('.srow')].map((row, i) => { const [n, dt, a, b] = row.querySelectorAll('input'); return { ...steps[i], name: n.value.trim(), date: dt.value, start: a.value, end: b.value }; }); };
    const draw = () => { box.innerHTML = steps.length ? steps.map(stepRow).join('') : '<div class="note">No steps yet. Add some, or tap “Suggest steps”.</div>'; box.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { readSteps(); steps.splice(+b.dataset.rm, 1); draw(); }); };
    draw(); wireChips(card);
    card.querySelectorAll('[data-field=dl] button').forEach(b => b.onclick = () => { const n = +b.dataset.n; f.deadline.value = n ? D.iso(n === 30 ? D.addMonths(D.today(), 1) : n === 90 ? D.addMonths(D.today(), 3) : D.addDays(D.today(), n)) : ''; });
    card.querySelector('#addStep').onclick = () => { readSteps(); steps.push({ name: '', date: '', start: '', end: '' }); draw(); box.querySelector('.srow:last-child input')?.focus(); };
    card.querySelector('#sugg').onclick = () => { readSteps(); const have = new Set(steps.map(s => s.name.toLowerCase())); steps = steps.filter(s => s.name).concat(suggestSteps(f.name.value, f.deadline.value, f.target.value).filter(s => !have.has(s.name.toLowerCase()))); draw(); };
    card.querySelectorAll('[data-close]').forEach(b => b.onclick = closeModal);
    card.querySelector('[data-del]')?.addEventListener('click', () => askInForm(card, `Delete the goal <b>${esc(g.name)}</b> and its steps?`, 'Yes, delete', () => {
      for (const s of g.steps) if (s.gcalId) state.gcalDeletes.push(s.gcalId);
      state.goals = state.goals.filter(x => x.id !== g.id);
      markDeleted(g.id);
      save(); closeModal(); render(); toast(`Deleted goal <b>${esc(g.name)}</b>`); pushChanges();
    }));
    f.onsubmit = e => {
      e.preventDefault(); readSteps();
      const name = f.name.value.trim();
      const bad = steps.find(s => s.name && ((s.start && !s.end) || (!s.start && s.end) || (s.start && s.start === s.end)));
      const err = !name ? 'Give the goal a name.' : bad ? `Step “${bad.name}”: set both a start and end time, or neither.` : steps.some(s => (s.start || s.end) && !s.date) ? 'A step with a time also needs a date.' : '';
      if (err) { card.querySelector('#ferr').textContent = err; return; }
      const type = pick(f, 'type');
      if (type === 'main') for (const x of state.goals) if (x !== g && x.type === 'main') x.type = 'general';   // only one main goal
      const kept = steps.filter(s => s.name).map(s => ({ id: s.id || uid(), name: s.name, date: s.date, start: s.start, end: s.end, done: !!s.done, doneAt: s.doneAt || null, gcalId: s.gcalId || null, dirty: true }));
      if (g) for (const s of g.steps) if (s.gcalId && !kept.some(k => k.id === s.id)) state.gcalDeletes.push(s.gcalId);
      const data = { name, type, target: f.target.value.trim(), deadline: f.deadline.value, routineId: f.routineId.value || null, hoursTarget: Number(f.hoursTarget.value) || 0, steps: kept, sync: f.sync.checked };
      if (isNew) state.goals.push({ id: uid(), createdOn: D.iso(D.today()), ...data }); else Object.assign(g, data);
      save(); closeModal(); render(); pushChanges();
      toast(`${isNew ? 'Added' : 'Saved'} goal <b>${esc(name)}</b>${kept.length ? ` · ${kept.length} steps on your calendar` : ''}`);
      draft?.onSaved?.();
    };
  });
}

/* ------------------------------------------------------- voice command */

const REP_TEXT = it => it.repeat === 'daily' ? 'Every day' : it.repeat === 'weekdays' ? 'Mon – Fri' : it.repeat === 'monthly' ? `Every month on the ${it.monthDay}` : `Every ${(it.days || []).map(i => D.DOW[i]).join(' · ') || 'week'}`;
const ICON = { routine: '↻', task: '✓', goal: '🎯' };

/** Merge a voice item into an existing routine without losing its other days or its usual time. */
function routineFromItem(it) {
  const ex = it.updates && state.routines.find(r => r.id === it.updates);
  let start = it.start || '09:00', end = it.end || D.fromMin(D.toMin(start) + 60);
  if (ex) {
    const exLen = lenOf(ex);
    if (!it.timeGiven) { start = ex.start; end = it.durMins ? D.fromMin((D.toMin(ex.start) + it.durMins) % 1440) : ex.end; }
    else if (!it.endGiven) end = D.fromMin((D.toMin(start) + exLen) % 1440);
  }
  let repeat = it.repeat || 'weekly', days = it.days || [];
  if (ex && repeat === 'weekly' && ex.repeat === 'weekly' && !it.daysNamed) days = [...new Set([...ex.days, ...days])].sort((a, b) => a - b);
  return { ex, data: { name: ex ? ex.name : it.name, category: ex ? ex.category : it.category || 'other', repeat, days, monthDay: it.monthDay || 1, start, end } };
}

function describe(it) {
  if (it.type === 'goal') return `${it.goalType === 'main' ? '★ Main goal' : 'Goal'}${it.deadline ? ` · by ${fmtDay(it.deadline)}` : ''} · ${(it.steps || []).length} steps${it.target ? ` · ${esc(it.target)}` : ''}`;
  if (it.type === 'routine') { const { ex, data } = routineFromItem(it); return `↻ ${REP_TEXT(data)} · ${D.fmt12(data.start)} – ${D.fmt12(data.end)}${ex ? '</small><small class="up">Updates your routine' : ''}`; }
  return `${fmtDay(it.date)} · ${D.fmt12(it.start)} – ${D.fmt12(it.end)}`;
}

function saveItem(it) {
  if (it.type === 'goal') {
    if (it.goalType === 'main') for (const x of state.goals) if (x.type === 'main') x.type = 'general';
    state.goals.push({ id: uid(), createdOn: D.iso(D.today()), name: it.name, type: it.goalType || 'general', target: it.target || '', deadline: it.deadline || '', routineId: null, hoursTarget: 0, sync: true,
      steps: (it.steps || []).map(s => ({ id: uid(), name: s.name, date: s.date || '', start: s.start || '', end: s.end || '', done: false, doneAt: null, gcalId: null, dirty: true })) });
  } else if (it.type === 'routine') {
    const { ex, data } = routineFromItem(it);
    if (ex) Object.assign(ex, data, { dirty: true, active: true });
    else state.routines.push({ id: uid(), active: true, priority: false, sync: true, gcalId: null, since: D.iso(D.today()), dirty: true, ...data });
  } else {
    state.tasks.push({ id: uid(), name: it.name, date: it.date, start: it.start, end: it.end, category: it.category || 'other', priority: false, sync: true, done: false, gcalId: null, dirty: true });
  }
}

function voiceModal(mode) {
  let items = [], listening = false, said = '';
  const lang = () => state.settings.voiceLang || 'en';
  const ex = mode === 'goal' ? ['“I want to monetize my YouTube channel in 1 month by posting 1 video”', '“My goal is to push my GitHub project by January”']
    : ['“Tomorrow I\'m going to do YouTube automation for three hours, every week”', '“Every Sunday 6 to 7 am church service, and weekdays at 7 am send my sister to school”', '“I want to post 4 videos by February”'];
  openModal(`<div class="frm">
    <div class="hd"><div><small>Voice command</small><h2 id="vh">${mode === 'goal' ? 'Say your goal' : 'Say what you want to plan'}</h2></div><button type="button" class="ib" data-close>✕</button></div>
    <div class="vbig"><button type="button" class="micb" id="mic" aria-label="Talk">🎤</button></div>
    <div class="langrow"><span class="vstate" id="vs">${speechSupported ? 'Tap the mic and talk. Routines, tasks and goals in one go.' : NO_VOICE}</span>
      <span class="lang"><button type="button" data-lang="en" class="${lang() === 'en' ? 'on' : ''}">English</button><button type="button" data-lang="fil" class="${lang() === 'fil' ? 'on' : ''}">Filipino</button></span></div>
    <textarea class="cmd" id="cmd" placeholder="…or type it here"></textarea>
    <div class="examples" id="exs">Try: ${ex.map(x => `<i>${esc(x)}</i>`).join('<br>')}</div>
    <div id="res"></div>
    <div class="acts"><button type="button" class="btn ghost" id="again">Read it</button><button type="button" class="btn pri" id="saveall" disabled>✓ Save</button></div>
  </div>`, card => {
    const vs = card.querySelector('#vs'), mic = card.querySelector('#mic'), cmd = card.querySelector('#cmd');
    card.querySelectorAll('[data-close]').forEach(b => b.onclick = closeModal);
    card.querySelectorAll('[data-lang]').forEach(b => b.onclick = () => { state.settings.voiceLang = b.dataset.lang; save(); card.querySelectorAll('[data-lang]').forEach(x => x.classList.toggle('on', x === b)); });
    const draw = (cleaned, source) => {
      const pending = items.filter(i => !i.saved);
      card.querySelector('#exs').hidden = true;
      card.querySelector('#vh').textContent = items.length ? 'Got it, here\'s what I heard' : 'I could not find anything to plan';
      card.querySelector('#res').innerHTML = `<div class="raw"><span class="rl">What you said</span>${esc(said)}</div>
        ${cleaned && cleaned !== said ? `<div class="fixd"><span class="rl">✦ Cleaned up${source === 'ai' ? ' by Claude' : ''}</span>${esc(cleaned)}</div>` : ''}
        ${items.length ? `<div class="found">Found <b>${items.length} item${items.length > 1 ? 's' : ''}</b></div>` + items.map((it, i) => `<div class="pr${it.saved ? ' saved' : ''}"><div class="ic ${it.type}">${ICON[it.type]}</div>
          <div><b>${esc(it.name)}</b><small>${describe(it)}</small></div>${it.saved ? '<span class="ok">✓ Saved</span>' : `<button type="button" class="lk" data-ed="${i}">Edit</button><button type="button" class="ib" data-x="${i}" aria-label="Remove">✕</button>`}</div>`).join('')
        : '<p class="note">Say a time and a day, like “every Sunday 6 to 7 am church service”, or a goal like “I want to … in 1 month”.</p>'}`;
      const sv = card.querySelector('#saveall');
      sv.disabled = !pending.length;
      sv.textContent = pending.length ? `✓ Save ${pending.length === 1 ? pending[0].type : pending.length + ' items'}` : '✓ Save';
      card.querySelector('#again').textContent = 'Say again';
      card.querySelectorAll('[data-x]').forEach(b => b.onclick = () => { items.splice(+b.dataset.x, 1); draw(cleaned, source); });
      card.querySelectorAll('[data-ed]').forEach(b => b.onclick = () => editItem(items[+b.dataset.ed], () => { items[+b.dataset.ed].saved = true; }));
    };
    // Edit opens the normal form filled in; when saved there, the item is marked saved and this list comes back.
    const back = () => { const keep = items, s0 = said; voiceModal(mode); const c = $('#mcard'); setTimeout(() => restore(c, keep, s0), 0); };
    const editItem = (it, done) => {
      const onSaved = () => { done(); setTimeout(back, 0); };
      if (it.type === 'goal') return goalForm(null, { name: it.name, type: it.goalType, deadline: it.deadline, target: it.target, steps: it.steps, said, onSaved });
      if (it.type === 'task') return taskForm(null, { name: it.name, date: it.date, start: it.start, end: it.end, category: it.category, onSaved });
      const { ex, data } = routineFromItem(it);
      return routineForm(ex ? { ...ex, ...data } : { ...data, since: D.iso(D.today()), active: true, priority: false, sync: true }, { isNew: !ex, onSaved });
    };
    const run = async text => {
      said = text.trim(); if (!said) return;
      vs.classList.remove('live'); vs.textContent = 'Reading it…';
      const res = await parseCommand(said, state.routines, state.goals, lang());
      if (!card.isConnected) return;
      items = res.items; vs.textContent = items.length ? 'Check the list, then save.' : '';
      draw(res.cleaned, res.source);
    };
    card._restore = (keep, s0) => { items = keep; said = s0; draw('', ''); };
    card.querySelector('#again').onclick = () => cmd.value.trim() && !items.length ? run(cmd.value) : (items = [], cmd.value = '', card.querySelector('#res').innerHTML = '', mic.click());
    mic.onclick = () => {
      if (!speechSupported) { vs.textContent = NO_VOICE; card.querySelector('textarea')?.focus(); return; }
      if (listening) { stopVoice?.(); return; }
      listening = true; mic.classList.add('on'); vs.classList.add('live'); vs.textContent = '● Listening… tap the mic again when you are done.';
      stopVoice = listen({
        lang: lang() === 'fil' ? 'fil-PH' : 'en-US',
        onText: t => { cmd.value = t; },
        onError: m => { vs.classList.remove('live'); vs.textContent = m; },
        onEnd: () => { listening = false; stopVoice = null; mic.classList.remove('on'); if (card.isConnected && cmd.value.trim()) run(cmd.value); },
      });
    };
    cmd.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); run(cmd.value); } });
    card.querySelector('#saveall').onclick = () => {
      const pending = items.filter(i => !i.saved);
      for (const it of pending) saveItem(it);
      save(); closeModal(); render(); pushChanges();
      const n = { routine: 0, task: 0, goal: 0 }; pending.forEach(i => n[i.type]++);
      toast(`Saved ${Object.entries(n).filter(([, v]) => v).map(([k, v]) => `<b>${v} ${k}${v > 1 ? 's' : ''}</b>`).join(', ')}`);
    };
  });
}
function restore(card, keep, s0) { card.querySelector('.frm') && $('#mcard')._restore?.(keep, s0); }

/* -------------------------------------------------------------- progress */


/** Planned and done minutes and counts for one day (only your routines, tasks and timed goal steps). */
function dayStats(d) {
  const items = itemsFor(d).filter(i => i.kind !== 'gcal' && !i.allDay && i.start);
  let plan = 0, done = 0;
  for (const i of items) { const m = lenOf(i); plan += m; if (i.done) done += m; }
  return { plan, done, n: items.length, nDone: items.filter(i => i.done).length, items };
}

/** How many scheduled days in a row a routine was done, counting back from yesterday (today counts once done). */
function streak(r) {
  let d = D.today(), n = 0;
  const key = x => `${r.id}|${D.iso(x)}`;
  if (routineOn(r, d) && state.done[key(d)]) n++;
  for (let i = 1; i < 400; i++) {
    d = D.addDays(D.today(), -i);
    if (D.iso(d) < state.createdOn) break;
    if (!routineOn(r, d)) continue;
    if (state.done[key(d)] || itemsFor(d).some(x => x.kind === 'routine' && x.id === r.id && x.done)) n++; else break;
  }
  return n;
}

function periods() {
  const t = D.today(), a = pAnchor || t;
  if (pMode === 'week') {
    const s = D.startOfWeek(a);
    return { label: `${D.MON3[s.getMonth()]} ${s.getDate()} – ${D.MON3[D.addDays(s, 6).getMonth()]} ${D.addDays(s, 6).getDate()}`, bars: [...Array(7)].map((_, i) => { const d = D.addDays(s, i); return { lab: D.DOW[i], sub: d.getDate(), from: d, to: d }; }) };
  }
  const m0 = new Date(a.getFullYear(), a.getMonth(), 1), m1 = new Date(a.getFullYear(), a.getMonth() + 1, 0), bars = [];
  for (let s = D.startOfWeek(m0); s <= m1; s = D.addDays(s, 7)) {
    const from = s < m0 ? m0 : s, e = D.addDays(s, 6), to = e > m1 ? m1 : e;
    bars.push({ lab: `${D.MON3[from.getMonth()]} ${from.getDate()}`, sub: `– ${to.getDate()}`, from, to });
  }
  return { label: `${D.MONTHS[a.getMonth()]} ${a.getFullYear()}`, bars };
}

function collect(from, to) {
  const t = D.today(), out = { plan: 0, done: 0, n: 0, nDone: 0, pastPlan: 0, future: from > t, started: D.iso(to) >= state.createdOn, byRoutine: {} };
  for (let d = from; d <= to; d = D.addDays(d, 1)) {
    if (D.iso(d) < state.createdOn) continue;
    const s = dayStats(d);
    out.plan += s.plan; out.done += s.done; out.n += s.n; out.nDone += s.nDone;
    // today only counts what has already started (or is done), so the % is fair during the day
    const now = new Date(), nm = now.getHours() * 60 + now.getMinutes();
    const due = d < t ? s.items : D.sameDay(d, t) ? s.items.filter(i => i.done || D.toMin(i.start) <= nm) : [];
    out.pastPlan += due.reduce((a, i) => a + lenOf(i), 0); out.nDue = (out.nDue || 0) + due.length;
    for (const i of due) if (i.kind === 'routine') { const b = out.byRoutine[i.id] ||= { plan: 0, done: 0 }; b.plan++; if (i.done) b.done++; }
  }
  return out;
}

const hrs = m => { const h = m / 60; return h >= 10 || Number.isInteger(h) ? Math.round(h) + 'h' : h.toFixed(1) + 'h'; };

function chartSVG(bars) {
  const W = Math.round(Math.max(330, Math.min(720, ($('#v-progress').clientWidth || 700) * (isMobile() ? 1 : .55)))), L = 40, R = 6, B = 206, T = 22, max = Math.max(60, ...bars.map(b => b.s.plan));
  const stepH = [1, 2, 3, 5, 10, 20, 50].find(s => max / 60 / s <= 4) || 100, top = Math.ceil(max / 60 / stepH) * stepH;
  const sc = (B - T) / (top * 60), step = (W - L - R) / bars.length, bw = Math.min(46, step * .62), t = D.today();
  const rr = (x, y, w, h, r) => h <= 0 ? '' : (r = Math.min(r, h, w / 2), `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`);
  let h = '';
  for (let v = 0; v <= top; v += stepH) { const y = B - v * 60 * sc; h += `<line x1="${L}" x2="${W - R}" y1="${y}" y2="${y}" stroke="#18223d"/><text x="${L - 8}" y="${y + 4}" fill="#5f6d92" font-size="11" text-anchor="end">${v}h</text>`; }
  const best = bars.reduce((bi, b, i) => b.s.pastPlan && !b.cur && b.s.done / b.s.pastPlan > (bi < 0 ? 0 : bars[bi].s.done / bars[bi].s.pastPlan) ? i : bi, -1);
  bars.forEach((b, i) => {
    const x = L + step * i + (step - bw) / 2, ph = b.s.plan * sc, dh = b.s.done * sc, pct = b.s.pastPlan ? Math.round(b.s.done / b.s.pastPlan * 100) : null;
    const tip = !b.s.started ? `${b.lab}: before you started` : b.s.future ? `${b.lab}: ${hrs(b.s.plan)} planned (upcoming)` : `${b.lab}: ${hrs(b.s.done)} done of ${hrs(b.s.pastPlan)} due · ${b.s.nDone} of ${b.s.nDue || 0} tasks${b.cur ? ' (so far)' : ''}`;
    h += `<g class="bar" data-tip="${esc(tip)}"><rect x="${L + step * i}" y="${T - 10}" width="${step}" height="${B - T + 40}" fill="transparent"/>`;
    h += `<path d="${rr(x, B - ph, bw, ph, 4)}" fill="#121a31" stroke="#2c3a63"/>`;
    h += `<path d="${rr(x + 3, B - dh, bw - 6, dh, 4)}" fill="#2f7bff"/>`;
    if (i === best && pct) h += `<text x="${x + bw / 2}" y="${B - ph - 7}" fill="#ffd23f" font-size="12" font-weight="800" text-anchor="middle">${pct}% ★</text>`;
    else if (b.cur && b.s.plan) h += `<text x="${x + bw / 2}" y="${B - ph - 7}" fill="#8b9bc4" font-size="11" text-anchor="middle">so far</text>`;
    else if (pct != null && b.s.plan) h += `<text x="${x + bw / 2}" y="${B - ph - 7}" fill="#b8c6e8" font-size="11" text-anchor="middle">${pct}%</text>`;
    h += `<text x="${x + bw / 2}" y="${B + 17}" fill="${b.cur ? '#e8eeff' : '#8b9bc4'}" font-size="11.5" font-weight="${b.cur ? 800 : 500}" text-anchor="middle">${esc(b.lab)}</text>`;
    h += `<text x="${x + bw / 2}" y="${B + 31}" fill="#5f6d92" font-size="10.5" text-anchor="middle">${esc(String(b.sub))}</text></g>`;
  });
  return `<svg viewBox="0 0 ${W} ${B + 40}" width="100%" role="img" aria-label="Hours done compared with hours planned">${h}</svg>`;
}

/** Sleep that ended on the morning of day d (the night before), in minutes; null if unknown or still ahead. */
function sleptOn(d) {
  if (d > D.today() || D.iso(d) < state.createdOn) return null;
  const sl = sleepFor(D.iso(D.addDays(d, -1)));
  return sl ? lenOf(sl) : null;
}
function sleepStats(from, to) {
  const v = [];
  for (let d = from; d <= to; d = D.addDays(d, 1)) { const m = sleptOn(d); if (m != null) v.push(m); }
  return { n: v.length, avg: v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null };
}
function sleepSVG(bars) {
  const W = Math.round(Math.max(330, Math.min(980, ($('#v-progress').clientWidth || 700) * (isMobile() ? 1 : .9)))), L = 40, R = 6, B = 150, T = 18, top = 10;
  const sc = (B - T) / (top * 60), step = (W - L - R) / bars.length, bw = Math.min(40, step * .55);
  const rr = (x, y, w, h, r) => h <= 0 ? '' : (r = Math.min(r, h, w / 2), `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`);
  let h = '';
  for (const v of [0, 4, 8]) { const y = B - v * 60 * sc; h += `<line x1="${L}" x2="${W - R}" y1="${y}" y2="${y}" stroke="${v === 8 ? '#3b4a8c' : '#18223d'}"${v === 8 ? ' stroke-dasharray="5 5"' : ''}/><text x="${L - 8}" y="${y + 4}" fill="#5f6d92" font-size="11" text-anchor="end">${v}h</text>`; }
  bars.forEach((b, i) => {
    const x = L + step * i + (step - bw) / 2, m = b.sl.avg, bh = m ? Math.min(m, top * 60) * sc : 0, low = m != null && m < 360;
    const tip = m == null ? `${b.lab}: no sleep time` : `${b.lab}: ${fmtMins(m)}${pMode === 'month' ? ` a night (avg of ${b.sl.n})` : ' of sleep the night before'}`;
    h += `<g class="bar" data-tip="${esc(tip)}"><rect x="${L + step * i}" y="${T - 10}" width="${step}" height="${B - T + 40}" fill="transparent"/>`;
    h += `<path d="${rr(x, B - bh, bw, bh, 4)}" fill="${low ? '#ff9f43' : '#7c8cff'}"/>`;
    if (m != null) h += `<text x="${x + bw / 2}" y="${B - bh - 6}" fill="${low ? '#ffb870' : '#c7d0ff'}" font-size="11" font-weight="700" text-anchor="middle">${hrs(m)}</text>`;
    h += `<text x="${x + bw / 2}" y="${B + 17}" fill="${b.cur ? '#e8eeff' : '#8b9bc4'}" font-size="11.5" font-weight="${b.cur ? 800 : 500}" text-anchor="middle">${esc(b.lab)}</text>`;
    h += `<text x="${x + bw / 2}" y="${B + 31}" fill="#5f6d92" font-size="10.5" text-anchor="middle">${esc(String(b.sub))}</text></g>`;
  });
  return `<svg viewBox="0 0 ${W} ${B + 40}" width="100%" role="img" aria-label="Hours of sleep">${h}</svg>`;
}

function renderProgress() {
  const t = D.today(), P = periods();
  const bars = P.bars.map(b => ({ ...b, s: collect(b.from, b.to), cur: b.from <= t && t <= b.to }));
  const all = collect(P.bars[0].from, P.bars[P.bars.length - 1].to);
  const slAll = sleepStats(P.bars[0].from, P.bars[P.bars.length - 1].to), hasSleep = !!(state.settings.sleep || Object.keys(state.sleep || {}).length);
  bars.forEach(b => b.sl = sleepStats(b.from, b.to));
  const pct = all.pastPlan ? Math.round(all.done / all.pastPlan * 100) : 0;
  const streaks = state.routines.filter(r => r.active).map(r => ({ r, n: streak(r) })).sort((a, b) => b.n - a.n);
  const top = streaks[0];
  const word = pMode === 'week' ? 'week' : 'month';
  const rows = state.routines.filter(r => all.byRoutine[r.id]).map(r => ({ r, ...all.byRoutine[r.id] }));
  const notesDay = D.iso(D.addDays(t, -1));
  const notes = itemsFor(D.addDays(t, -1)).filter(i => i.kind !== 'gcal');
  const dayNote = state.reflections[`day|${notesDay}`];
  const mot = !all.pastPlan ? `Your progress starts on ${D.fromIso(state.createdOn).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}. Check things off and the bars fill up.`
    : pct >= 80 ? `<b>🔥 ${pct}% of what you planned this ${word}.</b> Great pace, keep it going.`
    : pct >= 50 ? `<b>💪 ${pct}% done this ${word}.</b> ${top?.n ? `Your ${esc(top.r.name)} streak is ${top.n} in a row.` : 'Pick one routine and protect it.'}`
    : `<b>${pct}% done this ${word}.</b> Start small: check off one routine today.`;
  $('#v-progress').innerHTML = `
    <div class="ph"><div><p>Did I do what I said I'd do?</p></div>
      <div class="pnav"><button class="ib" data-act="p-prev" aria-label="Previous">‹</button><b>${P.label}</b><button class="ib" data-act="p-next" aria-label="Next">›</button>
      <div class="seg pseg"><a href="#progress" data-act="p-mode" data-m="week" class="${pMode === 'week' ? 'on' : ''}">Week</a><a href="#progress" data-act="p-mode" data-m="month" class="${pMode === 'month' ? 'on' : ''}">Month</a></div></div></div>
    <div class="motiv">${mot}</div>
    <div class="kpis">
      <div class="kpi"><small>Hours done</small><b>${hrs(all.done)} <span>/ ${hrs(all.pastPlan)}</span></b></div>
      <div class="kpi"><small>Tasks done</small><b>${all.nDone} <span>/ ${all.nDue || 0}</span></b></div>
      <div class="kpi"><small>Done</small><b>${all.pastPlan ? pct + '%' : '–'}</b></div>
      <div class="kpi sl" data-act="sleep" data-date="${D.iso(t)}" title="Set sleep time"><small>😴 Avg sleep</small><b>${slAll.avg != null ? fmtMins(slAll.avg) : '–'} <span>${slAll.avg != null ? '/ night' : hasSleep ? '' : 'tap to set'}</span></b></div>
      <div class="kpi y"><small>${top?.n ? esc(top.r.name.split(/[·/]/)[0].trim()) + ' streak' : 'Streak'}</small><b>${top?.n || 0} <span>in a row</span></b></div>
    </div>
    <div class="prow">
      <div class="chartcard"><h3>Hours done vs planned, by ${pMode === 'week' ? 'day' : 'week'}</h3>
        <div class="legend"><span><i style="background:#2f7bff"></i>Done</span><span><i style="background:#121a31;border:1px solid #2c3a63"></i>Planned</span></div>
        <div class="chartwrap">${chartSVG(bars)}<div class="ctip" id="ctip" hidden></div></div>
        <details class="ctable"><summary>Show as a table</summary><table><tr><th>${pMode === 'week' ? 'Day' : 'Week'}</th><th>Done</th><th>Planned</th><th>Tasks</th></tr>
          ${bars.map(b => `<tr><td>${esc(b.lab)} ${esc(String(b.sub))}</td><td>${hrs(b.s.done)}</td><td>${hrs(b.s.plan)}</td><td>${b.s.nDone} / ${b.s.n}</td></tr>`).join('')}</table></details>
      </div>
      <div class="chartcard"><h3>Routines kept this ${word}</h3>
        ${rows.length ? rows.map(x => `<div class="kept"><span>${esc(x.r.name)}</span><div class="kbar"><i style="width:${Math.round(x.done / x.plan * 100)}%"></i></div><em>${x.done} / ${x.plan}</em></div>`).join('') : '<p class="note">No routine days yet in this period.</p>'}
        <h3 style="margin-top:18px">Goals</h3>
        ${state.goals.length ? state.goals.map(g => { const p = goalProgress(g); return `<a class="kept g" href="#goals"><span>${g.type === 'main' ? '★ ' : '🎯 '}${esc(g.name)}</span><div class="kbar y"><i style="width:${p.pct}%"></i></div><em>${p.pct}%</em></a>`; }).join('') : '<p class="note">No goals yet.</p>'}
      </div>
    </div>
    <div class="chartcard sleepcard"><h3>😴 Sleep ${pMode === 'week' ? 'each night' : 'per night, by week'} <button class="lk" data-act="sleep" data-date="${D.iso(t)}">${hasSleep ? 'Edit sleep time' : 'Set sleep time'}</button></h3>
      ${hasSleep ? `<div class="legend"><span><i style="background:#7c8cff"></i>Sleep</span><span><i style="background:#ff9f43"></i>Under 6h</span><span><i style="border-top:2px dashed #3b4a8c;height:0;border-radius:0"></i>8h</span></div>
        <div class="chartwrap">${sleepSVG(bars)}<div class="ctip" hidden></div></div>
        <details class="ctable"><summary>Show as a table</summary><table><tr><th>${pMode === 'week' ? 'Day' : 'Week'}</th><th>Sleep</th></tr>
          ${bars.map(b => `<tr><td>${esc(b.lab)} ${esc(String(b.sub))}</td><td>${b.sl.avg != null ? fmtMins(b.sl.avg) : '–'}</td></tr>`).join('')}</table></details>`
        : '<p class="note">Set your bedtime and wake-up time and your sleep shows here each night.</p>'}
    </div>
    <div class="chartcard notes"><h3>Yesterday · ${D.fromIso(notesDay).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</h3>
      ${notes.length ? notes.map(i => `<div class="task${i.done ? '' : ' missed'}"><div class="t"><b><span class="${i.done ? 'ok' : 'no'}">${i.done ? '✓' : '✕'}</span> ${esc(i.name)}</b>${i.refl?.text ? `<span class="note1" style="white-space:normal">“${esc(i.refl.text)}”</span>` : ''}</div><span class="dur">${i.allDay ? '' : D.dur(i.start, i.end)}</span></div>`).join('') : '<p class="note">Nothing was planned yesterday.</p>'}
      ${dayNote?.text ? `<div class="rnote"><span class="rl">My day</span>${esc(dayNote.text)}</div>` : ''}
    </div>`;
  $$('#v-progress .bar').forEach(g => {
    const wrap = g.closest('.chartwrap'), tip = wrap.querySelector('.ctip');
    g.addEventListener('pointerenter', () => { tip.textContent = g.dataset.tip; tip.hidden = false; g.classList.add('hov'); });
    g.addEventListener('pointermove', e => { const r = wrap.getBoundingClientRect(); tip.style.left = Math.min(e.clientX - r.left + 12, r.width - tip.offsetWidth - 4) + 'px'; tip.style.top = (e.clientY - r.top - 40) + 'px'; });
    g.addEventListener('pointerleave', () => { tip.hidden = true; g.classList.remove('hov'); });
  });
}


/* -------------------------------------------------------------- reminders */


function upcomingToday() {
  const now = new Date(), nm = now.getHours() * 60 + now.getMinutes();
  return itemsFor(D.today()).filter(i => !i.allDay && i.start && !i.done && i.kind !== 'gcal' && D.toMin(i.start) > nm);
}
function renderRemb() {
  const n = state.settings.remindMins ? upcomingToday().length : 0;
  const b = $('#remcount'); if (b) { b.textContent = n || ''; b.hidden = !n; }
}

function renderReminders() {
  const m = state.settings.remindMins, perm = 'Notification' in window ? Notification.permission : 'unsupported', date = D.iso(D.today());
  const row = (i, d, today) => {
    const s = D.toMin(i.start), at = D.fromMin((s - m + 1440) % 1440), id = `${i.key}@${D.iso(d)}@${i.start}`, sent = today && m && state.reminded[id];
    return `<div class="remrow${sent ? ' sent' : ''}"><span class="rt">${D.fmt12(i.start)}</span><span class="rn"><b>${esc(i.name)}</b><small>${timeText(i)}</small></span>
      <span class="ra">${!m ? '—' : sent ? '✓ Reminded' : `🔔 ${D.fmt12(at)}`}</span></div>
      ${(i.nudges || []).map((n, k) => { const ns = today && state.reminded[`${id}#n${k}:${n.mins}`];
        return `<div class="remrow nud${ns ? ' sent' : ''}"><span class="rt"></span><span class="rn"><b>🦉 ${esc(n.text)}</b><small>${whenLabel(n.mins)}</small></span><span class="ra">${ns ? '✓ Reminded' : D.fmt12(D.fromMin(((s - n.mins) % 1440 + 1440) % 1440))}</span></div>`; }).join('')}`;
  };
  const up = upcomingToday(), tmr = itemsFor(D.addDays(D.today(), 1)).filter(i => !i.allDay && i.start && i.kind !== 'gcal');
  const sentToday = itemsFor(D.today()).filter(i => !i.allDay && i.start && state.reminded[`${i.key}@${date}@${i.start}`] && !up.includes(i));
  $('#v-reminders').innerHTML = `
    <div class="ph"><div><p>A nudge before each task starts, so you are never late for what you promised.</p></div></div>
    <div class="remgrid">
      <div class="chartcard"><h3>How early?</h3>
        <div class="chips">${REM_OPTS.map(([v, l]) => `<button type="button" data-act="rem-min" data-v="${v}" class="${v === m ? 'on' : ''}">${l}</button>`).join('')}</div>
        <div class="remset"><span>🔔 Pop-ups on this device<small>${perm === 'granted' ? '✓ Allowed' : perm === 'denied' ? 'Blocked. Allow notifications for this site in your browser settings.' : perm === 'unsupported' ? 'This browser has no pop-ups. You still get a sound and a message.' : 'Not allowed yet'}</small></span>
          ${perm === 'default' ? '<button class="btn pri sm" data-act="rem-allow">Allow</button>' : ''}<button class="btn ghost sm" data-act="rem-test">Send a test</button></div>
        <p class="note">🦉 <b>Custom reminders:</b> open any routine or task and add your own, like “Eat a heavy meal 🍗” 1 hour before GYM. King pops up with your words at that time.</p>
        <p class="note">You get a sound, a pop-up and a message while TasKing is open (even in another tab). ${gcal.connected ? 'Your Google Calendar events carry the same reminder, so your phone reminds you even when TasKing is closed.' : 'Sign in with Google and your phone’s Google Calendar reminds you even when TasKing is closed.'}</p>
      </div>
      <div class="chartcard"><h3>Coming up today <small>${up.length}</small></h3>
        ${up.length ? up.map(i => row(i, D.today(), true)).join('') : '<p class="note">No more timed tasks today. 🎉</p>'}
        ${sentToday.length ? `<h3 class="sub">Already reminded</h3>${sentToday.map(i => row(i, D.today(), true)).join('')}` : ''}
        <h3 class="sub">Tomorrow</h3>
        ${tmr.length ? tmr.map(i => row(i, D.addDays(D.today(), 1), false)).join('') : '<p class="note">Nothing timed tomorrow yet.</p>'}
      </div>
    </div>`;
}

function notify(title, body, tag) {
  T.chime();
  if ('Notification' in window && Notification.permission === 'granted') {
    try { const n = new Notification(title, { body, tag, icon: 'icon.svg' }); n.onclick = () => { focus(); n.close(); }; } catch { /* ignore */ }
  }
}

/** Every reminder due on a day: the default one ("starts in 10 min") and your custom ones. */
function remindersOn(d) {
  const out = [], lead = state.settings.remindMins, date = D.iso(d);
  for (const i of itemsFor(d)) {
    if (i.allDay || !i.start || i.kind === 'gcal') continue;
    const at = new Date(d); at.setHours(0, D.toMin(i.start), 0, 0);
    if (lead) out.push({ i, d, at: new Date(at - lead * 6e4), start: at, mins: lead, id: `${i.key}@${date}@${i.start}` });
    (i.nudges || []).forEach((n, k) => out.push({ i, d, at: new Date(at - n.mins * 6e4), start: at, mins: n.mins, text: n.text, id: `${i.key}@${date}@${i.start}#n${k}:${n.mins}` }));
  }
  return out;
}

function checkReminders() {
  const now = new Date();
  // today's reminders, and tomorrow's that fire early (e.g. "1 day before", or 3 hours before a 2 AM task)
  const due = [...remindersOn(D.today()), ...remindersOn(D.addDays(D.today(), 1))]
    .filter(r => !r.i.done && now >= r.at && now < r.start && now - r.at < 30 * 6e4 && !state.reminded[r.id]);
  for (const r of due) {
    state.reminded[r.id] = Date.now(); save(true);
    const left = Math.max(1, Math.round((r.start - now) / 6e4)), when = `${r.i.name} starts at ${D.fmt12(r.i.start)} · in ${fmtMins(left)}`;
    if (r.text) owlNudge({ text: r.text, sub: when, tag: r.id, item: r.i, date: D.iso(r.d) });
    else owlNudge({ text: `<b>${esc(r.i.name)}</b> starts in ${fmtMins(left)}. Get ready!`, plain: `${r.i.name} starts in ${fmtMins(left)}`, sub: timeText(r.i), tag: r.id, item: r.i, date: D.iso(r.d) });
  }
  for (const [k, v] of Object.entries(state.reminded)) if (Date.now() - v > 2 * 864e5) delete state.reminded[k];
  if (due.length && view === 'reminders') renderReminders();
}

/* King's pop-up: hops in with your reminder; also a system notification when TasKing is in the background. */
const nudgeQ = [];
function owlNudge(n) {
  T.chime();
  const plain = n.plain || n.text;
  if ('Notification' in window && Notification.permission === 'granted' && (document.hidden || !document.hasFocus())) {
    try { const x = new Notification(`🦉 ${plain}`, { body: n.sub || '', tag: n.tag, icon: 'icon.svg', requireInteraction: true }); x.onclick = () => { focus(); x.close(); }; } catch { /* ignore */ }
  }
  nudgeQ.push(n); if (nudgeQ.length === 1) showNudge();
}
function showNudge() {
  const n = nudgeQ[0]; if (!n) return;
  let el = $('#nudge');
  if (!el) { el = document.createElement('div'); el.id = 'nudge'; el.className = 'nudge'; document.body.appendChild(el); }
  el.innerHTML = `<div class="nowl">${owlSVG(92)}</div><div class="nbub"><small>🦉 King reminds you</small><p>${n.plain ? n.text : esc(n.text)}</p>${n.sub ? `<em>${esc(n.sub)}</em>` : ''}
    <div class="nacts"><button class="btn pri sm" data-nok>Got it ✓</button>${n.item && canTime(n.item) ? '<button class="btn ghost sm" data-nfocus>▶ Timer</button>' : ''}<button class="btn ghost sm" data-nsnz>Snooze 10 min</button></div></div>`;
  el.classList.remove('on'); void el.offsetWidth; el.classList.add('on');
  el.querySelector('.owl').classList.add('cheer');
  const close = () => { el.classList.remove('on'); el.classList.add('off'); setTimeout(() => { el.classList.remove('off'); nudgeQ.shift(); showNudge(); }, 350); };
  el.querySelector('[data-nok]').onclick = close;
  el.querySelector('[data-nsnz]').onclick = () => { const m = { ...n }; setTimeout(() => owlNudge(m), 10 * 6e4); close(); toast('😴 King will remind you again in 10 min'); };
  el.querySelector('[data-nfocus]')?.addEventListener('click', () => { close(); timerModal(n.item, n.date); });
}
setInterval(checkReminders, 20000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkReminders(); });

function remindersModal() {
  const perm = 'Notification' in window ? Notification.permission : 'unsupported';
  openModal(`<div class="frm">
    <div class="hd"><div><small>Reminders</small><h2>Remind me before a task starts</h2></div><button type="button" class="ib" data-close>✕</button></div>
    <label class="l">How early?</label>${chips('rem', REM_OPTS, state.settings.remindMins)}
    <div class="row"><span>Pop-up notifications on this device<br><small class="note">${perm === 'granted' ? '✓ Allowed' : perm === 'denied' ? 'Blocked. Allow notifications for this site in the browser settings.' : perm === 'unsupported' ? 'This browser has no notifications. You will still get a sound and a message here.' : 'Not allowed yet'}</small></span>
      ${perm === 'default' ? '<button type="button" class="btn ghost" data-allow>Allow</button>' : ''}</div>
    <p class="help">You get a sound, a pop-up and a message here while TasKing is open (even in another tab).
      When Google Calendar is connected, your routines and tasks also get the same reminder in Google Calendar, so your phone reminds you even when TasKing is closed.</p>
    <div class="acts"><button type="button" class="btn ghost" data-test>Send a test</button><button type="button" class="btn pri" data-save>✓ Save</button></div>
  </div>`, card => {
    wireChips(card);
    card.querySelectorAll('[data-close]').forEach(b => b.onclick = closeModal);
    card.querySelector('[data-allow]')?.addEventListener('click', async () => { await Notification.requestPermission(); remindersModal(); renderRemb(); });
    card.querySelector('[data-test]').onclick = () => { notify('⏰ Test reminder', 'This is how a reminder looks.', 'test'); toast('⏰ Test reminder: this is how it looks.'); };
    card.querySelector('[data-save]').onclick = () => {
      const m = Number(pick(card, 'rem')) || 0, changed = m !== state.settings.remindMins;
      state.settings.remindMins = m;
      if (changed) {   // Google events carry the reminder too: send them again
        for (const r of state.routines) r.dirty = true;
        for (const t of state.tasks) if (t.date >= D.iso(D.today())) t.dirty = true;
      }
      save(); closeModal(); renderRemb(); pushChanges();
      toast(m ? `🔔 Reminders ${REM_OPTS.find(o => o[0] === m)[1]} before each task` : 'Reminders off');
      if (m && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission().then(renderRemb);
    };
  });
}

/* ------------------------------------------------------------------ boot */

const wantOpen = ['google', 'new-routine', 'new-task'].find(k => location.hash === '#' + k);
if (wantOpen) history.replaceState(null, '', `#month/${D.iso(cur)}`);
parseHash();
if (!location.hash) history.replaceState(null, '', `#${view}/${D.iso(cur)}`);
$$('[data-owl]').forEach(e => e.innerHTML = owlSVG(+e.dataset.owl, { still: true }));
render();
T.tick();
setTimeout(checkReminders, 1500);
onSave(queuePush);
onRemoteChange(onlyStatus => { if (onlyStatus) renderGsync(); else render(); });
if (gcal.connected) afterConnect();
else if (clientId() && (account() || !localStorage.getItem('tk.guest')) && !wantOpen) welcomeModal();
if (wantOpen === 'google') googleModal();
if (wantOpen === 'new-routine') routineForm();
if (wantOpen === 'new-task') taskForm(null, { date: D.iso(cur) });


/* ------------------------------------------------------------------ sleep */

function sleepModal(date) {
  const night = D.fromIso(date), prev = D.iso(D.addDays(night, -1));
  const cur0 = sleepFor(prev) || { start: '23:00', end: '06:00' };
  const nm = d => `${D.DOW[D.wd(d)]} ${D.MON3[d.getMonth()]} ${d.getDate()}`;
  openModal(`<form class="frm" id="slf"><h3>😴 Sleep time</h3>
    <p class="help">Night of <b>${nm(D.addDays(night, -1))}</b> → morning of <b>${nm(night)}</b>. It shows on the Day view and in the day summary.</p>
    <div class="two"><div><label class="l">Bedtime</label><input type="time" name="start" value="${cur0.start}" step="300"></div><div><label class="l">Wake up</label><input type="time" name="end" value="${cur0.end}" step="300"></div></div>
    <p class="help" id="sldur"></p>
    <label class="l">Use this time for</label>${chips('scope', [['night', 'Just this night'], ['every', 'Every night']], state.sleep?.[prev] ? 'night' : 'every')}
    <p class="err" id="slerr"></p>
    <div class="acts">${state.sleep?.[prev] ? '<button type="button" class="btn ghost" data-reset>Use my usual time</button>' : ''}<button type="button" class="btn ghost" data-close>Cancel</button><button class="btn pri">Save</button></div></form>`, card => {
    const f = card.querySelector('#slf');
    wireChips(card);
    const upd = () => { const m = lenOf({ start: f.start.value || '00:00', end: f.end.value || '00:00' }); card.querySelector('#sldur').textContent = `That is ${fmtMins(m)} of sleep.`; };
    f.start.oninput = f.end.oninput = upd; upd();
    card.querySelector('[data-close]').onclick = closeModal;
    card.querySelector('[data-reset]')?.addEventListener('click', () => { delete state.sleep[prev]; save(); closeModal(); render(); toast('Back to your usual sleep time'); });
    f.onsubmit = e => {
      e.preventDefault();
      const start = f.start.value, end = f.end.value;
      if (!start || !end || start === end) { card.querySelector('#slerr').textContent = 'Set a bedtime and a different wake-up time.'; return; }
      state.sleep ||= {};
      if (pick(f, 'scope') === 'every') {
        state.settings.sleep = { start, end };
        for (const k of Object.keys(state.sleep)) if (k >= prev) delete state.sleep[k];
      } else state.sleep[prev] = { start, end };
      save(); closeModal(); render();
      toast(`😴 Sleep ${D.fmt12(start)} – ${D.fmt12(end)} · ${fmtMins(lenOf({ start, end }))}`);
    };
  });
}
