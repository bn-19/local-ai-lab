import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { desktopClient, exchangeGoogleCode, googleIdentityStore, googleSignIn, verifiedGoogleSubject } from '../lib/google-accounts.mjs';

const client = '123456-test.apps.googleusercontent.com';
const issuer = 'https://accounts.google.com';
const rsa = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const { privateKey, publicKey } = rsa();
async function idToken(nonce, overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const parts = encode({ alg: 'RS256', kid: 'fixture' }) + '.' +
    encode({ iss: issuer, aud: client, sub: 'google-sub-test', nonce, iat: now, exp: now + 300, ...overrides });
  return parts + '.' + sign('RSA-SHA256', Buffer.from(parts), privateKey).toString('base64url');
}

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  db.exec("PRAGMA foreign_keys = ON; CREATE TABLE accounts(id TEXT PRIMARY KEY); INSERT INTO accounts VALUES('a'), ('b');");
  const sessions = new Map([['session-a', { id: 'a' }], ['session-b', { id: 'b' }]]);
  const links = googleIdentityStore(() => db);
  let browser, clock = Date.now(), calls = 0;
  const service = googleSignIn({ clientId: client, accounts: { links, current: key => sessions.get(key),
    async checkPassword(id, password) { if (password !== 'synthetic-' + id) throw Error('Incorrect password'); },
    issue(id) { return { account: { id }, token: 'test-result' }; },
    revokeOthers(current) { for (const [key, row] of sessions) if (key !== current && row.id === sessions.get(current)?.id) sessions.delete(key); } },
    open: url => { browser = new URL(url); }, now: () => clock,
    exchange: request => exchangeGoogleCode(request, { keySet: publicKey, fetcher: async (endpoint, options) => {
      calls++;
      assert.equal(endpoint, 'https://oauth2.googleapis.com/token');
      assert.equal(options.body.get('grant_type'), 'authorization_code');
      assert.equal(options.body.get('client_id'), client);
      assert.equal(options.body.get('code'), 'test-code');
      assert.equal(options.body.get('redirect_uri'), browser.searchParams.get('redirect_uri'));
      assert.equal(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'), browser.searchParams.get('code_challenge'));
      return Response.json({ id_token: await idToken(browser.searchParams.get('nonce')) });
    } }),
  });
  t.after(() => { service.close(); db.close(); });
  async function callback(params) {
    const redirect = new URL(browser.searchParams.get('redirect_uri'));
    redirect.search = new URLSearchParams({ state: browser.searchParams.get('state'), ...params });
    return fetch(redirect, { redirect: 'error' });
  }
  async function finish(handle, key) {
    for (let attempt = 0; attempt < 80; attempt++) {
      const result = service.finish(handle, key);
      if (!result.pending) return result;
      await new Promise(r => setTimeout(r, 10));
    }
    assert.fail('Google sign-in did not finish.');
  }
  return { service, sessions, links, db, callback, finish, advance() { clock += 301000; }, opens: () => browser, calls: () => calls };
}

test('Google ID token must match the nonce, signing authority, client and validity period', async () => {
  assert.equal(await verifiedGoogleSubject(await idToken('nonce'), client, 'nonce', publicKey), 'google-sub-test');
  for (const claims of [{ nonce: 'elsewhere' }, { aud: 'another' }, { iss: 'other' }, { exp: 1 },
    { sub: '' }, { azp: 'another' }, { aud: [client, 'another'] }])
    await assert.rejects(() => idToken('nonce', claims).then(token => verifiedGoogleSubject(token, client, 'nonce', publicKey)));
  const other = rsa();
  await assert.rejects(() => idToken('nonce').then(token => verifiedGoogleSubject(token, client, 'nonce', other.publicKey)));
  assert.equal(desktopClient(''), '');
  assert.equal(desktopClient('https://example.test'), '');
});

test('external browser link and subsequent sign-in preserve the local owner across restart, then unlink', async t => {
  const f = fixture(t);
  await assert.rejects(f.service.start({ intent: 'link', password: 'incorrect' }, 'session-a'));
  assert.equal(f.opens(), undefined);
  const link = await f.service.start({ intent: 'link', password: 'synthetic-a' }, 'session-a');
  const url = f.opens();
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(url.searchParams.get('scope'), 'openid');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.href.includes(link.id), false);
  assert.deepEqual(f.service.finish(link, 'session-a'), { pending: true });
  assert.throws(() => f.service.finish(link, 'session-b'));
  assert.equal((await f.callback({ state: 'incorrect', code: 'test-code' })).status, 400);
  assert.equal((await f.callback({ code: 'test-code' })).status, 200);
  assert.deepEqual(await f.finish(link, 'session-a'), { linked: true });
  assert.throws(() => f.service.finish(link, 'session-a'));
  assert.deepEqual(f.service.status('session-a'), { linked: true, canSignIn: true });
  assert.equal(f.service.status('session-b').linked, false);
  assert.throws(() => f.links.link('b', 'google-sub-test'));
  f.sessions.delete('session-a');
  f.service.close();
  const reopened = googleIdentityStore(() => f.db);
  assert.equal(reopened.owner('google-sub-test'), 'a');
  const signin = await f.service.start({ intent: 'sign-in' });
  await f.callback({ code: 'test-code' });
  assert.deepEqual(await f.finish(signin), { account: { id: 'a' }, token: 'test-result' });
  f.sessions.set('new-a', { id: 'a' });
  f.sessions.set('another-a', { id: 'a' });
  assert.deepEqual(await f.service.unlink({ password: 'synthetic-a' }, 'new-a'), { linked: false });
  assert.equal(f.sessions.has('another-a'), false);
  assert.equal(f.sessions.has('session-b'), true);
  assert.equal(f.service.status().canSignIn, false);
  assert.equal(f.calls(), 2);
});

test('cancelled, expired and signed-out links leave the destination unchanged', async t => {
  const f = fixture(t);
  const start = () => f.service.start({ intent: 'link', password: 'synthetic-a' }, 'session-a');
  let link = await start();
  await f.callback({ error: 'access_denied' });
  await assert.rejects(() => f.finish(link, 'session-a'), /cancelled/);
  link = await start();
  assert.deepEqual(f.service.cancel(link, 'session-a'), { cancelled: true });
  assert.throws(() => f.service.finish(link, 'session-a'));
  link = await start(); f.advance();
  assert.throws(() => f.service.finish(link, 'session-a'), /ended/);
  link = await start(); await f.callback({ code: 'test-code' }); f.sessions.delete('session-a');
  assert.throws(() => f.service.finish(link, 'session-a'), /Sign in/);
  f.service.cancelRevoked();
  assert.throws(() => f.service.finish(link, 'session-a'), /ended/);
  assert.equal(f.links.any(), false);
  f.links.link('b', 'test-deleted-sub');
  f.db.prepare('DELETE FROM accounts WHERE id = ?').run('b');
  assert.equal(f.links.any(), false);
});

test('real account store preserves Google owner on restart and revokes remembered credentials on unlink', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'local-lab-google-profile-'));
  const accountModule = new URL('../lib/personal-accounts.mjs', import.meta.url).href;
  const run = async (body, args = []) => JSON.parse((await promisify(execFile)(process.execPath,
    ['--input-type=module', '-e', 'import * as a from ' + JSON.stringify(accountModule) + ';\n' + body, ...args], { cwd: directory })).stdout);
  try {
    const saved = await run(`
      const first = await a.registerAccount({name:'River',password:'test-password-a',adoptExisting:true});
      const second = await a.registerAccount({name:'Casey',password:'test-password-b'});
      await a.verifyAccountPassword(first.account.id, 'test-password-a');
      a.googleIdentities.link(first.account.id, 'sample-subject');
      console.log(JSON.stringify([first.account.id, second.account.id]));
    `);
    const state = await run(`
      const owner = a.googleIdentities.owner('sample-subject');
      const google = a.issueLinkedAccountSession(owner);
      const other = await a.signIn({name:'River',password:'test-password-a'});
      const neighbor = await a.signIn({name:'Casey',password:'test-password-b'});
      const remembered = a.rememberAccount(google.token);
      a.revokeOtherAccountSessions(other.token);
      a.googleIdentities.unlink(owner);
      let resumed; try { resumed = a.resumeAccount(remembered.credential); } catch { resumed = false; }
      console.log(JSON.stringify([owner, a.accountStatus(google.token).account, a.accountStatus(other.token).account.id,
        a.accountStatus(neighbor.token).account.id, a.googleIdentities.any(), resumed]));
    `);
    assert.deepEqual(state, [saved[0], null, saved[0], saved[1], false, false]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
