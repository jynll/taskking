import { iso, wd, addDays, fromIso, today, DOW } from './dates.js';

/** Does routine r happen on date d? */
export function routineOn(r, d) {
  if (!r.active) return false;
  const s = iso(d);
  if (r.since && s < r.since) return false;
  if (r.until && s > r.until) return false;
  const w = wd(d);
  switch (r.repeat) {
    case 'daily': return true;
    case 'weekdays': return w < 5;
    case 'weekly': return r.days.includes(w);
    case 'monthly': return d.getDate() === Number(r.monthDay);
    default: return false;
  }
}

/** First date (on/after its start date, and not before today) the routine happens. */
export function firstOccurrence(r) {
  let d = r.since ? fromIso(r.since) : today();
  if (d < today()) d = today();
  for (let i = 0; i < 400; i++, d = addDays(d, 1)) if (routineOn({ ...r, active: true }, d)) return d;
  return d;
}

export function repeatLabel(r) {
  const base = repeatBase(r);
  if (!r.until) return base;
  const u = fromIso(r.until), end = u.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return iso(today()) > r.until ? `${base} · ended ${end}` : `${base} · until ${end}`;
}
function repeatBase(r) {
  switch (r.repeat) {
    case 'daily': return 'Every day';
    case 'weekdays': return 'Weekdays';
    case 'weekly':
      if (r.days.length === 7) return 'Every day';
      if (r.days.length === 1) return `Every ${['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][r.days[0]]}`;
      return [...r.days].sort().map(i => DOW[i]).join(' · ');
    case 'monthly': {
      const n = Number(r.monthDay), s = (n % 10 === 1 && n !== 11) ? 'st' : (n % 10 === 2 && n !== 12) ? 'nd' : (n % 10 === 3 && n !== 13) ? 'rd' : 'th';
      return `Monthly · ${n}${s}`;
    }
  }
  return '';
}

export const CATS = {
  focus: { label: 'Focus', icon: '▶', cls: 'c-blue' },
  health: { label: 'Health', icon: '🏋️', cls: 'c-cyan' },
  family: { label: 'Family', icon: '🎒', cls: 'c-navy' },
  faith: { label: 'Faith', icon: '⛪', cls: 'c-faith' },
  work: { label: 'Work', icon: '💼', cls: 'c-navy' },
  other: { label: 'Other', icon: '•', cls: 'c-navy' },
};
