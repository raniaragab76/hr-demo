export const WEEKDAYS_AR = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
export const WEEKDAYS_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function isoDate(d = new Date()) {
  const x = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return x.toISOString().slice(0, 10);
}
export function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + n);
  return isoDate(d);
}
export function weekdayOf(dateStr) {
  return new Date(dateStr + 'T00:00:00').getDay();
}
export function hhmm(t) {
  return t ? String(t).slice(0, 5) : '';
}
export function minutesOf(hhmmStr) {
  const [h, m] = String(hhmmStr).split(':').map(Number);
  return h * 60 + (m || 0);
}
export function toHHMM(mins) {
  const h = Math.floor(mins / 60), m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
export function ageFrom(birthDate) {
  if (!birthDate) return null;
  const b = new Date(birthDate), n = new Date();
  let a = n.getFullYear() - b.getFullYear();
  const m = n.getMonth() - b.getMonth();
  if (m < 0 || (m === 0 && n.getDate() < b.getDate())) a--;
  return a;
}
export function toDate(v) {
  if (!v) return null;
  if (v instanceof Date) return v;
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return new Date(s + 'T00:00:00');
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

export function fmtDate(dateStr, lang = 'ar') {
  const d = toDate(dateStr);
  if (!d) return '';
  const monthsAr = ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];
  const monthsEn = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  return lang === 'ar'
    ? `${d.getDate()} ${monthsAr[d.getMonth()]} ${d.getFullYear()}`
    : `${d.getDate()} ${monthsEn[d.getMonth()]} ${d.getFullYear()}`;
}
export function fmtDateTime(ts, lang = 'ar') {
  const d = toDate(ts);
  if (!d) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${fmtDate(d.toISOString().slice(0,10), lang)} · ${p(d.getHours())}:${p(d.getMinutes())}`;
}
export function fmtBytes(n) {
  if (!n) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}
