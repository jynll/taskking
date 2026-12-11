export const pad = n => String(n).padStart(2, '0');
export const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const fromIso = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
export const addMonths = (d, n) => { const x = new Date(d.getFullYear(), d.getMonth() + n, 1); const last = new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate(); x.setDate(Math.min(d.getDate(), last)); return x; };
/** Monday = 0 ... Sunday = 6 */
export const wd = d => (d.getDay() + 6) % 7;
export const startOfWeek = d => addDays(d, -wd(d));
export const today = () => { const t = new Date(); t.setHours(0, 0, 0, 0); return t; };
export const sameDay = (a, b) => iso(a) === iso(b);
export const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
export const fromMin = m => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
export const hm = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
export const fmt12 = t => {
  let [h, m] = t.split(':').map(Number);
  if (h === 24) h = 0;
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return m ? `${h}:${pad(m)} ${ap}` : `${h} ${ap}`;
};
export const dur = (s, e) => {
  let m = toMin(e) - toMin(s); if (m <= 0) m += 1440;
  const h = Math.floor(m / 60), r = m % 60;
  return h && r ? `${h}h ${r}m` : h ? `${h}h` : `${r}m`;
};
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const MON3 = MONTHS.map(m => m.slice(0, 3));
export const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const DOW1 = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
