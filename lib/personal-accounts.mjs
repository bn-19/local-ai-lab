import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { googleIdentityStore } from './google-accounts.mjs';

export const legacyOwner = 'analytics';
const scope = new AsyncLocalStorage();
export const accountId = () => scope.getStore() ?? legacyOwner;
export const withAccount = (id, work) => scope.run(id ?? legacyOwner, work);
const derive = promisify(scrypt);
const sessions = new Map();
const restoringAccounts = new Set();
const sessionLifetime = 12 * 60 * 60 * 1000;
let database;
export const googleIdentities = googleIdentityStore(db);

function db() {
  if (!database) {
    const dir = path.resolve('.local-lab/accounts');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, 'accounts.sqlite');
    database = new DatabaseSync(file);
    chmodSync(file, 0o600);
    database.exec('PRAGMA foreign_keys = ON');
    database.exec(`
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, login TEXT UNIQUE NOT NULL,
        salt TEXT NOT NULL, verifier TEXT NOT NULL, memory_allowed INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS account_returns (
        digest TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS account_recovery (
        owner TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, digest TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS account_navigation (
        owner TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, chat TEXT
      );
      CREATE TABLE IF NOT EXISTS workspace_restores (
        owner TEXT PRIMARY KEY, intent TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS conversation_ids (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL
      );
    `);
    const columns = database.prepare('PRAGMA table_info(accounts)').all();
    if (!columns.some(column => column.name === 'memory_allowed'))
      database.exec('ALTER TABLE accounts ADD COLUMN memory_allowed INTEGER NOT NULL DEFAULT 0');
    if (!columns.some(column => column.name === 'memory_revision'))
      database.exec('ALTER TABLE accounts ADD COLUMN memory_revision INTEGER NOT NULL DEFAULT 0');
  }
  return database;
}

export const ownerIds = () => [
  ...new Set([
    legacyOwner,
    ...db()
      .prepare('SELECT id FROM accounts')
      .all()
      .map((row) => row.id),
  ]),
];
const firstAccount = () => !db().prepare('SELECT 1 FROM accounts LIMIT 1').get();
const loginName = (name) => name.normalize('NFKC').trim().toLowerCase();
function credentials(name, password) {
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    name.trim().length > 64 ||
    /[\p{C}]/u.test(name) ||
    typeof password !== 'string' ||
    !password ||
    password.length > 256
  )
    throw Error('Enter your local account name and password.');
}
function publicAccount(id, name) {
  const row = db().prepare('SELECT memory_allowed FROM accounts WHERE id = ?').get(id);
  return row ? { id, name, memoryAllowed: Boolean(row.memory_allowed) } : null;
}
export function accountMemoryPolicy() {
  const id = scope.getStore();
  const row = id && db().prepare('SELECT memory_allowed, memory_revision FROM accounts WHERE id = ?').get(id);
  return { personal: Boolean(row), allowed: row ? Boolean(row.memory_allowed) : true, revision: row?.memory_revision ?? 0 };
}
export function setAccountMemory(token, allowed) {
  const current = session(token);
  if (!current) throw Object.assign(Error('Sign in to change account memory.'), { status: 401 });
  if (typeof allowed !== 'boolean') throw Error('Choose an account memory setting.');
  writeMemoryPolicy(db(), current.id, allowed);
  return publicAccount(current.id, current.name);
}
function writeMemoryPolicy(database, owner, allowed) {
  database.prepare('UPDATE accounts SET memory_allowed = ?, memory_revision = memory_revision + 1 WHERE id = ? AND memory_allowed <> ?')
    .run(Number(allowed), owner, Number(allowed));
}
function issue(id, name) {
  const token = randomBytes(32).toString('hex');
  const now = Date.now();
  for (const [key, value] of sessions) if (value.expires <= now) sessions.delete(key);
  sessions.set(token, { id, name, expires: now + sessionLifetime });
  return { token, account: publicAccount(id, name) };
}
function session(token) {
  const entry = sessions.get(token);
  if (!entry) return null;
  if (entry.expires <= Date.now()) {
    sessions.delete(token);
    return null;
  }
  return publicAccount(entry.id, entry.name);
}
export function accountStatus(token) {
  return { hasAccounts: !firstAccount(), account: session(token) };
}
export function requestOwner(token) {
  const account = session(token);
  if (account && restoringAccounts.has(account.id))
    throw Object.assign(Error('This workspace restore is finishing. Retry in a moment.'), { status: 409 });
  if (account) return account.id;
  if (!token && firstAccount()) return legacyOwner;
  throw Object.assign(Error('Sign in to your local account.'), { status: 401 });
}
export async function registerAccount({ name, password, adoptExisting = false, memoryAllowed = true }) {
  credentials(name, password);
  if (typeof memoryAllowed !== 'boolean') throw Error('Choose whether models may use your earlier messages.');
  if (password.length < 8) throw Error('Use at least eight characters for your local password.');
  const salt = randomBytes(16).toString('hex');
  const verifier = (await derive(password, salt, 64)).toString('hex');
  const first = firstAccount();
  if (first && adoptExisting !== true)
    throw Error('Confirm that your first account will keep the existing workspace on this Mac.');
  const id = first ? legacyOwner : randomUUID();
  const login = loginName(name);
  if (db().prepare('SELECT 1 FROM accounts WHERE login = ?').get(login))
    throw Error('That account name is already in use on this Mac.');
  // One synchronous transaction point after hashing, even for simultaneous first signups.
  db()
    .prepare('INSERT INTO accounts (id,name,login,salt,verifier,memory_allowed) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, name.trim(), login, salt, verifier, Number(memoryAllowed));
  return issue(id, name.trim());
}
export async function signIn({ name, password }) {
  credentials(name, password);
  const row = db().prepare('SELECT * FROM accounts WHERE login = ?').get(loginName(name));
  const actual = await derive(password, row?.salt ?? '00000000000000000000000000000000', 64);
  if (!row || !timingSafeEqual(actual, Buffer.from(row.verifier, 'hex')))
    throw Object.assign(Error('The account name or password did not match.'), { status: 401 });
  return issue(row.id, row.name);
}
export function signOut(token) {
  const current = session(token);
  if (current) db().prepare('DELETE FROM account_returns WHERE owner=?').run(current.id);
  sessions.delete(token);
}

export function revokeOtherAccountSessions(token) {
  const current = session(token);
  if (!current) throw Object.assign(Error('Sign in again.'), { status: 401 });
  db().prepare('DELETE FROM account_returns WHERE owner = ?').run(current.id);
  for (const [key, value] of sessions) if (key !== token && value.id === current.id) sessions.delete(key);
}

// The restore journal and global conversation reservations change together.
function transaction(work) {
  const database = db();
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = work(database);
    database.exec('COMMIT');
    return result;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}
export function pendingWorkspaceRestores() {
  const rows = db().prepare('SELECT owner, intent FROM workspace_restores').all();
  for (const row of rows) restoringAccounts.add(row.owner);
  return rows.map(row => ({ owner: row.owner, intent: JSON.parse(row.intent) }));
}
export function beginWorkspaceRestore(intent) {
  const owner = accountId();
  transaction(database => {
    const account = database.prepare('SELECT memory_allowed FROM accounts WHERE id = ?').get(owner);
    if (!account) throw Error('Sign in to restore a workspace.');
    database.prepare('INSERT INTO workspace_restores VALUES (?, ?)').run(owner, JSON.stringify(intent));
    const reserve = database.prepare('INSERT INTO conversation_ids VALUES (?, ?)');
    for (const id of intent.chats) reserve.run(id, owner);
  });
  restoringAccounts.add(owner);
}
export function finishWorkspaceRestore(intent, committed) {
  const owner = accountId();
  transaction(database => {
    const row = database.prepare('SELECT intent FROM workspace_restores WHERE owner = ?').get(owner);
    if (!row || JSON.parse(row.intent).ticket !== intent.ticket) throw Error('Workspace restore reservation changed.');
    if (committed) writeMemoryPolicy(database, owner, intent.memoryAllowed);
    else {
      const release = database.prepare('DELETE FROM conversation_ids WHERE id = ? AND owner = ?');
      for (const id of intent.chats) release.run(id, owner);
    }
    database.prepare('DELETE FROM workspace_restores WHERE owner = ?').run(owner);
  });
  restoringAccounts.delete(owner);
}

// Old picture and dataset paths use globally unique task IDs. Keep that invariant
// even for callers that choose a conversation UUID themselves.
export function reserveConversation(id) {
  const owner = accountId();
  db().prepare('INSERT OR IGNORE INTO conversation_ids VALUES (?, ?)').run(id, owner);
  if (db().prepare('SELECT owner FROM conversation_ids WHERE id = ?').get(id).owner !== owner)
    throw Error('This conversation ID is unavailable.');
}

// This is a server-only capability. HTTP callers must authenticate through a route.
export function issueLinkedAccountSession(id) {
  const row = db().prepare('SELECT id,name FROM accounts WHERE id = ?').get(id);
  if (!row) throw Object.assign(Error('Account unavailable.'), { status: 401 });
  return issue(row.id, row.name);
}
const secretDigest = (value) => createHash('sha256').update(value).digest('hex');
function requireAccount(token) {
  const account = session(token);
  if (!account) throw Object.assign(Error('Sign in to your account.'), { status: 401 });
  return account;
}
export function rememberAccount(token) {
  const account = requireAccount(token),
    credential = randomBytes(32).toString('hex');
  db()
    .prepare('INSERT INTO account_returns VALUES(?,?,?)')
    .run(secretDigest(credential), account.id, Date.now() + 90 * 24 * 60 * 60 * 1000);
  return { credential };
}
export function resumeAccount(credential) {
  if (typeof credential !== 'string' || !/^[a-f0-9]{64}$/.test(credential))
    throw Object.assign(Error('Sign in again.'), { status: 401 });
  const row = db()
    .prepare('SELECT owner FROM account_returns WHERE digest=? AND expires>?')
    .get(secretDigest(credential), Date.now());
  if (!row) throw Object.assign(Error('Sign in again.'), { status: 401 });
  return issueLinkedAccountSession(row.owner);
}
export function forgetAccountReturn(token) {
  const account = requireAccount(token);
  db().prepare('DELETE FROM account_returns WHERE owner=?').run(account.id);
}
export async function createRecovery(token, password) {
  const account = requireAccount(token);
  await verifyAccountPassword(account.id, password);
  requireAccount(token);
  const recoveryCode = randomBytes(24).toString('hex');
  db()
    .prepare('INSERT OR REPLACE INTO account_recovery VALUES(?,?)')
    .run(account.id, secretDigest(recoveryCode));
  return { recoveryCode };
}
export async function recoverAccount({ name, recoveryCode, password }) {
  credentials(name, password);
  if (password.length < 8 || typeof recoveryCode !== 'string' || !/^[a-f0-9]{48}$/.test(recoveryCode))
    throw Error('Enter your recovery code and a password of at least eight characters.');
  const salt = randomBytes(16).toString('hex'),
    verifier = (await derive(password, salt, 64)).toString('hex');
  const row = db()
    .prepare(
      'SELECT a.id,a.name FROM accounts a JOIN account_recovery r ON a.id=r.owner WHERE a.login=? AND r.digest=?',
    )
    .get(loginName(name), secretDigest(recoveryCode));
  if (!row) throw Object.assign(Error('Account or recovery code did not match.'), { status: 401 });
  db().exec('BEGIN IMMEDIATE');
  try {
    db().prepare('DELETE FROM account_recovery WHERE owner=?').run(row.id);
    db().prepare('DELETE FROM account_returns WHERE owner=?').run(row.id);
    db().prepare('UPDATE accounts SET salt=?,verifier=? WHERE id=?').run(salt, verifier, row.id);
    db().exec('COMMIT');
  } catch (error) {
    db().exec('ROLLBACK');
    throw error;
  }
  for (const [key, value] of sessions) if (value.id === row.id) sessions.delete(key);
  return issue(row.id, row.name);
}
export function lastAccountChat(token, chat) {
  const account = requireAccount(token);
  if (chat !== undefined)
    db().prepare('INSERT OR REPLACE INTO account_navigation VALUES(?,?)').run(account.id, chat);
  return {
    chatId: db().prepare('SELECT chat FROM account_navigation WHERE owner=?').get(account.id)?.chat ?? null,
  };
}

export async function verifyAccountPassword(id, password) {
  if (typeof password !== 'string' || password.length > 256)
    throw Object.assign(Error('Enter your password.'), { status: 401 });
  const row = db().prepare('SELECT salt,verifier FROM accounts WHERE id=?').get(id);
  const actual = await derive(password, row?.salt ?? '00000000000000000000000000000000', 64);
  if (!row || !timingSafeEqual(actual, Buffer.from(row.verifier, 'hex')))
    throw Object.assign(Error('Password did not match.'), { status: 401 });
}

export function removeAccountIdentity(token) {
  const account = requireAccount(token);
  const store = db();
  store.exec('BEGIN IMMEDIATE');
  try {
    store.prepare('DELETE FROM conversation_ids WHERE owner=?').run(account.id);
    store.prepare('DELETE FROM accounts WHERE id=?').run(account.id);
    store.exec('COMMIT');
  } catch (error) { store.exec('ROLLBACK'); throw error; }
  for (const [key, value] of sessions) if (value.id === account.id) sessions.delete(key);
}
