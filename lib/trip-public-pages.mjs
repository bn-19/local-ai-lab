import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const agent = 'LocalLabTravel/1.0 (https://github.com/bn-19/local-ai-lab)';
export function publicWebURL(value) {
  try {
    const u = new URL(value);
    if (
      !['https:', 'http:'].includes(u.protocol) ||
      u.username ||
      u.password ||
      u.port ||
      !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname) ||
      isIP(u.hostname) ||
      u.hostname.endsWith('.local') ||
      u.href.length > 1500
    )
      return null;
    u.protocol = 'https:';
    u.hash = '';
    return u;
  } catch {
    return null;
  }
}
function globalAddress(ip) {
  const [a, b, c] = ip.split('.').map(Number);
  return (
    isIP(ip) === 4 &&
    a > 0 &&
    a < 224 &&
    ![10, 127].includes(a) &&
    !(a === 100 && b >= 64 && b <= 127) &&
    !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b <= 31) &&
    !(a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) &&
    !(a === 203 && b === 0 && c === 113)
  );
}
// Resolve and pin the public IPv4 peer for each TLS request, including redirects.
export async function publicPage(input, signal) {
  let url = publicWebURL(input);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(8500)]);
  for (let i = 0; url && i < 5; i++) {
    deadline.throwIfAborted();
    const ips = await lookup(url.hostname, { family: 4, all: true });
    if (!ips.length || ips.some((r) => !globalAddress(r.address)))
      throw Error('Unavailable public address.');
    const response = await new Promise((resolve, reject) => {
      const req = https.get(
        url,
        {
          agent: false,
          signal: deadline,
          family: 4,
          lookup: (_host, opts, cb) =>
            opts.all ? cb(null, [ips[0]]) : cb(null, ips[0].address, 4),
          headers: { 'User-Agent': agent, Accept: 'text/html,application/xhtml+xml' },
        },
        resolve,
      );
      req.on('error', reject);
    });
    if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
      const location = response.headers.location;
      response.destroy();
      url = location ? publicWebURL(new URL(location, url).href) : null;
      continue;
    }
    if (
      response.statusCode !== 200 ||
      !/(?:text\/html|application\/xhtml)/i.test(response.headers['content-type'] || '')
    ) {
      response.destroy();
      throw Error('Publisher page unavailable.');
    }
    let size = 0;
    const chunks = [];
    for await (const part of response) {
      size += part.length;
      if (size > 3_000_000) throw Error('Publisher page too large.');
      chunks.push(part);
    }
    const html = Buffer.concat(chunks).toString('utf8');
    return { url: url.href, html, text: plainText(html) };
  }
  throw Error('Publisher redirect unavailable.');
}
export function plainText(html) {
  return html
    .replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(
      /&(?:amp|nbsp|quot|apos|rsquo|ndash|mdash|#39|#8217|#8211);/gi,
      (s) =>
        ({
          '&amp;': '&',
          '&quot;': '"',
          '&apos;': "'",
          '&#39;': "'",
          '&rsquo;': "'",
          '&#8217;': "'",
          '&ndash;': '–',
          '&#8211;': '–',
          '&mdash;': '—',
        })[s] || ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
}
export async function tripJSON(base, params, signal) {
  const url = new URL(base);
  url.search = new URLSearchParams(params);
  const r = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(13000)]),
    redirect: 'error',
    headers: { 'User-Agent': agent, Accept: 'application/json' },
  });
  if (!r.ok) {
    await r.body?.cancel();
    throw Error('Travel source returned ' + r.status);
  }
  const chunks = [];
  let size = 0;
  for await (const part of r.body) {
    size += part.length;
    if (size > 5_000_000) throw Error('Travel source exceeded its reading limit.');
    chunks.push(part);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
