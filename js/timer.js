// Cube focus timer: one running timer at a time, kept in saved state so it survives a page reload.
import { state, save } from './store.js';
import * as D from './dates.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const cubeHTML = (extra = '') => `<div class="stage ${extra}"><div class="shadow"></div><div class="leap"><div class="scene"><div class="cube">
  ${['f1', 'f2', 'f3', 'f4'].map(f => `<div class="face ${f}"><div class="fill"></div></div>`).join('')}<div class="face f5"></div><div class="face f6"></div></div></div></div></div>`;

export const running = () => state.timer;
export function remaining() {
  const t = state.timer; if (!t) return 0;
  return Math.max(0, t.pausedLeft != null ? t.pausedLeft : t.endAt - Date.now());
}
const clock = ms => { const s = Math.ceil(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? `${h}:${D.pad(m)}` : `${D.pad(m)}`) + `:${D.pad(x)}`; };

let audio = null;
export function chime() {
  try {
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    [0, .35, .7].forEach((t, i) => {
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = 'sine'; o.frequency.value = [880, 1100, 1320][i];
      g.gain.setValueAtTime(0.0001, audio.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.35, audio.currentTime + t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + t + 0.3);
      o.connect(g).connect(audio.destination); o.start(audio.currentTime + t); o.stop(audio.currentTime + t + 0.32);
    });
  } catch { /* no sound available */ }
}

export function start(item, ms) {
  if (state.timer) finish();
  try { audio ??= new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch { /* ignore */ }
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
  const now = Date.now();
  state.timer = { key: item.key, kind: item.kind, id: item.id, orig: item.orig, name: item.name, priority: !!item.priority, cat: item.cat || 'focus',
    total: ms, endAt: now + ms, pausedLeft: null, segStart: now, activeMs: 0, rang: false };
  save(); tick();
}
export function pause() {
  const t = state.timer; if (!t || t.pausedLeft != null) return;
  const now = Date.now(); t.pausedLeft = Math.max(0, t.endAt - now); t.activeMs += Math.min(now, t.endAt) - t.segStart; t.segStart = null; save(); tick();
}
export function resume() {
  const t = state.timer; if (!t || t.pausedLeft == null) return;
  const now = Date.now(); t.endAt = now + t.pausedLeft; t.pausedLeft = null; t.segStart = now; save(); tick();
}
export function addMinutes(min) {
  const t = state.timer; if (!t) return;
  const ms = min * 60000;
  if (t.pausedLeft != null) t.pausedLeft += ms;
  else { if (t.endAt < Date.now()) { t.activeMs += t.endAt - t.segStart; t.segStart = Date.now(); t.endAt = Date.now(); } t.endAt += ms; }
  t.total = Math.max(t.total, remaining()); t.rang = false; save(); tick();
}
/** Stop the timer and record the focused minutes for that task. Returns {key, minutes}. */
export function finish() {
  const t = state.timer; if (!t) return null;
  const now = Date.now();
  const active = t.activeMs + (t.segStart ? Math.min(now, t.endAt) - t.segStart : 0);
  const minutes = Math.round(active / 60000);
  if (minutes > 0) state.focus[t.key] = (state.focus[t.key] || 0) + minutes;
  state.timer = null; save(); tick();
  return { key: t.key, minutes, t };
}

/* ------------------------------------------------------------------ UI */

/** Setup view: pick how long, then start. */
export function setupHTML(item, dateIso) {
  const today = dateIso === D.iso(D.today());
  const endMin = item.end ? D.toMin(item.end) : null, n = new Date(), nowMin = n.getHours() * 60 + n.getMinutes();
  const untilEnd = today && endMin != null && endMin > nowMin + 1 ? endMin - nowMin : null;
  const plan = item.start && item.end ? (() => { let m = D.toMin(item.end) - D.toMin(item.start); if (m <= 0) m += 1440; return m; })() : 60;
  const opts = [[15, '15 min'], [30, '30 min'], [60, '1 h'], [120, '2 h'], [180, '3 h']];
  if (!opts.some(o => o[0] === plan) && plan <= 600) opts.push([plan, `${D.dur('00:00', D.fromMin(plan))} (planned)`]);
  const pre = untilEnd ?? plan;
  return `<div class="hd"><div><small>Focus timer</small><h2>${item.priority ? '<span class="star">★</span> ' : ''}${esc(item.name)}</h2></div><button type="button" class="ib" data-close>✕</button></div>
    <div style="--s:96px;--lt:1.4s;--fill:100%">${cubeHTML('cc-' + (item.cat || 'focus'))}</div>
    <label class="l">Finish the task in</label>
    <div class="chips" data-field="len">${opts.map(([m, l]) => `<button type="button" data-m="${m}" class="${m === pre && untilEnd == null ? 'on' : ''}">${l}</button>`).join('')}
      ${untilEnd != null ? `<button type="button" data-m="${untilEnd}" class="on gold">Until ${D.fmt12(item.end)}</button>` : ''}</div>
    <label class="l">…or finish by</label><input type="time" id="finishBy" step="300">
    <div class="err" id="ferr"></div>
    <div class="acts"><button type="button" class="btn ghost" data-close>Cancel</button><button type="button" class="btn pri" data-start>▶ Start focus</button></div>`;
}

export function runningHTML() {
  const t = state.timer;
  return `<div class="hd"><div><small>Focus timer${t.kind === 'routine' ? ' · ↻ routine' : ''}</small><h2>${t.priority ? '<span class="star">★</span> ' : ''}${esc(t.name)}</h2></div><button type="button" class="ib" data-min title="Minimize">–</button></div>
    <div id="tCube" style="--s:110px">${cubeHTML('cc-' + (t.cat || 'focus'))}</div>
    <div class="big" id="tBig">--:--</div>
    <div class="sub" id="tSub"></div>
    <div class="acts three"><button type="button" class="btn ghost" data-add>＋15 min</button><button type="button" class="btn pri" data-pause>❚❚ Pause</button><button type="button" class="btn goldb" data-done>✓ Done</button></div>
    <div class="acts" style="margin-top:10px"><button type="button" class="btn ghost" data-stop>■ Stop (not done yet)</button><button type="button" class="btn ghost" data-min>Minimize</button></div>`;
}

let iv = null;
export function tick() {
  const t = state.timer;
  const mini = document.getElementById('mini');
  if (!t) { if (mini) mini.classList.remove('on'); clearInterval(iv); iv = null; return; }
  if (!iv) iv = setInterval(tick, 250);
  const left = remaining(), f = t.total ? Math.min(1, left / t.total) : 0, paused = t.pausedLeft != null, up = left <= 0;
  if (up && !t.rang) {
    t.rang = true; save(); chime();
    if ('Notification' in window && Notification.permission === 'granted') { try { new Notification('Time is up ⏰', { body: t.name, icon: 'icon.svg' }); } catch { /* ignore */ } }
  }
  // the cube leaps faster as time runs out, and its liquid drains
  const lt = up ? 0 : (0.45 + 1.15 * f).toFixed(1);
  const style = el => { if (!el) return; el.style.setProperty('--fill', `${Math.max(up ? 100 : 4, f * 100)}%`); if (el.dataset.lt !== lt) { el.style.setProperty('--lt', lt + 's'); el.dataset.lt = lt; } el.classList.toggle('win', up); el.classList.toggle('paused', paused); };
  style(document.getElementById('tCube')); style(document.getElementById('miniCube'));
  const big = document.getElementById('tBig');
  if (big) {
    big.textContent = up ? "Time's up!" : clock(left);
    big.classList.toggle('up', up);
    const finishAt = new Date(Date.now() + left);
    document.getElementById('tSub').innerHTML = up ? 'Mark it done, or add 15 minutes.' : paused ? 'Paused' : `remaining · finish by <b>${finishAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</b>`;
    const pb = document.querySelector('[data-pause]'); if (pb) pb.innerHTML = paused ? '▶ Resume' : '❚❚ Pause';
  }
  if (mini) {
    mini.classList.toggle('on', !document.getElementById('tBig'));
    mini.querySelector('b').textContent = up ? "Time's up!" : clock(left);
    mini.querySelector('small').textContent = t.name;
  }
}
