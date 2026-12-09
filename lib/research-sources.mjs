// Public publishers are fixed by the app. Search results and model output cannot choose a network destination.
const wiki = 'https://en.wikipedia.org';
const nasa = 'https://www.nasa.gov';
const agent = 'LocalLabResearch/1.0 (https://github.com/bn-19/local-ai-lab)';
const limit = 1_200_000;
async function json(url, signal) {
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(14000)]),
    redirect: 'error',
    headers: { 'User-Agent': agent, Accept: 'application/json' },
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Error('Source returned HTTP ' + response.status);
  }
  const chunks = [];
  let size = 0;
  for await (const b of response.body) {
    size += b.length;
    if (size > limit) throw Error('Source exceeded the reading limit.');
    chunks.push(b);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function urlFor(base, params) {
  const url = new URL(base);
  url.search = new URLSearchParams(params);
  return url;
}
function plain(text) {
  const entities = {
    amp: '&',
    nbsp: ' ',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    rsquo: '’',
    lsquo: '‘',
    ldquo: '“',
    rdquo: '”',
    ndash: '–',
    mdash: '—',
  };
  return String(text || '')
    .replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(?:p|div|h[1-6]|li)>/gi, '\n')
    .replace(/<[^>]{0,3000}>/g, '')
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (all, n) => {
      if (n[0] !== '#') return entities[n] ?? all;
      const code = n[1] === 'x' ? parseInt(n.slice(2), 16) : Number(n.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
    });
}
function article(title, url, text, publisher, modified) {
  if (!text?.trim() || !title) return null;
  return {
    title: plain(title).trim().slice(0, 200),
    url,
    publisher,
    modified,
    accessed: new Date().toISOString(),
    text: text.slice(0, 60000),
  };
}
async function wikipedia(query, signal, plan) {
  const api = (params) =>
    json(
      urlFor(wiki + '/w/api.php', {
        action: 'query',
        format: 'json',
        formatversion: '2',
        ...params,
      }),
      signal,
    );
  const hits = await api({
    titles: plan.subject,
    redirects: '1',
    prop: 'pageprops',
    ppprop: 'disambiguation',
    list: 'search',
    srnamespace: '0',
    srsearch: query,
    srlimit: '3',
    srprop: '',
  });
  const exact = (hits.query.pages || []).filter(
    (p) => !p.missing && !Object.hasOwn(p.pageprops || {}, 'disambiguation'),
  );
  const unique = new Map(
    [...exact, ...hits.query.search]
      .filter((h) => Number.isSafeInteger(h.pageid))
      .map((h) => [h.pageid, h]),
  );
  const rows = [...unique.values()].slice(0, 3);
  return readResults(rows, async (hit) => {
    const out = await api({
      pageids: String(hit.pageid),
      prop: 'extracts|revisions',
      explaintext: '1',
      rvprop: 'ids|timestamp',
    });
    const page = out.query?.pages?.[0],
      rev = page?.revisions?.[0];
    if (!Number.isSafeInteger(rev?.revid)) return null;
    return article(
      page.title,
      wiki + '/w/index.php?oldid=' + rev.revid,
      page.extract,
      'Wikipedia',
      rev.timestamp,
    );
  });
}
async function readResults(rows, read) {
  const settled = await Promise.allSettled(rows.map(read));
  if (settled.length && settled.every((s) => s.status === 'rejected'))
    throw Error('The publisher pages could not be read.');
  return settled.flatMap((s) => (s.status === 'fulfilled' && s.value ? [s.value] : []));
}
function monthRange(text) {
  const match =
    /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(19\d\d|20\d\d)\b/i.exec(
      text,
    );
  if (!match) return null;
  const start = new Date(match[1] + ' 1, ' + match[2] + ' 00:00:00 GMT'),
    end = new Date(start);
  end.setUTCMonth(start.getUTCMonth() + 1);
  end.setUTCSeconds(-1);
  return { after: start.toISOString().slice(0, 19), before: end.toISOString().slice(0, 19) };
}
function nasaPage(page) {
  if (!page?.content?.rendered || new URL(page.link).origin !== nasa) return null;
  const result = article(
    page.title.rendered,
    page.link,
    plain(page.content.rendered),
    'NASA',
    page.modified_gmt + 'Z',
  );
  return result && { ...result, published: page.date_gmt + 'Z' };
}
async function nasaArticles(query, signal, plan) {
  const range = monthRange(plan.question);
  if (range) {
    const focused = await json(
      urlFor(nasa + '/wp-json/wp/v2/press-release', {
        search: plan.subject,
        per_page: '5',
        _fields: 'title,link,modified_gmt,date_gmt,content',
        ...range,
      }),
      signal,
    );
    const found = focused
      .map(nasaPage)
      .filter((x) => x?.text && !/^(?:el |la |los |las |cómo |por qué )/i.test(x.title));
    if (found.length) return found;
  }
  const rows = await json(
    urlFor(nasa + '/wp-json/wp/v2/search', { search: query, per_page: '16', type: 'post' }),
    signal,
  );
  const readable = rows.filter(
    (row) =>
      Number.isSafeInteger(row.id) &&
      row.type === 'post' &&
      !/\/(?:es|espanol)\//i.test(row.url) &&
      !/^(?:el |la |los |las |cómo |por qué )/i.test(row.title),
  );
  // Prefer full articles over single-image captions.
  readable.sort(
    (a, b) => Number(a.subtype === 'image-article') - Number(b.subtype === 'image-article'),
  );
  return readResults(readable.slice(0, 4), async (row) => {
    const api = new URL(row._links.self[0].href);
    if (
      api.origin !== nasa ||
      !/^\/wp-json\/wp\/v2\/[\w-]+\/\d+$/.test(api.pathname) ||
      api.pathname.split('/').at(-1) !== String(row.id)
    )
      return null;
    const page = await json(
      urlFor(nasa + api.pathname, { _fields: 'id,title,link,modified_gmt,date_gmt,content' }),
      signal,
    );
    if (page.id !== row.id || new URL(page.link).origin !== nasa || !page.content?.rendered)
      return null;
    return nasaPage(page);
  });
}
export async function researchSources(plan, signal) {
  const providers = plan.provider === 'NASA' ? [['NASA', nasaArticles]] : plan.space && !plan.provider
    ? [
        ['NASA', nasaArticles],
        ['Wikipedia', wikipedia],
      ]
    : [['Wikipedia', wikipedia]];
  const all = await Promise.allSettled(providers.map(([, read]) => read(plan.query, signal, plan)));
  signal.throwIfAborted();
  const unavailable = providers
    .filter((_, i) => all[i].status === 'rejected')
    .map(([name]) => name);
  const articles = all.flatMap((s) => (s.status === 'fulfilled' ? s.value : []));
  if (!articles.length && unavailable.length)
    throw Error(
      'Could not read public sources from ' +
        unavailable.join(' and ') +
        '. Check the connection and retry.',
    );
  const datedPrimary = monthRange(plan.question) && /\bNASA\b/i.test(plan.question);
  if (datedPrimary && unavailable.includes('NASA'))
    throw Error('Could not read the requested NASA sources. Check the connection and retry.');
  return {
    articles: datedPrimary ? articles.filter((a) => a.publisher === 'NASA') : articles,
    unavailable,
  };
}
const stop = new Set(
  'a an and are as at be by did do does for from how in into is it its of on or that the their them there these this to was were what when which who why with would according look research online find sources source'.split(
    ' ',
  ),
);
const tokens = (s) => (s.toLowerCase().match(/[\p{L}\d]+/gu) || []).filter((w) => !stop.has(w));
const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
export function passagesFor(articles, question, query) {
  const stem = (w) => {
    if (/^(?:car|cars|motor|motorists|vehicular|vehicle|vehicles|automobile|automobiles)$/.test(w))
      return 'vehicle';
    if (/^(?:pedestrians?|foot|walk|walking)$/.test(w)) return 'pedestrian';
    if (/^open(?:ing|ed|s)?$/.test(w)) return 'open';
    return w.replace(/^orbit(?:al|s|ing)?$/, 'orbit').replace(/(?:ing|ed|s)$/, '');
  };
  const keywords = new Set(tokens(question + ' ' + query).map(stem));
  const quantity =
    /\b(?:how (?:much|many|long|far)|how (?:did|has).{0,60}(?:change|shorten))\b/i.test(question);
  const asksDate = /\b(?:when|what (?:year|date|day))\b/i.test(question);
  const units =
    /\b\d[\d,.]*[- ](?:seconds?|minutes?|hours?|days?|years?|miles?|km|meters?|percent|degrees?)\b/i;
  const openingDate = asksDate && /\bopen(?:s|ed|ing)?\b/i.test(question + ' ' + query);
  const calendar =
    /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2}\b/i;
  const relativeDay = /\b(?:the (?:next|following|previous) day|the day (?:before|after))\b/i;
  const groups = articles.map((a, source) => {
    const seen = new Set(),
      list = [];
    const focus = new Set(
      tokens(question)
        .map(stem)
        .filter(
          (w) =>
            !tokens(a.title || '')
              .map(stem)
              .includes(w),
        ),
    );
    for (const line of a.text.split(/\n+/)) {
      const sentences = [];
      for (const { segment } of segmenter.segment(line)) {
        const sentence = segment.replace(/\s+/g, ' ').trim();
        // Sentence segmentation can split a person's middle initial from their surname.
        if (
          sentences.length &&
          /\b[A-Z][a-z]+ [A-Z]\.$/.test(sentences.at(-1)) &&
          /^[A-Z][a-z]/.test(sentence)
        )
          sentences[sentences.length - 1] += ' ' + sentence;
        else sentences.push(sentence);
      }
      const anchors = sentences.filter((s) => calendar.test(s));
      const dateAnchor = anchors.length === 1 ? anchors[0] : null;
      for (const [index, segment] of sentences.entries()) {
        const text = segment.replace(/\s+/g, ' ').trim();
        if (text.length < 35 || text.length > 680 || seen.has(text)) continue;
        seen.add(text);
        const words = new Set(tokens(text).map(stem));
        let score = 0;
        if (quantity && units.test(text)) score += 6;
        if (asksDate && /\b(?:1[5-9]\d\d|20\d\d)\b/.test(text)) score += 3;
        if (
          quantity &&
          /\b(?:after|from|shorten\w*|reduc\w*|increas\w*|chang\w*|alter\w*)\b/i.test(text)
        )
          score += 2;
        for (const k of keywords) if (words.has(k)) score++;
        for (const k of focus) if (words.has(k)) score += 3;
        if (asksDate && calendar.test(text) && words.has('open')) score += 9;
        if (asksDate && words.has('vehicle') && /\bnext day|day before|following day\b/i.test(text))
          score += 5;
        const anchor =
          asksDate && dateAnchor && sentences.indexOf(dateAnchor) < index && relativeDay.test(text)
            ? dateAnchor
            : null;
        if (openingDate) {
          const original = !/\b(?:anniversary|reopen\w*)\b/i.test(question);
          if (original && /\b(?:anniversary|again closed|reopened)\b/i.test(text)) continue;
          if (original && /\b(?:toll|retrofit|maintenance)\b/i.test(text) && !calendar.test(text))
            score -= 8;
          if (
            anchor &&
            ((focus.has('vehicle') && words.has('vehicle')) ||
              (focus.has('pedestrian') && words.has('pedestrian')))
          )
            score += 14;
          if (
            focus.has('vehicle') &&
            /\b(?:start|open\w*) of (?:vehicle|motor) traffic\b/i.test(text)
          )
            score += 8;
        }
        const context = [sentences[index - 1], text, sentences[index + 1]]
          .filter(Boolean)
          .join(' ');
        list.push({
          source,
          text:
            anchor === sentences[index - 1] && /^The day before\b/i.test(text)
              ? anchor + ' ' + text
              : text,
          anchor,
          context: context.length <= 950 ? context : text,
          score,
          order: list.length,
        });
      }
    }
    return list.sort((a, b) => b.score - a.score || a.order - b.order).slice(0, 8);
  });
  // When an exact event and its date occur together, unrelated dates from broad
  // search results are poor candidates for answering a narrow calendar question.
  const best = groups
    .map((group) => group[0])
    .filter(Boolean)
    .sort((a, b) => b.score - a.score)[0];
  const anchoredEvent = asksDate && best?.anchor && best.score >= 20;
  const floor = anchoredEvent ? best.score - 6 : -Infinity;
  const audience =
    anchoredEvent &&
    tokens(question)
      .map(stem)
      .find((w) => w === 'pedestrian' || w === 'vehicle');
  // Interleave sources so a long page cannot displace every independent result.
  const passages = [];
  let budget = 0;
  for (let i = 0; i < 8; i++)
    for (const group of groups) {
      const p = group[i];
      if (!p || p.score < floor || budget + p.text.length > 9200) continue;
      if (audience && p.source !== best.source && !tokens(p.text).map(stem).includes(audience))
        continue;
      passages.push({ ...p, id: passages.length + 1 });
      budget += p.text.length;
    }
  return passages;
}
