const stop = new Set(
  'a an and are as at be been by can could did do does earlier for from had has have help how i if in into is it its me my of on or our please previous previously reply respond should that the their them there they this to was we were what when where which who will with would you your'.split(' '),
);

const unspacedScript = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });

export function contextTerms(text) {
  const normalized = text.normalize('NFKC').toLowerCase();
  const words = unspacedScript.test(normalized)
    ? Array.from(segmenter.segment(normalized)).filter(part => part.isWordLike).map(part => part.segment)
    : normalized.match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(words.filter(word => (word.length > 1 || unspacedScript.test(word)) && !stop.has(word)).map(word =>
    word.length > 4 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word));
}

// Keep offsets into the exact string supplied by the caller. Adjacent passages
// overlap so a detail on a boundary can still be read with its surrounding text.
export function contextPassages(source, query) {
  const parts = [];
  for (let start = 0; start < source.length; start += 240) {
    const slice = source.slice(start, start + 280);
    const text = slice.trim();
    if (!text) continue;
    const words = contextTerms(text);
    if (query) {
      for (const word of words) if (!query.has(word)) words.delete(word);
      // One fallback is enough to pair an answer with its question. Keep only
      // passages that could rank after it, even for long pasted documents.
      if (parts.length && !words.size) continue;
    }
    parts.push({ text, offset: start + slice.indexOf(text), words });
  }
  return parts;
}

export function termWeights(query, documents) {
  const weights = new Map();
  for (const term of query) {
    const count = documents.filter(parts => parts.some(part => part.words.has(term))).length;
    if (count) weights.set(term, Math.log(1 + (documents.length - count + 0.5) / (count + 0.5)));
  }
  return weights;
}

export function bestPassage(parts, weights) {
  let best;
  for (const part of parts) {
    let score = 0;
    for (const [term, weight] of weights) if (part.words.has(term)) score += weight;
    if (!best || score > best.score) best = { text: part.text, offset: part.offset, score };
  }
  return best;
}
