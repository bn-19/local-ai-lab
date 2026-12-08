import { weekday } from './trip-calendar.mjs';

export const mapCredit = 'https://www.openstreetmap.org/copyright';
export const fixMap = 'https://www.openstreetmap.org/fixthemap';
const slots = ['Morning', 'Afternoon'];
const localTime = (mins) =>
  (Math.floor(mins / 60) % 12 || 12) +
  ':' +
  String(mins % 60).padStart(2, '0') +
  (mins >= 720 ? ' pm' : ' am');
const key = (date) => weekday(date).slice(0, 3).toLowerCase();

function available(p, date, slot) {
  if (p.exterior) return true;
  if (p.closed.includes(key(date))) return false;
  const h = p.hours?.[key(date)];
  if (!h) return true;
  // Leave at least one hour for the visit inside the morning or afternoon window.
  const [start, end] = slot === 0 ? [540, 720] : [780, 1020];
  return Math.min(h.close, end) - Math.max(h.open, start) >= 60;
}
function visit(p, date, i) {
  const h = p.hours?.[key(date)];
  const hoursLabel = p.exterior
    ? 'Exterior view from the public street.'
    : h
      ? 'Posted ' +
        weekday(date) +
        ' hours · ' +
        localTime(h.open) +
        '–' +
        localTime(h.close) +
        '. Date-specific exceptions unconfirmed.'
      : 'Opening hours for this date are unconfirmed.';
  return { ...p, slot: slots[i], hoursLabel };
}
function dayResult(guide, date, index, visits) {
  const [a, b] = visits;
  const walk = guide.routes[a.id + '+' + b.id];
  const coords = visits.map((s) => s.coords.slice().reverse().join(',')).join(';');
  return {
    day: index + 1,
    date,
    area: [...new Set(visits.map((s) => s.area))].join(' / '),
    stops: visits,
    walk,
    mapURL:
      'https://www.openstreetmap.org/directions?engine=fossgis_osrm_foot&route=' +
      encodeURIComponent(coords),
    access:
      'Between stops · ' +
      walk.minutes +
      ' min on foot · ' +
      walk.meters.toLocaleString('en-US') +
      ' m',
  };
}
function editScope(request, dates, previous, brief) {
  if (!previous) return dates.map(() => [true, true]);
  const parts = request
    .toLowerCase()
    .split(/[.!?,;]|\band\s+(?=keep\b|leave\b|preserve\b)/)
    .filter(Boolean);
  const named = new Set(),
    fixed = new Set();
  dates.forEach((date, i) => {
    const re = new RegExp(
      '\\b(?:' + weekday(date) + '|day (?:' + (i + 1) + '|' + ['one', 'two', 'three'][i] + '))\\b',
      'i',
    );
    for (const part of parts.filter((p) => re.test(p))) {
      if (/\b(?:keep|preserve|leave)\b/.test(part)) fixed.add(i);
      else named.add(i);
    }
  });
  const morning = /\bmorning\b/i.test(request),
    afternoon = /\bafternoon\b/i.test(request);
  const targets = named.size ? named : new Set(brief.editDays.map((n) => n - 1));
  return dates.map((d, i) =>
    [0, 1].map(
      (s) =>
        !fixed.has(i) &&
        (!targets.size || targets.has(i)) &&
        (morning === afternoon || (s === 0 ? morning : afternoon)),
    ),
  );
}
export async function planCity({ guide, dates, request, history, brief, previous, choose }) {
  const scope = editScope(request, dates, previous, brief);
  const indoor = /\b(?:indoor\w*|inside|rain\w*)\b/i.test(request);
  if (previous && indoor && !/\b(?:replace|swap|different|new stop)\b/i.test(request)) {
    for (const [i, day] of previous.days.entries())
      for (const [j, stop] of day.stops.entries())
        if (stop.setting === 'indoor') scope[i][j] = false;
    if (scope.every((day) => day.every((change) => !change)))
      return {
        days: previous.days,
        elapsedMs: 0,
        note: 'The requested visits are already indoors. The itinerary stays the same.',
      };
  }
  const protectedIds = new Set(
    (previous?.days || []).flatMap((d, i) =>
      d.stops.filter((_, j) => !scope[i][j]).map((s) => s.id),
    ),
  );
  const dayOptions = dates.map((date, i) => {
    const old = previous?.days[i];
    if (old && !scope[i].some(Boolean)) return [{ stops: old.stops, score: 0 }];
    const choices = slots.map((_, j) => {
      if (old && !scope[i][j]) return [old.stops[j]];
      return guide.places.filter(
        (p) =>
          !protectedIds.has(p.id) &&
          (!old || !old.stops.some((s) => s.id === p.id)) &&
          (!indoor || p.setting === 'indoor') &&
          available(p, date, j),
      );
    });
    const options = [];
    for (const a of choices[0])
      for (const b of choices[1]) {
        const walk = guide.routes[a.id + '+' + b.id];
        if (!walk) continue;
        const tags = new Set([...a.tags, ...b.tags]);
        const covered = guide.topics.filter((t) => tags.has(t)).length;
        // Favor a mix of visits, published hours, and time spent at the destination.
        const score =
          covered * 12 +
          Number(a.setting !== b.setting) * 3 +
          Number(b.setting === 'outdoor') * 2 +
          [a, b].filter((p) => p.hours?.[key(date)] || p.exterior).length * 13 -
          walk.minutes / 8;
        options.push({ stops: [a, b], score });
      }
    return options.sort((a, b) => b.score - a.score);
  });
  const noMatch = {
    question:
      'I couldn’t verify enough distinct stops and short walks for those dates and interests. Would you like to change the dates or broaden the interests?',
    elapsedMs: 0,
  };
  const names = (stops) => stops.map((p) => p.id);
  // Keep only walks that leave a complete, interest-matching plan for the other days.
  function fits(i, used, remaining) {
    if (i === dates.length) return remaining.length === 0;
    return dayOptions[i].some(
      ({ stops }) =>
        stops.every((p) => !used.has(p.id)) &&
        fits(
          i + 1,
          new Set([...used, ...names(stops)]),
          remaining.filter((t) => !stops.some((p) => p.tags.includes(t))),
        ),
    );
  }
  const possibleTopics = new Set(
    dayOptions.flatMap((options) => options.flatMap((o) => o.stops.flatMap((p) => p.tags))),
  );
  if (guide.topics.some((t) => !possibleTopics.has(t)) || !fits(0, new Set(), guide.topics))
    return noMatch;
  const days = [];
  let used = new Set(),
    remaining = guide.topics,
    elapsedMs = 0;
  for (const [i, date] of dates.entries()) {
    const candidates = dayOptions[i].filter(
      ({ stops }) =>
        stops.every((p) => !used.has(p.id)) &&
        fits(
          i + 1,
          new Set([...used, ...names(stops)]),
          remaining.filter((t) => !stops.some((p) => p.tags.includes(t))),
        ),
    );
    let chosen = candidates[0];
    if (scope[i].some(Boolean)) {
      const earlierAreas = new Set(days.map((d) => d.area));
      const score = (o) => o.score - (earlierAreas.has(o.stops[0].area) ? 17 : 0);
      candidates.sort((a, b) => score(b) - score(a));
      const seenPairs = new Set();
      const ordered =
        previous ||
        /\b(?:morning|afternoon|first stop|start (?:at|with))\b/i.test(
          [...history, request].join(' '),
        );
      const menu = candidates
        .filter((o) => {
          if (score(o) < score(candidates[0]) - 3) return false;
          if (ordered) return true;
          const pair = names(o.stops).sort().join('+');
          if (seenPairs.has(pair)) return false;
          seenPairs.add(pair);
          return true;
        })
        .slice(0, 5);
      const options = menu.map(({ stops }, j) => ({
        walk: 'option' + (j + 1),
        visits: stops.map(
          (s, k) => slots[k] + ': ' + s.name + ' (' + s.setting + ', ' + s.tags.join(', ') + ')',
        ),
      }));
      const result = await choose({ city: guide.city, date, request, history, options });
      elapsedMs += result.elapsedMs;
      if (result.value?.walk === 'none') return { ...noMatch, elapsedMs };
      const index = options.findIndex((o) => o.walk === result.value?.walk);
      if (index < 0) throw Error('The local model picked an unavailable walk. Retry this turn.');
      chosen = menu[index];
      days.push(
        dayResult(
          guide,
          date,
          i,
          chosen.stops.map((p, j) => (scope[i][j] ? visit(p, date, j) : previous.days[i].stops[j])),
        ),
      );
    } else days.push(previous.days[i]);
    used = new Set([...used, ...names(chosen.stops)]);
    remaining = remaining.filter((t) => !chosen.stops.some((p) => p.tags.includes(t)));
  }
  return { days, elapsedMs };
}
export function savedTripSource(state, url) {
  if (!url || url.length > 1800 || !url.startsWith('https://')) return false;
  return Object.entries(state).some(
    ([k, t]) =>
      k.startsWith('task:') &&
      t?.recipeKind === 'trip' &&
      t.turns?.some(
        ({ answer: a }) =>
          a?.kind === 'itinerary' &&
          a.guideSource &&
          ([a.guideSource, a.transit?.url, mapCredit, fixMap].includes(url) ||
            a.days.some(
              (d) =>
                d.mapURL === url ||
                d.stops.some((s) => s.url === url || s.hoursURL === url || s.wikiURL === url),
            )),
      ),
  );
}
