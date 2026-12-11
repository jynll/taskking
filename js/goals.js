// Goals: progress, focus hours, suggested steps.
import { state } from './store.js';
import * as D from './dates.js';

/** Focus minutes that count toward a goal: its steps + its linked routine since the goal was made. */
export function goalMinutes(g) {
  let m = 0;
  for (const s of g.steps) m += state.focus['gs:' + s.id] || 0;
  if (g.routineId) for (const [k, v] of Object.entries(state.focus)) {
    const i = k.lastIndexOf('|');
    if (i > 0 && k.slice(0, i) === g.routineId && k.slice(i + 1) >= (g.createdOn || '')) m += v;
  }
  return m;
}

export function goalProgress(g) {
  const parts = [];
  const total = g.steps.length, done = g.steps.filter(s => s.done).length;
  if (total) parts.push(done / total);
  const mins = goalMinutes(g);
  if (g.hoursTarget > 0) parts.push(Math.min(1, mins / 60 / g.hoursTarget));
  const pct = parts.length ? Math.round(parts.reduce((a, b) => a + b, 0) / parts.length * 100) : 0;
  return { pct, done, total, mins };
}

export function daysLeft(g) {
  if (!g.deadline) return null;
  return Math.round((D.fromIso(g.deadline) - D.today()) / 864e5);
}

const TEMPLATES = [
  [/youtube|video|vlog|channel|monetiz|subscriber/i, ['Write the script and plan the thumbnail', 'Record the video', 'Edit the video', 'Upload and post']],
  [/github|repo|project|app|website|code/i, ['Pick the idea and create the repository', 'Build the first working version', 'Write the README', 'Push it and share the link']],
  [/weight|kg|fit|gym|run|marathon/i, ['Set a weekly workout plan', 'Track meals for a week', 'Check progress and adjust']],
  [/save|money|pesos|php|budget|earn/i, ['Write down the budget', 'Set aside the first amount', 'Review spending', 'Reach the target']],
  [/read|book|study|learn|course|exam/i, ['Pick the material and plan', 'Study the first part', 'Study the rest', 'Review and test yourself']],
];

/** Suggest 3–4 steps for a goal, spread from tomorrow to the deadline. */
export function suggestSteps(name, deadline, target) {
  const text = `${name} ${target || ''}`;
  const list = (TEMPLATES.find(([re]) => re.test(text)) || [null, ['Plan the first step', 'Work on the main part', 'Finish and review']])[1];
  const from = D.addDays(D.today(), 1);
  const to = deadline ? D.fromIso(deadline) : D.addDays(from, 14);
  const span = Math.max(0, Math.round((to - from) / 864e5));
  return list.map((n, i) => ({ name: n, date: D.iso(D.addDays(from, list.length === 1 ? span : Math.round(span * i / (list.length - 1)))), start: '', end: '' }));
}
