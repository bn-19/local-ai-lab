import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, open, readdir, rm, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { state, project, device } from './actors.mjs';
import { accountId, accountMemoryPolicy, beginWorkspaceRestore, finishWorkspaceRestore,
  pendingWorkspaceRestores, withAccount } from './personal-accounts.mjs';
import { dropRestoredDataset, hasDatasetTable, profile } from './data.mjs';
import { storageReferenceUpdates, validTrainingRunId } from './personal-storage.mjs';
import { ownedPath } from './tool-artifacts.mjs';
import { privateDirectory } from './verified-download.mjs';
import { fileChunks, openWorkspace, sealWorkspace } from './workspace-archive.mjs';
import { memoryKey, supportsMemory } from './chat-memory-scope.mjs';
import { checkedArchiveScope } from '../web/src/archive-scope.js';
import { adapterRef, workspaceExportRecords, filePath, sharedModels, workspaceRecords } from './workspace-records.mjs';

function requireAccount() {
  const policy = accountMemoryPolicy();
  if (!policy.personal) throw Object.assign(Error('Sign in to save or open a workspace archive.'), { status: 401 });
  return policy;
}
async function requireIdle(records, exporting = false) {
  const owner = accountId();
  const relevant = job => job && (job.accountId ?? 'analytics') === owner && !(exporting && job.kind === 'model-check');
  const pending = job => job.status === 'queued' || job.status === 'running';
  const busy = () => Error('Finish or cancel this account’s jobs before transferring its workspace.');
  if (Object.entries(records).some(([key, job]) => key.startsWith('job:') && relevant(job) && pending(job))) throw busy();
  // A delivered reply can precede release of its Device slot by a few milliseconds.
  // Wait only for known finished work. New user mutations are serialized by the API.
  for (let attempt = 0; attempt < 5; attempt++) {
    const snapshot = JSON.parse(await device.read());
    if (snapshot.queue.some(relevant)) throw busy();
    const active = [snapshot.active, snapshot.activeReport].filter(relevant);
    if (!active.length) return;
    if (active.some(job => !['ready', 'cancelled', 'interrupted', 'failed'].includes(records['job:' + job.id]?.status))) throw busy();
    if (attempt < 4) await delay(50);
  }
  throw busy();
}
function checkFile(key, file, expected) {
  if ((expected.size != null && file.size !== expected.size) || (file.hash && expected.hash && file.hash !== expected.hash))
    throw Error('File differs from its saved workspace record: ' + key);
}
function checkFiles(plan, files, released) {
  for (const key of files.keys()) if (!plan.assets.has(key)) throw Error('Unreferenced file in workspace archive.');
  for (const [key, expected] of plan.assets) {
    const [kind,id] = key.split(':'), adapter = kind === 'weight' || kind === 'config';
    const bytes = files.get(key);
    if (adapter && released.has('adapter:' + id)) {
      if (bytes) throw Error('Released adapter unexpectedly contains weights.');
    } else if (bytes) checkFile(key, bytes, expected);
    else if (expected.required || (adapter && files.has((kind === 'weight' ? 'config:' : 'weight:') + id)))
      throw Error('Workspace file is missing: ' + key);
  }
}
function sourceStorage(source, plan) {
  const storage = {};
  for (const id of [...sharedModels.keys(), 'runtime:sd15-3b0426f', ...Array.from(plan.runs, run => 'adapter:' + run)]) {
    const key = id.startsWith('adapter:') ? adapterRef(id.slice(8)) : id;
    const ref = source['storageRef:' + key];
    if (ref?.ownerId === accountId() && typeof ref.active === 'boolean') storage[id] = ref.active;
    else if (plan.modelKeys.has(id) || id.startsWith('adapter:')) storage[id] = true;
  }
  return storage;
}
async function sourceFile(key, expected) {
  try {
    const target = await ownedPath(filePath(key)), info = await lstat(target);
    if (!info.isFile() || info.nlink !== 1) throw Error('Expected a private regular file: ' + key);
    return { size: info.size, hash: expected.hash, async *read() {
      const handle = await open(await ownedPath(target), constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const opened = await handle.stat();
        if (opened.dev !== info.dev || opened.ino !== info.ino || opened.size !== info.size ||
            opened.nlink !== 1 || opened.ctimeMs !== info.ctimeMs) throw Error('Workspace file changed during export. Retry.');
        yield* fileChunks(handle, info.size);
        if ((await handle.stat()).ctimeMs !== opened.ctimeMs) throw Error('Workspace file changed during export. Retry.');
      } finally { await handle.close(); }
    } };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (expected.required) throw Error('Cannot save this archive. The original workspace file is missing: ' + key);
  }
}
export async function workspaceArchiveScope() {
  requireAccount();
  return { exclusions: workspaceExportRecords(await state(), accountId()).exclusions };
}

function approvedScope(exclusions, approved) {
  if (JSON.stringify(exclusions) !== JSON.stringify(checkedArchiveScope(approved)))
    throw Object.assign(Error('Workspace archive scope changed. Review and confirm the exclusions before exporting.'), { status: 409 });
}

export async function exportWorkspace(passphrase, approved = []) {
  const policy = requireAccount();
  approvedScope((await workspaceArchiveScope()).exclusions, approved);
  // Background summaries and improvement runs stop for an export; they run again later.
  const { stopBackgroundJobs } = await import('./jobs.mjs');
  await stopBackgroundJobs(() => true, 'Paused while your workspace was saved.');
  const source = await state();
  await requireIdle(source, true);
  const { records, exclusions } = workspaceExportRecords(source, accountId());
  approvedScope(exclusions, approved);
  const withoutAdapters = exclusions.includes('adapters');
  let plan = workspaceRecords(records, { withoutAdapters });
  // A deleted legacy chat can leave an owned adapter reference with no surviving job.
  // Match directory names to that account's stored hashes before opening any file.
  const detached = new Set(Object.entries(source).filter(([key, ref]) =>
    !withoutAdapters && key.startsWith('storageRef:adapter:') && ref.ownerId === accountId() && ref.active).map(([,ref]) => ref.artifactId));
  for (const run of plan.runs) detached.delete(adapterRef(run));
  if (detached.size) {
    let names = [];
    try { names = await readdir(await ownedPath('.local-lab/finetune')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const found = [];
    for (const name of names) if (validTrainingRunId(name) && detached.delete(adapterRef(name))) {
      records['trainingRun:' + name] = { kind: 'adapter-run', id: name };
      found.push(name);
    }
    if (detached.size) throw Error('An adapter saved by this account is missing from model storage.');
    plan = workspaceRecords(records);
    for (const run of found) for (const kind of ['weight','config']) plan.assets.get(kind + ':' + run).required = true;
  }
  const storage = sourceStorage(source, plan);
  const released = new Set(Object.keys(storage).filter(key => !storage[key]));
  const files = new Map();
  for (const [key, expected] of plan.assets) {
    const [kind,id] = key.split(':');
    if (['config','weight'].includes(kind) && released.has('adapter:' + id)) continue;
    const file = await sourceFile(key, expected);
    if (file) files.set(key, file);
  }
  checkFiles(plan, files, released);
  const models = Object.keys(storage).filter(key => sharedModels.has(key)).map(key => sharedModels.get(key));
  return sealWorkspace({ records: plan.records, ...(exclusions.length ? { exclusions } : {}), memoryAllowed: policy.allowed, storage, models }, files, passphrase);
}

const stageDir = ticket => path.join('.local-lab/workspace-restore', ticket);
async function existing(file) {
  try { return await lstat(await ownedPath(file)); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
async function removeEmpty(directory) {
  try { await rmdir(await ownedPath(directory)); }
  catch (error) { if (!['ENOENT','ENOTEMPTY','EEXIST'].includes(error.code)) throw error; }
}
async function settle(intent, committed) {
  const dir = stageDir(intent.ticket);
  if (!committed) {
    for (const [i, key] of intent.files.entries()) {
      const target = filePath(key), staged = await existing(path.join(dir, String(i))), live = await existing(target);
      // Only remove the hard link created by this transaction, including after a crash.
      if (staged && live && staged.dev === live.dev && staged.ino === live.ino) {
        if (key.startsWith('csv:')) await dropRestoredDataset(key.slice(4));
        await unlink(target);
      }
      if (key.startsWith('weight:') || key.startsWith('config:')) {
        await removeEmpty(path.dirname(target));
        await removeEmpty(path.dirname(path.dirname(target)));
      } else if (key.startsWith('picture:')) await removeEmpty(path.dirname(target));
    }
  }
  if (await existing(dir)) await rm(dir, { recursive: true });
  finishWorkspaceRestore(intent, committed);
}
async function recover(intent) {
  const outcome = await project.workspaceRestore('abort', intent.ticket, intent.receipt, '');
  await settle(intent, outcome === 'committed');
  return outcome;
}
let checkJournal = true;
export async function recoverWorkspaceRestores() {
  if (!checkJournal) return;
  for (const { owner, intent } of pendingWorkspaceRestores()) await withAccount(owner, () => recover(intent));
  checkJournal = false;
}

export async function restoreWorkspace(archive, passphrase) {
  const policy = requireAccount();
  const opened = await openWorkspace(archive, passphrase);
  try { return await importRecords(opened, policy); }
  finally { await opened.plain.close(); }
}
async function stageFile(plain, entry, destination) {
  const target = await open(destination, 'wx', 0o600), hash = createHash('sha256');
  try {
    for await (const chunk of fileChunks(plain, entry.size, entry.offset)) {
      hash.update(chunk);
      await target.writeFile(chunk);
    }
    if (hash.digest('hex') !== entry.hash) throw Error('Workspace file integrity check failed.');
    await target.sync();
  } finally { await target.close(); }
}
async function importRecords({ manifest, files, receipt, plain }, policy) {
  if (typeof manifest.memoryAllowed !== 'boolean' || !manifest.storage || Array.isArray(manifest.storage) ||
      typeof manifest.storage !== 'object' || !Array.isArray(manifest.models)) throw Error('Invalid workspace settings.');
  const exclusions = checkedArchiveScope(manifest.exclusions === undefined ? [] : manifest.exclusions);
  const current = await state();
  if (current['workspaceImport:' + receipt]) return { alreadyImported: true, memoryAllowed: policy.allowed };
  await requireIdle(current);
  const ids = new Map();
  function map(id) {
    if (!ids.has(id)) ids.set(id, randomUUID());
    return ids.get(id);
  }
  const plan = workspaceRecords(manifest.records, { map, importing: true, owner: accountId(), withoutAdapters: exclusions.includes('adapters') });
  const released = new Set();
  for (const [id, active] of Object.entries(manifest.storage)) {
    if (typeof active !== 'boolean' || !(sharedModels.has(id) || id === 'runtime:sd15-3b0426f' ||
        (id.startsWith('adapter:') && plan.runs.has(id.slice(8))))) throw Error('Invalid workspace storage reference.');
    if (!active) released.add(id);
  }
  checkFiles(plan, files, released);
  const models = Object.keys(manifest.storage).filter(id => sharedModels.has(id)).map(id => sharedModels.get(id));
  // Download locations come only from this build's reviewed identities.
  if (models.length !== manifest.models.length || !models.every(local => manifest.models.some(saved =>
    saved?.runtime === local.runtime && saved.id === local.id && saved.digest === local.digest && saved.revision === local.revision)))
    throw Error('This archive requires a different base model catalog.');
  const records = plan.records;
  if (exclusions.length) {
    // A partial restore must not override stricter consent already saved for
    // the same exact ordinary scope in the destination.
    for (const [key, record] of Object.entries(records)) {
      if (!key.startsWith('modelMemory:') || !current[key]) continue;
      const saved = current[key];
      records[key] = { ...record, enabled: record.enabled && saved.enabled !== false,
        includeEarlierChats: record.includeEarlierChats === true && saved.includeEarlierChats === true };
    }
    for (const [key, chat] of Object.entries(records)) {
      if (!key.startsWith('task:') || chat.kind !== 'conversation' || chat.personalChat ||
          chat.useModelMemory === false || !supportsMemory(chat) || chat.prepared?.binding?.adapter) continue;
      const scope = memoryKey(chat, null);
      // A destination's legacy opt-in cannot widen an imported chat whose
      // source never opted in to that earlier-chat scope.
      if (!records[scope] && current[scope]?.includeEarlierChats === true) {
        records[key] = { ...chat, useModelMemory: false, turns: chat.turns.map(turn => ({ ...turn, privateTurn: true })) };
      }
    }
  }
  const refs = storageReferenceUpdates({ ownerId: accountId(), records });
  const priorRefs = storageReferenceUpdates({ ownerId: accountId(), records: current });
  for (const [id, active] of Object.entries(manifest.storage)) {
    const artifactId = id.startsWith('adapter:') ? adapterRef(map(id.slice(8))) : id;
    const key = 'storageRef:' + artifactId;
    refs[key] = { version: 1, artifactId, ownerId: accountId(), active, sources: refs[key]?.sources ?? [], updatedAt: Date.now() };
  }
  for (const [key, ref] of Object.entries(refs)) {
    const prior = current[key] ?? priorRefs[key];
    if (prior) {
      ref.active ||= prior.active;
      ref.sources = [...new Set([...(prior.sources ?? []), ...ref.sources])];
    }
  }
  Object.assign(records, refs);
  const keys = [...files.keys()];
  const memoryAllowed = manifest.memoryAllowed && (!exclusions.length || policy.allowed);
  const intent = { ticket: randomUUID(), receipt, memoryAllowed,
    chats: Object.entries(records).filter(([key, record]) => key.startsWith('task:') && record.kind === 'conversation').map(([,record]) => record.id),
    files: keys.map(key => key.split(':').map((part, i) => i ? map(part) : part).join(':')) };
  for (const key of intent.files) {
    if (await existing(filePath(key)) || (key.startsWith('csv:') && await hasDatasetTable(key.slice(4))))
      throw Error('Destination file already exists. Retry the restore.');
  }
  beginWorkspaceRestore(intent);
  checkJournal = true;
  try {
    await project.workspaceRestore('begin', intent.ticket, receipt, '');
    const dir = await privateDirectory(stageDir(intent.ticket));
    for (const [i, key] of keys.entries()) {
      const target = filePath(intent.files[i]), stage = path.join(dir, String(i));
      await stageFile(plain, files.get(key), stage);
      await privateDirectory(path.dirname(target));
      await link(stage, target);
      if (key.startsWith('csv:')) {
        const id = intent.files[i].slice(4), saved = records['dataset:' + id];
        const imported = await profile(id, saved.name, { textOnly: saved.columns.every(c => c.type === 'VARCHAR') });
        if (saved.rows !== imported.rows || JSON.stringify(saved.columns) !== JSON.stringify(imported.columns))
          throw Error('The attached CSV no longer matches its saved schema: ' + saved.name);
      }
    }
    await project.workspaceRestore('commit', intent.ticket, receipt, JSON.stringify(records));
  } catch (error) {
    if (await recover(intent) !== 'committed') throw error;
    return { alreadyImported: true, memoryAllowed: intent.memoryAllowed };
  }
  await settle(intent, true);
  return { chats: intent.chats.length, files: keys.length, adapters: keys.filter(key => key.startsWith('weight:')).length,
    models, exclusions, releasedAdapters: [...released].filter(id => id.startsWith('adapter:')).length, memoryAllowed: intent.memoryAllowed };
}
