import { readFile, unlink } from 'node:fs/promises';
import { device, state, save } from '../lib/actors.mjs';
import { legacyOwner, withAccount } from '../lib/personal-accounts.mjs';
import { processGroupExists } from '../lib/process-groups.mjs';
import { runtimePorts } from '../lib/runtime-ports.mjs';

const old = JSON.parse(await readFile('.local-lab/executor.json', 'utf8'));
if (!Number.isInteger(old?.pid) || old.pid < 2 || typeof old.executor !== 'string' || !old.executor)
  throw Error('Invalid local executor record; the Device reservation was preserved.');
let stopped = false;
try { process.kill(old.pid, 0); } catch (error) { if (error.code === 'ESRCH') stopped = true; else throw error; }
if (!stopped) throw new Error('Previous backend is still alive. Stop only its own terminal/process first.');
try {
  await fetch('http://127.0.0.1:' + runtimePorts().ollama + '/api/version', {signal: AbortSignal.timeout(2000)});
  throw new Error('Project Ollama listener is still running. Stop it before reconciling an interrupted job.');
} catch (error) {
  if (error.cause?.code !== 'ECONNREFUSED') throw error;
}

const { active } = JSON.parse(await device.read());
if (active) {
  if (active.executor !== old.executor) throw new Error('Active attempt belongs to another executor; refusing recovery.');
  const deadMarkers = [];
  for (const file of ['.local-lab/finetune-active.json', '.local-lab/training-runtime-active.json']) {
    let marker;
    try {
      marker = JSON.parse(await readFile(file, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw Error('Could not read the local process marker; the Device reservation was preserved.', {cause:error});
    }
    if (marker?.jobId !== active.id || processGroupExists(marker.pid))
      throw Error('Local process cleanup could not be confirmed; the Device reservation was preserved.');
    deadMarkers.push(file);
  }

  const owner = active.accountId ?? legacyOwner;
  const result = await withAccount(owner, async () => {
    const job = (await state())['job:' + active.id];
    if (active.kind === 'profile-adapt' && (!job || job.id !== active.id || job.kind !== active.kind || !active.payload?.profileId ||
        (job.accountId ?? legacyOwner) !== owner || job.payload?.profileId !== active.payload?.profileId))
      throw Error('The interrupted profile update could not be found in its owning account.');
    if (!job || ['queued', 'running'].includes(job.status)) {
      const status = 'interrupted';
      const stage = 'Interrupted; safe to retry as a new job';
      const error = 'Previous backend and local model processes stopped before explicit recovery.';
      if (job) {
        const finishedAt = Date.now();
        const events = [...(job.events ?? []), {at:finishedAt, actor:'System', phase:job.kind, status, summary:stage}].slice(-200);
        await save('job:' + job.id, {...job, status, stage, error, finishedAt, events});
      }
      return { status, error };
    }
    if (!['ready', 'failed', 'cancelled', 'interrupted'].includes(job.status))
      throw Error('The active job has an unknown status; the Device reservation was preserved.');
    return { status:job.status, error:job.error };
  });
  for (const file of deadMarkers) {
    try { await unlink(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  // Release only the recovered attempt. Startup separately reconciles any report.
  await device.finish(active.attempt, JSON.stringify(result));
}
console.log('Model reservation checked. Restart Ollama, then the backend; interrupted jobs require an explicit retry.');
