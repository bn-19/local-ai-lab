import { inflateSync, deflateSync, crc32 } from 'node:zlib';

export const model = Object.freeze({
  id: 'Stable Diffusion 1.5',
  runtime: 'stable-diffusion.cpp',
  revision: '9cfd069101959ca3828bf9c04a4419870832b74f',
  repository: 'Comfy-Org/stable-diffusion-1.5',
  precision: 'FP16',
  license: 'CreativeML Open RAIL-M',
});
export const weights = {
  url: `https://huggingface.co/${model.repository}/resolve/${model.revision}/v1-5-pruned-emaonly-fp16.safetensors`,
  sizeBytes: 2132696762,
  sha256: 'e9476a13728cd75d8279f6ec8bad753a66a1957ca375a1464dc63b37db6e3916',
};
export const engine = {
  url: 'https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1147-3b0426f/sd-master-3b0426f-bin-Darwin-macOS-26.7.2-arm64.zip',
  sizeBytes: 39939687,
  sha256: 'f354db28227615974edec21cf64df336f0312a11279fe7574f23c9d622afe226',
};
export const executables = {
  'sd-cli': 'a6f735165b7d76d60177e61d3add609ae9e1f88a1df42bd621a83c535253a5c1',
  'libstable-diffusion.dylib': 'aa1beab1e68a9f1b399772e82c6a572e7195e485e1c108041efe1ba402b661ff',
};
export const recipe = 'sd15-image-chat-v2';
const color =
  /\b(red|blue|green|yellow|orange|purple|pink|teal|turquoise|white|black|gold|silver|brown|gray|grey|violet)\b/gi;
const escapeRx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function plain(s) {
  return s
    .replace(/[<>\[\]{}\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!?]+$/, '');
}
const exclusions = {
  'people':'people, person, human figure', 'text':'text, letters, captions',
  'logos':'logos, brand marks', 'watermarks':'watermark', 'borders':'frame, border',
  'cars':'cars, vehicles', 'animals':'animals', 'clouds':'clouds',
};
// Only stand-alone, unambiguously negative clauses. A scoped instruction
// like "no text on the bench" or quoted typography is not rewritten.
export function splitImageExclusions(prompt) {
 if(/["“”]/.test(prompt))return {text:prompt,omit:[]};
 const omit=[];
 const text=prompt.replace(/(^|[,.!;]\s*)\b(?:no|without)\s+(people|text|logos|watermarks|borders|cars|animals|clouds)(?=\s*(?:[,.!;]|$))/gi,(_,separator,key)=>{
   omit.push(exclusions[key.toLowerCase()]);return separator;
 }).replace(/(?:[,.!;]\s*){2,}/g,', ').replace(/^[\s,.!;]+|[\s,.!;]+$/g,'');
 return {text:text||prompt,omit:[...new Set(omit)]};
}

export function wantsWhiteBackdrop(prompt) {
  return /\b(?:plain|clean|pure|solid|seamless)\s+white\s+(?:back(?:ground|drop))\b/i.test(prompt);
}

export function snowScene(request) {
  return (
    /\b(?:snowy|snow-covered|cover(?:ed)? .{0,35}in snow|winter wonderland|snow blanket)\b/i.test(
      request,
    ) && !/\b(?:remove|without|no more|less|melt|stop)\b/i.test(request)
  );
}
export function imagePrompt(request, previous) {
  const clean = plain(request);
  if (!clean) throw Error('Describe the picture you want.');
  if (!previous && /^(?:(?:please|can you|could you)\s+)*(?:paint|sketch|draw)\s+/i.test(clean)) {
    const base = clean.replace(
      /^(?:(?:please|can you|could you)\s+)*(?:paint|sketch|draw)\s+/i,
      '',
    );
    if (/\b(?:watercolou?r|painting|drawing|illustration|sketch)\b/i.test(base)) return base;
    return (
      (/\bpaint\b/i.test(clean.slice(0, 20))
        ? 'A painting of '
        : /\bsketch\b/i.test(clean.slice(0, 20))
          ? 'A sketch of '
          : 'An illustration of ') + base
    );
  }
  if (!previous)
    return (
      clean
        .replace(
          /^(?:(?:please|could you|can you)\s+)*(?:illustrate|generate|create|make|render|show me)\s+(?:(?:me\s+)?(?:an?\s+)?(?:picture|image)\s+of\s+)?/i,
          '',
        )
        .trim() || clean
    );
  // Keep the scene description as well as conditioning the diffusion pass on the last pixels.
  const change =
    clean
      .split(/[,;.\s]+(?:but\s+)?(?:keep|leave everything else|without changing)\b/i)[0]
      .trim() || clean;
  const palette = change.match(/\b(?:colou?r\s+)?from\s+(\w+)\s+to\s+(\w+)\b/i);
  if (palette && /^change (?:the )?colou?r from\b/i.test(change)) {
    const subject = new RegExp('\\b' + escapeRx(palette[1]) + '\\b', 'gi');
    if (previous.match(subject)) return previous.replace(subject, () => palette[2]);
  }
  // A change of season or time describes the existing subject. Preserve the
  // primary subject and medium at the start of the new conditioning text.
  const light = /\b(?:night(?:time)?|dusk|sunset|dawn|sunrise)\b/i.exec(change)?.[0];
  const snow = snowScene(change);
  if (snow || light) {
    const clauses = previous
      .split(/\s*,\s*/)
      .filter(
        (c) => !(light && /^(?:daytime|midday sun|noon sunlight|morning light|at noon)$/i.test(c)),
      );
    const condition = [
      snow
        ? 'snow-covered winter landscape, thick fresh white snow on outdoor surfaces, cool winter colors'
        : '',
      light ? 'at ' + light : '',
      change.replace(/^(?:please\s+)?(?:make (?:it|the scene)|turn it into|add)\s+/i, ''),
    ]
      .filter(Boolean)
      .join(', ');
    return [clauses[0], condition, ...clauses.slice(1)].join(', ').slice(0, 1800);
  }
  const swap =
    change.match(/\breplace (.+?) with (.+)$/i) ||
    change.match(/\b(?:change|switch|turn) (.+?) (?:to|into) (.+)$/i);
  if (swap) {
    const old = plain(swap[1]).replace(/^(?:the|a|an) /i, '');
    const found = new RegExp('\\b' + escapeRx(old) + '\\b', 'i');
    if (found.test(previous) && !/^(it|this|that)$/i.test(old) && !plain(swap[2]).match(color))
      return previous.replace(found, () => plain(swap[2]).replace(/^(?:the|a|an) /i, ''));
  }
  const before = [...previous.matchAll(color)],
    after = [...change.matchAll(color)];
  if (after.length && /\b(?:make|turn|recolou?r|change|switch|instead)\b/i.test(change)) {
    const target = after.at(-1)[0];
    const old = after.length > 1 ? after[0][0] : null;
    const named = before.filter((hit) => {
      const noun = previous
        .slice(hit.index + hit[0].length)
        .match(/^\s+([a-z]+(?:\s+[a-z]+)?)/i)?.[1];
      return noun
        ?.split(' ')
        .some((w) => new RegExp('\\b' + escapeRx(w) + '\\b', 'i').test(change));
    });
    const candidates = old
      ? before.filter((c) => c[0].toLowerCase() === old.toLowerCase())
      : named.length
        ? named
        : before.filter((c) => c[0].toLowerCase() !== target.toLowerCase());
    if (candidates.length === 1) {
      const { index, 0: word } = candidates[0];
      const updated = previous.slice(0, index) + target + previous.slice(index + word.length);
      if (!/\b(?:also|and (?:add|make|change|remove|replace))\b/i.test(change)) return updated;
    }
  }
  return (
    change.replace(/^(?:please\s+)?(?:make (?:it|the scene)|add|give it|turn it into)\s+/i, '') +
    ', ' +
    previous
  ).slice(0, 1800);
}

// sd-cli emits 8-bit RGB/RGBA PNGs. Decode only the exact dimensions of this recipe.
function decodePixels(bytes) {
  if (
    bytes.length < 40 ||
    bytes.length > 4 * 1024 * 1024 ||
    !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    throw Error('The generator returned an invalid PNG.');
  const width = bytes.readUInt32BE(16),
    height = bytes.readUInt32BE(20),
    channels = { 2: 3, 6: 4 }[bytes[25]];
  if (width !== 512 || height !== 512 || bytes[24] !== 8 || !channels || bytes[28] !== 0)
    throw Error('The generator returned unexpected image dimensions or format.');
  const chunks = [];
  let end = false;
  for (let i = 8; i + 12 <= bytes.length;) {
    const n = bytes.readUInt32BE(i),
      type = bytes.toString('ascii', i + 4, i + 8);
    if (i + n + 12 > bytes.length) throw Error('The PNG was truncated.');
    if (type === 'IDAT') chunks.push(bytes.subarray(i + 8, i + n + 8));
    if (type === 'IEND') {
      end = true;
      break;
    }
    i += n + 12;
  }
  if (!end) throw Error('The PNG was incomplete.');
  const stride = width * channels,
    raw = inflateSync(Buffer.concat(chunks), { maxOutputLength: (stride + 1) * height });
  if (raw.length !== (stride + 1) * height) throw Error('Incomplete PNG pixels.');
  let prior = Buffer.alloc(stride),
    row = Buffer.alloc(stride);
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1),
      filter = raw[start];
    if (filter > 4) throw Error('Unsupported PNG filter.');
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? row[x - channels] : 0,
        b = prior[x],
        c = x >= channels ? prior[x - channels] : 0;
      const p = a + b - c,
        pa = Math.abs(p - a),
        pb = Math.abs(p - b),
        pc = Math.abs(p - c);
      const d =
        filter === 0
          ? 0
          : filter === 1
            ? a
            : filter === 2
              ? b
              : filter === 3
                ? Math.floor((a + b) / 2)
                : pa <= pb && pa <= pc
                  ? a
                  : pb <= pc
                    ? b
                    : c;
      row[x] = raw[start + x + 1] + d;
    }
    row.copy(pixels, y * stride);
    [row, prior] = [prior, row];
  }
  return { width, height, channels, pixels };
}
export function imageMetrics(bytes) {
  const { width, height, channels, pixels } = decodePixels(bytes);
  let sum = 0,
    squares = 0,
    red = 0,
    blue = 0,
    lightForeground = 0,
    brightBorder = 0,
    borderPixels = 0;
  const layout = Array(64).fill(0);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * channels,
        r = pixels[i],
        g = pixels[i + 1],
        b = pixels[i + 2],
        l = (r * 3 + g * 6 + b) / 10;
      if (y >= height / 2 && l > 180 && Math.max(r, g, b) - Math.min(r, g, b) < 45)
        lightForeground++;
      if (y < height / 3 && (x < width / 5 || x >= (width * 4) / 5)) {
        borderPixels++;
        if (Math.min(r, g, b) >= 211 && Math.max(r, g, b) - Math.min(r, g, b) < 36) brightBorder++;
      }
      sum += l;
      squares += l * l;
      if (r > g + 28 && r > b + 32 && (r - Math.min(g, b)) / Math.max(1, r) > 0.32) red++;
      if (b > r + 28 && b > g + 12 && (b - Math.min(r, g)) / Math.max(1, b) > 0.32) blue++;
      layout[(y >> 6) * 8 + (x >> 6)] += l / 4096;
    }
  }
  const count = width * height;
  return {
    width,
    height,
    contrast: Math.sqrt(squares / count - (sum / count) ** 2),
    red: red / count,
    blue: blue / count,
    lightForeground: lightForeground / (count / 2),
    brightBorder: brightBorder / borderPixels,
    layout,
  };
}

// For an unambiguous named hue change, guide the diffusion model with the previous
// pixels in the requested palette. Neutral pixels, shadows and framing carry through.
const hues = {
  red: 0,
  orange: 30,
  yellow: 55,
  gold: 46,
  green: 122,
  teal: 175,
  turquoise: 176,
  blue: 222,
  purple: 275,
  violet: 265,
  pink: 329,
  brown: 25,
};
function encodePixels(pixels, width, height, channels) {
  const chunk = (type, data) => {
    const name = Buffer.from(type),
      block = Buffer.alloc(data.length + 12);
    block.writeUInt32BE(data.length);
    name.copy(block, 4);
    data.copy(block, 8);
    block.writeUInt32BE(crc32(data, crc32(name)), 8 + data.length);
    return block;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = channels === 4 ? 6 : 2;
  const stride = width * channels,
    raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++)
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
// Condition an explicitly white studio backdrop from contiguous neutral edge pixels.
export function whiteBackdropGuide(bytes) {
  const { pixels, width, height, channels } = decodePixels(bytes);
  const visited = new Uint8Array(width * height),
    queue = new Int32Array(width * height);
  let read = 0,
    length = 0;
  function visit(p) {
    if (visited[p]) return;
    visited[p] = 1;
    const i = p * channels,
      r = pixels[i],
      g = pixels[i + 1],
      b = pixels[i + 2];
    if (Math.min(r, g, b) < 65 || Math.max(r, g, b) - Math.min(r, g, b) > 26) return;
    queue[length++] = p;
  }
  for (let x = 0; x < width; x++) visit(x);
  for (let y = 1; y < height / 3; y++) {
    visit(y * width);
    visit((y + 1) * width - 1);
  }
  while (read < length) {
    const p = queue[read++],
      x = p % width,
      i = p * channels;
    for (let c = 0; c < 3; c++) pixels[i + c] = Math.round(222 + pixels[i + c] * 0.12);
    if (x > 0) visit(p - 1);
    if (x + 1 < width) visit(p + 1);
    if (p >= width) visit(p - width);
    if (p + width < visited.length) visit(p + width);
  }
  return length > width * height * 0.04 ? encodePixels(pixels, width, height, channels) : null;
}
export function guideRecolor(bytes, previous, prompt, request) {
  if (!/\b(?:make|change|turn|recolou?r|switch|instead|replace)\b/i.test(request)) return null;
  const words = (s) =>
    new Set((s.toLowerCase().match(color) || []).filter((c) => Object.hasOwn(hues, c)));
  const old = words(previous),
    now = words(prompt);
  const removed = [...old].filter((c) => !now.has(c)),
    requested = [...words(request)].filter((c) => now.has(c));
  if (removed.length !== 1 || requested.length !== 1 || removed[0] === requested[0]) return null;
  const from = hues[removed[0]],
    to = hues[requested[0]],
    { width, height, channels, pixels } = decodePixels(bytes);
  // Red ceramic and brown wood can share the same dominant RGB channel.
  const radius = removed[0] === 'red' ? 17 : 32;
  let changed = 0;
  for (let i = 0; i < pixels.length; i += channels) {
    const r = pixels[i],
      g = pixels[i + 1],
      b = pixels[i + 2];
    const max = Math.max(r, g, b),
      min = Math.min(r, g, b),
      span = max - min;
    if (span < 20 || span / max < 0.28) continue;
    const hue =
      (360 +
        (max === r ? (g - b) / span : max === g ? (b - r) / span + 2 : (r - g) / span + 4) * 60) %
      360;
    const distance = Math.abs(((hue - from + 540) % 360) - 180);
    if (distance >= radius) continue;
    const alpha = Math.min(1, (radius - distance) / 8, (span - 20) / 22);
    const h = ((hue + to - from + 360) % 360) / 60,
      X = span * (1 - Math.abs((h % 2) - 1));
    const rgb = [
      [span, X, 0],
      [X, span, 0],
      [0, span, X],
      [0, X, span],
      [X, 0, span],
      [span, 0, X],
    ][Math.floor(h)];
    for (let k = 0; k < 3; k++)
      pixels[i + k] = Math.round((1 - alpha) * pixels[i + k] + alpha * (rgb[k] + min));
    changed += alpha;
  }
  return changed > width * height * 0.012 ? encodePixels(pixels, width, height, channels) : null;
}

// Gate prominent, explicitly colored subjects. A small accessory or background color
// is allowed to occupy arbitrarily little of the frame.
export function subjectColor(prompt) {
  const m = prompt.match(
    /\b(?:a|an|one|single)\s+(?:(?:single|small|large|bright|vivid|glossy|solid|matte|little)\s+){0,3}(red|orange|yellow|green|teal|turquoise|blue|purple|violet|pink)\s+([a-z][a-z -]{0,45})/i,
  );
  if (!m) return null;
  const noun = m[2]
    .split(/\s+(?:on|in|with|beside|against|under|and|at|by)\b/i)[0]
    .trim()
    .split(/\s+/)
    .slice(0, 3)
    .join(' ');
  if (!noun || /\b(?:background|backdrop|accent|stripe|trim|edge|detail)\b/i.test(noun))
    return null;
  return { color: m[1].toLowerCase(), phrase: m[1] + ' ' + noun };
}
export function hueCoverage(bytes, word) {
  const center = hues[word],
    { width, height, channels, pixels } = decodePixels(bytes);
  let count = 0;
  for (let i = 0; i < pixels.length; i += channels) {
    const r = pixels[i],
      g = pixels[i + 1],
      b = pixels[i + 2],
      v = Math.max(r, g, b),
      span = v - Math.min(r, g, b);
    if (v < 65 || span < 28 || span / v < 0.38) continue;
    const h =
      (360 + (v === r ? (g - b) / span : v === g ? (b - r) / span + 2 : (r - g) / span + 4) * 60) %
      360;
    if (Math.abs(((h - center + 540) % 360) - 180) < (word === 'yellow' ? 13 : 26)) count++;
  }
  return count / (width * height);
}
