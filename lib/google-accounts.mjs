import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { promisify } from 'node:util';

const tokenEndpoint = 'https://oauth2.googleapis.com/token';
let googleKeys;
const secret = () => randomBytes(32).toString('base64url');
const lifetime = 5 * 60 * 1000;
const problem = (message, status = 400) => Object.assign(new Error(message), { status });

export function desktopClient(value) {
  return typeof value === 'string' && /^[0-9]+(?:-[a-zA-Z0-9-]+)?\.apps\.googleusercontent\.com$/.test(value) ? value : '';
}

export function googleIdentityStore(database) {
  function db() {
    const store = database();
    store.exec(`CREATE TABLE IF NOT EXISTS google_identities(
      account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      subject TEXT UNIQUE NOT NULL
    )`);
    return store;
  }
  return {
    any: () => Boolean(db().prepare('SELECT 1 FROM google_identities LIMIT 1').get()),
    linked: id => Boolean(db().prepare('SELECT 1 FROM google_identities WHERE account_id = ?').get(id)),
    owner: sub => db().prepare('SELECT account_id FROM google_identities WHERE subject = ?').get(sub)?.account_id,
    link(id, sub) {
      const store = db();
      const existing = store.prepare('SELECT account_id, subject FROM google_identities WHERE account_id = ? OR subject = ?').all(id, sub);
      if (existing.some(row => row.account_id !== id || row.subject !== sub))
        throw problem('This Google account or local profile already has a different link.', 409);
      if (!existing.length) store.prepare('INSERT INTO google_identities(account_id,subject) VALUES(?, ?)').run(id, sub);
    },
    unlink: id => db().prepare('DELETE FROM google_identities WHERE account_id = ?').run(id),
  };
}

export async function verifiedGoogleSubject(idToken, clientId, nonce, keySet) {
  if (typeof idToken !== 'string' || idToken.length > 16384) throw Error('Invalid ID token.');
  const { jwtVerify, createRemoteJWKSet } = await import('./vendor/google-jose.mjs');
  if (!keySet) {
    googleKeys ??= createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'), { timeoutDuration: 8000 });
    keySet = googleKeys;
  }
  const { payload } = await jwtVerify(idToken, keySet, {
    algorithms: ['RS256'], issuer: ['https://accounts.google.com', 'accounts.google.com'],
    audience: clientId, requiredClaims: ['exp', 'iat', 'sub', 'nonce'], maxTokenAge: '10 min', clockTolerance: 5,
  });
  if (payload.nonce !== nonce || (payload.azp !== undefined && payload.azp !== clientId) ||
      (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== clientId) ||
      typeof payload.sub !== 'string' || !/^[\x21-\x7e]{1,255}$/.test(payload.sub))
    throw Error('Invalid Google identity.');
  return payload.sub;
}

export async function exchangeGoogleCode({ code, verifier, redirectUri, clientId, nonce }, { fetcher = fetch, keySet } = {}) {
  const response = await fetcher(tokenEndpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
    body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, code,
      code_verifier: verifier, redirect_uri: redirectUri }),
  });
  if (!response.ok) throw Error('Google could not complete the code exchange.');
  return verifiedGoogleSubject((await response.json()).id_token, clientId, nonce, keySet);
}

const openBrowser = url => promisify(execFile)('/usr/bin/open', [url], { timeout: 5000 });

// The browser receives OAuth state. Only the initiating app receives the separate
// completion handle that can redeem a verified subject for a local session.
export function googleSignIn({ clientId, accounts, open = openBrowser, exchange = exchangeGoogleCode, now = Date.now }) {
  clientId = desktopClient(clientId);
  const flows = new Map();
  function forget(id) {
    const flow = flows.get(id);
    if (!flow) return;
    flows.delete(id);
    clearTimeout(flow.timer);
    flow.server.close();
    flow.server.closeIdleConnections();
  }
  function authorized(token) {
    const account = accounts.current(token);
    if (!account) throw problem('Sign in to your local account first.', 401);
    return account;
  }
  function cancelRevoked() {
    for (const [id, flow] of flows) {
      if (now() >= flow.expires || (flow.owner && accounts.current(flow.token)?.id !== flow.owner)) forget(id);
    }
  }
  function currentFlow(id, token) {
    const flow = flows.get(id);
    if (!flow || flow.token !== token || now() >= flow.expires) throw problem('This sign-in has ended. Start again.', 410);
    if (flow.owner && authorized(token).id !== flow.owner) throw problem('Sign in to the original account.', 401);
    return flow;
  }
  async function start({ intent, password }, token) {
    if (!clientId) throw problem('Google sign-in is unavailable in this build.', 503);
    cancelRevoked();
    if (!['link', 'sign-in'].includes(intent)) throw problem('Choose a Google sign-in action.');
    let owner;
    if (intent === 'link') {
      owner = authorized(token).id;
      await accounts.checkPassword(owner, password);
      if (authorized(token).id !== owner) throw problem('Sign in to the original account.', 401);
    } else if (token || !accounts.links.any()) {
      throw problem('Sign in locally and link Google in Account & storage first.');
    }
    if (flows.size >= 4) throw problem('Finish or cancel an open Google sign-in first.', 429);
    const id = secret(), state = secret(), nonce = secret(), verifier = secret();
    const flow = { owner, token, expires: now() + lifetime, phase: 'waiting' };
    const server = createServer((req, res) => {
      const reply = (status, body) => {
        res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'", 'Connection': 'close' });
        res.end(body);
      };
      let url;
      try { url = new URL(req.url, flow.redirectUri); } catch { return reply(400, 'Invalid callback.'); }
      if (req.method !== 'GET' || req.headers.host !== flow.host || url.origin !== 'http://' + flow.host ||
          url.pathname !== '/' || url.searchParams.get('state') !== state || flows.get(id) !== flow ||
          flow.phase !== 'waiting' || now() >= flow.expires) return reply(400, 'This sign-in callback is unavailable.');
      const code = url.searchParams.get('code');
      if (url.searchParams.has('error') || !code || code.length > 4096) {
        flow.error = 'Google sign-in was cancelled or declined.';
        flow.phase = 'done';
      } else {
        flow.phase = 'verifying';
        void Promise.resolve().then(() => exchange({ code, verifier, clientId, redirectUri: flow.redirectUri, nonce }))
          .then(sub => { flow.subject = sub; }, () => { flow.error = 'Google could not verify this sign-in. Check your connection and try again.'; })
          .finally(() => { flow.phase = 'done'; });
      }
      reply(200, 'Return to Local Lab to finish. You may close this browser tab.');
      server.close();
    });
    flow.server = server;
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    server.unref();
    flow.host = '127.0.0.1:' + server.address().port;
    flow.redirectUri = 'http://' + flow.host + '/';
    flows.set(id, flow);
    flow.timer = setTimeout(() => forget(id), lifetime).unref();
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({ client_id: clientId, response_type: 'code', redirect_uri: flow.redirectUri,
      scope: 'openid', prompt: 'select_account', state, nonce, code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url') }).toString();
    try { await open(url.href); } catch { forget(id); throw problem('Could not open the default browser. Try again.'); }
    return { id };
  }
  return {
    available: Boolean(clientId),
    status(token) {
      const account = accounts.current(token);
      return { linked: Boolean(account && accounts.links.linked(account.id)), canSignIn: Boolean(clientId && accounts.links.any()) };
    },
    start,
    finish({ id }, token) {
      const flow = currentFlow(id, token);
      if (flow.phase !== 'done') return { pending: true };
      forget(id);
      if (flow.error || !flow.subject) throw problem(flow.error || 'Google sign-in failed.');
      if (flow.owner) { accounts.links.link(flow.owner, flow.subject); return { linked: true }; }
      const owner = accounts.links.owner(flow.subject);
      if (!owner) throw problem('This Google account is not linked on this Mac. Sign in locally to link it.', 401);
      return accounts.issue(owner);
    },
    cancel({ id }, token) { currentFlow(id, token); forget(id); return { cancelled: true }; },
    async unlink({ password }, token) {
      const owner = authorized(token).id;
      await accounts.checkPassword(owner, password);
      if (authorized(token).id !== owner) throw problem('Sign in to the original account.', 401);
      accounts.revokeOthers(token);
      accounts.links.unlink(owner);
      for (const [id, flow] of flows) if (flow.owner === owner) forget(id);
      return { linked: false };
    },
    cancelRevoked,
    close() { for (const id of flows.keys()) forget(id); },
  };
}
