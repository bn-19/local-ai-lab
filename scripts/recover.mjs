import { readFile } from 'node:fs/promises';
import { device, state, save } from '../lib/actors.mjs';
import { legacyOwner, withAccount } from '../lib/personal-accounts.mjs';
import { processGroupExists } from '../lib/process-groups.mjs';
import { runtimePorts } from '../lib/runtime-ports.mjs';
import { bootChanged, bootSession } from '../lib/boot-session.mjs';

const old = JSON.parse(await readFile('.local-lab/executor.json', 'utf8'));
if (!Number.isInteger(old?.pid) || old.pid < 2 || typeof old.executor !== 'string' || !old.executor)
  throw Error('Invalid local executor record; the Device reservation was preserved.');
const boot = await bootSession(), rebooted = bootChanged(old.boot, boot);
let stopped = rebooted;
if (!stopped) {
  try { process.kill(old.pid, 0); } catch (error) { if (error.code === 'ESRCH') stopped = true; else throw error; }
}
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
  const processes = active.processes ?? null;
  if (processes !== null) {
    if (typeof processes !== 'object' || Array.isArray(processes)) throw Error('Invalid Device process record.');
    if (!rebooted && Object.values(processes).some(pid => pid === null || processGroupExists(pid)))
      throw Error('Local process cleanup could not be confirmed; the Device reservation was preserved.');
  } else if (!rebooted && ['finetune','tool-build','tool-run','trend-plan','conversation-turn','model-check','chat-setup','profile-adapt'].includes(active.kind)) {
    let verified = false;
    for (const file of ['.local-lab/finetune-active.json', '.local-lab/training-runtime-active.json']) {
      let marker;
      try {
        marker = JSON.parse(await readFile(file, 'utf8'));
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw Error('Could not read the legacy process marker; the Device reservation was preserved.', {cause:error});
      }
      if (marker?.jobId !== active.id || processGroupExists(marker.pid))
        throw Error('Legacy process cleanup could not be confirmed; the Device reservation was preserved.');
      verified = true;
    }
    if (!verified) throw Error('Legacy process cleanup could not be confirmed without a process marker; the Device reservation was preserved.');
  }

  const owner = active.accountId ?? legacyOwner;
  const result = await withAccount(owner, async () => {
    const job = (await state())['job:' + active.id];
    if (active.kind === 'profile-adapt' && (!job || job.id !== active.id || job.kind !== active.kind || !active.payload?.profileId ||
        (job.accountId ?? legacyOwner) !== owner || job.payload?.profileId !== active.payload?.profileId))
      throw Error('The interrupted profile update could not be found in its owning account.');
    if (job && ((job.attempt && job.attempt !== active.attempt) ||
                (job.executor && job.executor !== active.executor)))
      throw Error('The saved job belongs to another executor attempt.');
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
  // The Device checks both the reservation and process snapshot atomically.
  // Legacy shared marker paths are never mutated by recovery.
  await device.finish(active.attempt, JSON.stringify(result), JSON.stringify({executor:old.executor, processes}));
}
console.log('Model reservation checked. Restart Ollama, then the backend; interrupted jobs require an explicit retry.');
