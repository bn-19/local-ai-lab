import path from 'node:path';
import { rm } from 'node:fs/promises';
import { accountId, legacyOwner, reserveConversation } from './personal-accounts.mjs';
import { state, save, project, device } from './actors.mjs';
import { ownedPath } from './tool-artifacts.mjs';
import { chatRecord } from './chat-settings.mjs';

let pending = Promise.resolve();
// Serialize app admissions, deletion and weight release. The Device actor still
// owns execution and holds its reservation throughout model work and cleanup.
export function workspaceChange(operation) {
  const result = pending.then(operation);
  pending = result.catch(() => {});
  return result;
}
// A stop can be waiting for the worker from inside a workspace mutation.
// Cancel a worker waiting to commit without waiting for that mutation to end.
export function workspaceJobChange(operation, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    workspaceChange(() => {
      signal.removeEventListener('abort', abort);
      signal.throwIfAborted();
      return operation();
    }).then(resolve, reject);
  });
}
export function personalDevice(snapshot, records) {
  const mine = (job) => job && records['job:' + job.id] && (job.accountId ?? legacyOwner) === accountId();
  return {
    queue: snapshot.queue.filter(mine),
    history: snapshot.history.filter(mine),
    active: mine(snapshot.active) ? snapshot.active : null,
    activeReport: mine(snapshot.activeReport) ? snapshot.activeReport : null,
  };
}
export async function storageContext() {
  const { projectSnapshots } = await import('./actors.mjs');
  const projects = await projectSnapshots();
  const snapshot = JSON.parse(await device.read());
  return { ownerId: accountId(), projects, device: snapshot };
}
export async function keepStorageReferences(records, sourceKeys, reactivate = false) {
  const { storageReferenceUpdates } = await import('./personal-storage.mjs');
  const updates = await storageReferenceUpdates({ ownerId: accountId(), records, sourceKeys, reactivate });
  for (const [key, value] of Object.entries(updates)) await save(key, value);
}
export async function forgetChat(id, input) {
  if (input.confirm !== true) throw Error('Confirm deletion of this conversation.');
  const records = await state();
  if (records['forgottenChat:' + id]) return { deleted: true };
  const task = chatRecord(records, id);
  // A background improvement run of this chat's model may be learning from
  // this chat. It is asked to stop now but deleting does not wait for it
  // (training can take a while to stop): the chat is marked forgotten below,
  // the run re-checks its sources before keeping anything, and the actor
  // refuses to promote a candidate whose source chat was forgotten.
  const { stopImprovementForChat } = await import('./improvement-runtime.mjs');
  await stopImprovementForChat(id, 'A chat it was learning from was deleted.', { wait: false }).catch(() => 0);
  let jobs = Object.entries(records).filter(([key, job]) => key.startsWith('job:') && job.taskId === id);
  // A waiting or running background summary is stopped and dropped with its chat.
  if (jobs.some(([, job]) => job.kind === 'chat-summary' && ['queued', 'running'].includes(job.status))) {
    const { stopBackgroundJobs } = await import('./jobs.mjs');
    await stopBackgroundJobs(job => job.taskId === id, 'The conversation was deleted.');
    const latest = await state();
    jobs = jobs.map(([key]) => [key, latest[key]]);
  }
  if (jobs.some(([, job]) => ['queued', 'running'].includes(job.status)))
    throw Error('Wait for this conversation’s job to finish.');
  await keepStorageReferences(records, ['task:' + id, ...jobs.map(([key]) => key)]);
  await device.forgetConversation(accountId(), id);
  if (task.recipeKind === 'image') {
    const dir = path.join('.local-lab', 'image-generation', 'pictures', id);
    try {
      await rm(await ownedPath(dir), { recursive: true });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  await project.forgetConversation(id);
  // Deleted by hand: nothing of it stays among the older chats kept in memory
  // either. Compacting (lib/memory-archive.mjs) deletes the chat after keeping
  // its good exchanges, so it leaves those in place.
  if (input.compacted !== true) await project.archiveChange(JSON.stringify({ action: 'forget-chat', chatId: id }));
  // Meaning-based recall vectors for this chat's text (lib/embeddings.mjs).
  const { deleteChatVectors } = await import('./embeddings.mjs');
  await deleteChatVectors(id);
  return { deleted: true };
}
export async function checkChatId(id) {
  if ((await state())['forgottenChat:' + id]) throw Error('This conversation was deleted. Start a new chat.');
  reserveConversation(id);
}
