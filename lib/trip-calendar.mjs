const dayMs = 86400000;
const names = Array.from({ length: 12 }, (_, i) =>
  new Date(Date.UTC(2000, i)).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' }),
);
const monthPattern = names.map((n) => n.slice(0, 3) + '(?:' + n.slice(3) + ')?').join('|');
function iso(year, month, day) {
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day
    ? d.toISOString().slice(0, 10)
    : null;
}
// An empty array distinguishes a specified but invalid/unsupported range from missing dates.
export function tripDates(text, duration) {
  const found = [...text.matchAll(/\b(20\d\d)-(\d\d)-(\d\d)\b/g)];
  let start, end;
  if (found.length) {
    if (found.length > 2) return [];
    [start, end] = found.map((m) => iso(+m[1], +m[2], +m[3]));
  } else {
    const m = new RegExp(
      '\\b(' +
        monthPattern +
        ')\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*(?:[-–—]|through|to|and)\\s*(?:(' +
        monthPattern +
        ')\\.?\\s+)?(\\d{1,2})(?:st|nd|rd|th)?)?,?\\s+(20\\d\\d)\\b',
      'i',
    ).exec(text);
    if (!m) return null;
    const month = (name) =>
      names.findIndex((n) => n.slice(0, 3).toLowerCase() === name.slice(0, 3).toLowerCase()) + 1;
    start = iso(+m[5], month(m[1]), +m[2]);
    if (m[4]) end = iso(+m[5], month(m[3] || m[1]), +m[4]);
  }
  if (!start || end === null) return [];
  const count = end ? (Date.parse(end) - Date.parse(start)) / dayMs + 1 : duration || 1;
  if (count < 1 || count > 3) return [];
  return Array.from({ length: count }, (_, i) =>
    new Date(Date.parse(start) + i * dayMs).toISOString().slice(0, 10),
  );
}
export const weekday = (date) =>
  new Date(date).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
const week = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const day =
  '(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)';
const clock = '(\\d{1,2})(?::(\\d{2}))?\\s*([ap])\\.?m\\.?';
const toMinutes = (h, m, am) =>
  +h >= 1 && +h <= 12 && +(m || 0) < 60
    ? ((+h % 12) + (am === 'p' ? 12 : 0)) * 60 + +(m || 0)
    : NaN;
export function weeklyHours(text) {
  const result = {};
  const re = new RegExp(
    '\\b(daily|every day|' +
      day +
      ')(?:\\s*(through|to|[-–—&])\\s*(' +
      day +
      '))?\\s*(?:hours)?\\s*[:,]?\\s*(?:from\\s+)?' +
      clock +
      '\\s*(?:[-–—]|to)\\s*' +
      clock,
    'gi',
  );
  for (const m of text.toLowerCase().matchAll(re)) {
    const open = toMinutes(m[4], m[5], m[6]),
      close = toMinutes(m[7], m[8], m[9]);
    if (!(open < close)) continue;
    const from = week.indexOf(m[1].slice(0, 3)),
      to = m[3] ? week.indexOf(m[3].slice(0, 3)) : from;
    const days =
      from < 0
        ? week
        : m[2] === '&'
          ? [week[from], week[to]]
          : Array.from({ length: ((to - from + 7) % 7) + 1 }, (_, i) => week[(from + i) % 7]);
    for (const key of days) {
      // Conflicting hours may describe different branches or parts of a museum.
      if (!(key in result)) result[key] = { open, close };
      else if (result[key]?.open !== open || result[key]?.close !== close) result[key] = null;
    }
  }
  return result;
}
