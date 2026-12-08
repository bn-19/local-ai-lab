import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { plainText, publicPage, publicWebURL, tripJSON } from './trip-public-pages.mjs';

import { weeklyHours } from './trip-calendar.mjs';

const wiki = 'https://en.wikivoyage.org/w/api.php';
const api = (params, signal) =>
  tripJSON(wiki, { action: 'query', format: 'json', formatversion: '2', ...params }, signal);
const themes = [
  [
    'bookstore',
    /book\s?shops?|book\s?stores?|booksellers?|book lovers?|literature/i,
    /\b(book\s?(?:store|shop)|books?|bookseller|literary)\b/i,
  ],
  [
    'architecture',
    /architectur|buildings?|design/i,
    /\b(architect\w*|building|facade|skyscraper|prairie school|historic house|mansion|monument)\b/i,
  ],
  [
    'art',
    /\b(?:arts?|galleries|painting|sculpture)\b/i,
    /\b(arts?|gallery|galleries|paintings?|sculpture)\b/i,
  ],
  ['garden', /garden|green spaces|parks/i, /garden|arboretum|botanic|park\b/i],
  ['history', /history|heritage/i, /history|historic|heritage/i],
  ['science', /science|technology/i, /science|technology|planetarium/i],
  ['market', /market|food/i, /market|food hall/i],
];
export function tripThemes(text) {
  return themes.filter(([, trigger]) => trigger.test(text)).map(([name]) => name);
}
const fold = (s) =>
  String(s)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const clean = (s) =>
  plainText(
    String(s || '')
      .replace(/\[\[(?:[^\]|]+\|)?([^\]]+)\]\]/g, '$1')
      .replace(/'{2,}/g, '')
      .replace(/\{\{[^}]*\}\}/g, ''),
  ).trim();
const validCity = (s) =>
  typeof s === 'string' && s.length <= 80 && /^[\p{L}][\p{L}\p{M}\s.'’,-]*$/u.test(s);
function listings(page, topics) {
  const result = [],
    text = page.revisions?.[0]?.slots.main.content || '';
  for (const m of text.matchAll(/\{\{(see|do|buy|listing)\s*\|([\s\S]{1,5500}?)\}\}/gi)) {
    const f = Object.fromEntries(
      [...('|' + m[2]).matchAll(/\|\s*([\w-]+)\s*=\s*([\s\S]*?)(?=\s*\|\s*[\w-]+\s*=|$)/g)].map(
        (a) => [a[1], clean(a[2])],
      ),
    );
    const url = publicWebURL(f.url);
    if (!url || !f.name || !f.address || f.name.length > 110 || !f.content) continue;
    const name = f.name,
      context = name + ' ' + f.content;
    const isBook =
      m[1].toLowerCase() === 'buy' &&
      /\b(book\s?(?:stores?|shops?)|booksellers?|rare books|used books|books|comics)\b/i.test(
        context,
      );
    const tags = themes
      .filter(([k, , match]) => (k === 'bookstore' ? isBook : match.test(context)))
      .map(([k]) => k);
    const hits = topics.filter((t) => tags.includes(t));
    if (m[1].toLowerCase() === 'buy' && !isBook && !hits.length) continue;
    const outdoor =
      /\b(park|garden|plaza|riverwalk|promenade|square|bridge|esplanade)\b/i.test(name) &&
      !/\bmuseum\b/i.test(name);
    const indoor =
      isBook ||
      /\b(museum|galler(?:y|ies)|center|centre|library|visitor cent\w+|aquarium|bookstore|bookshop|books)\b/i.test(
        name,
      ) ||
      /\b(?:house tour|tour the interior|guided tours? of the (?:house|interior))\b/i.test(
        f.content,
      );
    const exterior =
      !outdoor &&
      !indoor &&
      tags.includes('architecture') &&
      /\b(building|house|tower|skyscraper|mansion|theat(?:re|er))\b/i.test(name);
    if (!outdoor && !indoor && !exterior) continue;
    if (!hits.length && topics.length && !outdoor && !indoor) continue;
    const coords = f.lat && f.long ? [Number(f.long), Number(f.lat)] : null;
    const score =
      hits.length * 6 +
      (isBook && topics.includes('bookstore') ? 10 : 0) +
      (outdoor ? 3 : 0) +
      themes.filter(([k, , match]) => topics.includes(k) && match.test(name)).length * 4;
    result.push({
      name,
      address: f.address,
      site: url.href,
      coords:
        coords?.every(Number.isFinite) && Math.abs(coords[0]) <= 180 && Math.abs(coords[1]) <= 90
          ? coords
          : null,
      area: page.title.split('/').slice(1).join(' / ') || page.title,
      tags,
      isBook,
      setting: indoor ? 'indoor' : 'outdoor',
      exterior,
      score,
      wikiURL: 'https://en.wikivoyage.org/w/index.php?oldid=' + page.revisions[0].revid,
    });
  }
  return result;
}
function streetPattern(address) {
  const input = fold(address);
  const m = /^(\d+[a-z]?)\s+(.+)/.exec(input);
  if (!m) return input.length > 6 ? new RegExp('\\b' + input + '\\b') : null;
  const words = m[2]
    .split(' ')
    .filter(
      (w) =>
        !/^([nsew]|north|south|east|west|st|street|rd|road|ave|avenue|dr|drive|blvd|boulevard|suite|floor)$/.test(
          w,
        ),
    );
  const key = words[0];
  if (!key) return null;
  return new RegExp('\\b' + m[1] + ' (?:[a-z0-9]+ ){0,2}' + key + '\\b');
}
function streetIdentity(address, text) {
  return streetPattern(address)?.test(fold(text)) || false;
}
// Hours directories can describe several branches. Read the schedule by this street address.
export function scheduleText(address, text) {
  const pattern = streetPattern(address);
  if (!pattern) return text;
  const section = text.split(/(?=\b\d{2,6}\s+(?:[NSEW]\.?|North|South|East|West)\s+[A-Z0-9])/g);
  const here = section.find(
    (s) => pattern.test(fold(s)) && /\b(?:hours|closed|daily)\b/i.test(s.slice(0, 330)),
  );
  return here && section.length > 2 ? here.slice(0, 850) : text;
}
function visitorLinks(page) {
  return [
    ...page.html.matchAll(/<a\b[^>]*?href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]{0,220}?)<\/a>/gi),
  ]
    .flatMap((m) => {
      try {
        const u = new URL(m[1].replaceAll('&amp;', '&'), page.url);
        if (
          u.origin !== new URL(page.url).origin ||
          !/\b(visit|directions|location|hours|contact|stores?|house-tours?)\b/i.test(
            u.pathname + ' ' + plainText(m[2]),
          )
        )
          return [];
        return [u.href];
      } catch {
        return [];
      }
    })
    .filter((s, i, a) => a.indexOf(s) === i && s !== page.url)
    .sort(
      (a, b) =>
        Number(/hours|house-tours/i.test(new URL(b).pathname)) -
        Number(/hours|house-tours/i.test(new URL(a).pathname)),
    )
    .slice(0, 3);
}
export function requiresGuidedTour(text) {
  return /self[- ]guided tours (?:are )?not (?:available|offered)|(?:admission|entry) (?:is )?by (?:guided )?tour only/i.test(
    text,
  );
}
async function confirmedPlace(row, city, signal) {
  const home = await publicPage(row.site, signal);
  let page = home;
  if (!streetIdentity(row.address, page.text)) {
    let found;
    for (const href of visitorLinks(home)) {
      try {
        const other = await publicPage(href, signal);
        if (streetIdentity(row.address, other.text)) {
          found = other;
          break;
        }
      } catch {
        signal.throwIfAborted();
      }
    }
    if (!found) return null;
    page = found;
  }
  if (/\b(?:permanently closed|closed permanently)\b/i.test(page.text)) return null;
  // A branch directory must identify this venue in addition to its street address.
  const names = fold(row.name)
    .split(' ')
    .filter((w) => w.length >= 3 && !['the', 'and', 'of', 'for'].includes(w));
  const words = new Set(fold(home.text + ' ' + page.text).split(' '));
  if (!names.some((n) => words.has(n))) return null;
  let coords = row.coords;
  if (!coords) {
    const escaped = city.replace(/[.*+?^$\x7b}()|[\]\\]/g, '\\$&');
    const state = new RegExp(escaped + '[,\\s]+([A-Z]{2})\\s+\\d{5}\\b', 'i').exec(page.text)?.[1];
    if (!state) return null;
    const geo = await tripJSON(
      'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress',
      {
        address: row.address + ', ' + city + ', ' + state,
        benchmark: 'Public_AR_Current',
        format: 'json',
      },
      signal,
    );
    const matches = geo.result?.addressMatches || [];
    if (matches.length !== 1 || fold(matches[0].addressComponents?.city) !== fold(city))
      return null;
    const { x, y } = matches[0].coordinates;
    coords = [x, y];
  }
  const id = createHash('sha256')
    .update(row.name + '|' + row.address)
    .digest('hex')
    .slice(0, 9);
  let hoursPage = page;
  const scheduleURL = visitorLinks(home).find((u) =>
    /\b(?:hours|house-tours?)\b/i.test(new URL(u).pathname),
  );
  if (!row.exterior && scheduleURL && scheduleURL !== page.url) {
    try {
      hoursPage = await publicPage(scheduleURL, signal);
    } catch {
      signal.throwIfAborted();
    }
  }
  const schedule = scheduleText(row.address, hoursPage.text);
  // A self-guided slot cannot promise admission to a tour-only interior.
  if (row.setting === 'indoor' && requiresGuidedTour(hoursPage.text)) return null;
  const hours =
    row.exterior || /(?:regular hours resume|seasonal hours|extended holiday hours)/i.test(schedule)
      ? {}
      : weeklyHours(schedule);
  // Regular closure notices can rule out a day. Exact trip-date hours remain unconfirmed.
  const closed = [
    ...schedule.matchAll(
      /\bclosed (?:on |every )?(Sundays?|Mondays?|Tuesdays?|Wednesdays?|Thursdays?|Fridays?|Saturdays?)\b/gi,
    ),
  ].map((m) => m[1].slice(0, 3).toLowerCase());
  for (const m of schedule.matchAll(
    /\b(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)s?\s*(?:hours)?\s*:\s*closed\b/gi,
  ))
    closed.push(m[1].slice(0, 3).toLowerCase());
  return {
    id,
    name: row.name,
    area: row.area,
    setting: row.setting,
    tags: row.tags,
    coords,
    address: row.address,
    url: page.url,
    hoursURL: hoursPage.url,
    wikiURL: row.wikiURL,
    closed,
    hours,
    exterior: row.exterior,
    activity: row.isBook
      ? 'Browse the shelves at this bookshop.'
      : row.exterior
        ? 'View the architecture from the public street.'
        : row.setting === 'outdoor'
          ? 'Explore the site on foot.'
          : 'Visit the interior and explore at your own pace.',
  };
}
async function transitSource(page, signal) {
  const raw = page.revisions?.[0]?.slots.main.content || '';
  const around = /(?:^|\n)==\s*Get around\s*==([\s\S]*?)(?=\n==[^=]|$)/i.exec(raw)?.[1] || '';
  const links = [...around.matchAll(/\[(https?:\/\/[^\s\]]+)\s+([^\]]{2,100})\]/gi)].map((m) => ({
    url: m[1],
    name: clean(m[2]),
  }));
  const candidates = links.filter((l) =>
    /\b(transit authority|public transpor\w*|transport authority|transportation authority|metro transit|metro|public transit)\b/i.test(
      l.name,
    ),
  );
  for (const link of candidates.slice(0, 3)) {
    try {
      const p = await publicPage(link.url, signal);
      if (/bus|train|metro|transit|transport/i.test(p.text)) return { name: link.name, url: p.url };
    } catch {
      signal.throwIfAborted();
    }
  }
  return null;
}
let lastRoute = 0;
async function matrix(places, signal) {
  await delay(Math.max(0, lastRoute + 1050 - Date.now()), undefined, { signal });
  lastRoute = Date.now();
  const coordinates = places.map((p) => p.coords.map((v) => v.toFixed(6)).join(',')).join(';');
  const table = await tripJSON(
    'https://routing.openstreetmap.de/routed-foot/table/v1/driving/' + coordinates,
    { annotations: 'duration,distance' },
    signal,
  );
  if (table.code !== 'Ok' || table.distances?.length !== places.length)
    throw Error('Walking routes are unavailable. Retry when the routing service is available.');
  const routes = {};
  for (const [i, a] of places.entries())
    for (const [j, b] of places.entries()) {
      const meters = table.distances[i]?.[j],
        seconds = table.durations?.[i]?.[j];
      if (
        i === j ||
        !Number.isFinite(meters) ||
        meters < 1 ||
        meters > 2000 ||
        !Number.isFinite(seconds) ||
        seconds <= 0 ||
        seconds > 1800 ||
        table.sources[i]?.distance > 150 ||
        table.destinations[j]?.distance > 150
      )
        continue;
      routes[a.id + '+' + b.id] = { meters: Math.round(meters), minutes: Math.ceil(seconds / 60) };
    }
  return routes;
}
export async function discoverCity(city, topics, signal, progress = async () => {}) {
  if (!validCity(city)) throw Error('Enter a public city name to find its visitor guide.');
  if (process.env.LOCAL_LAB_DEVELOPMENT_OFFLINE === '1')
    throw Error(
      'Finding a new city needs an online Local Lab session. Your existing trips are saved on this Mac.',
    );
  await progress('Finding public city and district guides');
  const spec = { prop: 'revisions', rvslots: 'main', rvprop: 'ids|content', redirects: '1' };
  const head = await api({ ...spec, titles: city }, signal);
  const main = head.query?.pages?.[0];
  if (!main?.revisions?.length)
    throw Error(
      'No public travel guide matched this city. Try the city name used in its English-language guide.',
    );
  const title = main.title;
  const searches = await Promise.allSettled(
    (topics.length ? topics.slice(0, 3) : ['sights']).map((term) =>
      api(
        { list: 'search', srsearch: term + ' prefix:"' + title + '/"', srlimit: '4', srprop: '' },
        signal,
      ),
    ),
  );
  signal.throwIfAborted();
  const grouped = searches.map((v) => v.value?.query?.search || []);
  const districts = [
    ...new Set(
      [0, 1, 2, 3]
        .flatMap((i) => grouped.map((g) => g[i]?.title))
        .filter((s) => s?.startsWith(title + '/')),
    ),
  ].slice(0, 5);
  const sub = districts.length
    ? (await api({ ...spec, titles: districts.join('|') }, signal)).query.pages
    : [];
  const groups = [main, ...sub].map((p) => listings(p, topics).sort((a, b) => b.score - a.score));
  const pool = [],
    seen = new Set();
  for (let i = 0; i < 14; i++)
    for (const group of groups) {
      const row = group[i];
      if (!row || seen.has(row.name)) continue;
      pool.push(row);
      seen.add(row.name);
    }
  await progress('Checking venue addresses and the local transit operator');
  const transit = await transitSource(main, signal);
  const places = [];
  for (let i = 0; i < Math.min(36, pool.length) && places.length < 16; i += 4) {
    const batch = await Promise.allSettled(
      pool.slice(i, i + 4).map((row) => confirmedPlace(row, city, signal)),
    );
    signal.throwIfAborted();
    for (const entry of batch)
      if (entry.value && !places.some((p) => fold(p.address) === fold(entry.value.address)))
        places.push(entry.value);
  }
  if (places.length < 2)
    throw Error(
      'I could not confirm enough venue addresses on their own websites to build a walk. Try another city or interest.',
    );
  await progress('Checking pedestrian connections on OpenStreetMap');
  const routes = await matrix(places, signal);
  return {
    city: title,
    topics,
    checked: new Date().toISOString().slice(0, 10),
    places,
    routes,
    transit,
    source: 'https://en.wikivoyage.org/w/index.php?oldid=' + main.revisions[0].revid,
  };
}
