import {accountId, ownerIds, reserveConversation, withAccount} from './personal-accounts.mjs';
import {runConversation} from './conversations.mjs';
import {liveReplyPublisher} from './reply-stream.mjs';
import {interpretTrend,runTrendCalculation} from './trend-tasks.mjs';
import {requireApproval, reviewedManifest, installBlobs, freshApproval} from './model-download.mjs';
import {buildTool,runTool,calculateTool} from './reusable-tools.mjs';
import {answerDocument} from './document-answer.mjs';
import {selectedTaskModel,checkInstall} from './model-selection.mjs';
import { documentSchema } from './documents.mjs';
import path from 'node:path';
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { project, device, state, save } from "./actors.mjs";
import {
  verifyModel,
  generate as generateModel,
  planSchema,
  prompts,
  validatePlan,
  MODEL,
} from "./model.mjs";
import { dashboard, validateDefinition } from "./data.mjs";
import { connectRelay, requestWork, completed, relayStatus } from "./relay.mjs";
import { dispatchQueuedJob } from './job-routing.mjs';
import { withDeviceProcesses } from './device-processes.mjs';
import { bootChanged, bootSession } from './boot-session.mjs';
const executor = randomUUID();
// Older installations may still have pending jobs for workflows that were removed.
const retiredJobs = new Set(["agentloop", "vision", "report", "finetune", "evalcase", "optimize"]);
const modelWorker = {slot:'active', current:null, abort:null, tick:null};
const reportWorker = {slot:'activeReport', current:null, abort:null, tick:null};
let timer, improvementTimer, improvementPass = null, reportPending = false, stopping = false;

function startTick(worker) {
  if (stopping || worker.tick || (worker === reportWorker && !reportPending)) return;
  if (worker === reportWorker) reportPending = false;
  worker.tick = tick(worker).catch(error => {
    if (worker === reportWorker) reportPending = true;
    console.error('Worker:',error.message);
  }).finally(() => { worker.tick = null; });
}
export async function getJob(id) {
  return (await state())["job:" + id];
}
async function putJob(job) {
  const old=await getJob(job.id);
  const events=old?.events??[];
  if(!old||old.stage!==job.stage||old.status!==job.status)job.events=[...events,{at:Date.now(),actor:'System',phase:job.kind,status:job.status,summary:job.stage??job.status}].slice(-200);
  else job.events=events;
  await save("job:" + job.id, job);
  return job;
}
export async function enqueue(
  kind,
  taskId,
  payload = {},
  useRelay = false,
  delay = 0,
) {
  // Foreground requests stop background learning; cleanup retains the sole
  // Device reservation until the training process group is confirmed gone.
  if (kind === 'conversation-turn' && modelWorker.current?.kind === 'profile-adapt') {
    await device.cancel(modelWorker.current.id);
    modelWorker.abort?.abort(Error('Stopped background adaptation for a foreground reply. Explicit retry required.'));
  }
  // A rolling summary yields to a reply (or to examples the person is waiting
  // for); it is queued again after a later reply.
  if (['conversation-turn', 'draft-examples'].includes(kind) && modelWorker.current?.kind === 'chat-summary') {
    await device.cancel(modelWorker.current.id);
    modelWorker.abort?.abort(Error('Stopped a background chat summary for a reply.'));
  }
  // Background improvement is the lowest priority: anything else stops a
  // running run at its next safe point, and interactive work also cancels
  // runs that are still waiting. The scheduler tries again when idle.
  if (kind !== 'model-improve' && !reportSlotJob({ kind, payload })) await preemptImprovement(kind);
  const job = newQueuedJob(kind, taskId, payload, useRelay, delay);
  await putJob(job);
  return retainAndDispatch(job);
}
function newQueuedJob(kind, taskId, payload, useRelay = false, delay = 0) {
  const now = Date.now();
  return {
    id: randomUUID(),
    accountId: accountId(),
    kind,
    taskId,
    payload,
    status: 'queued',
    stage: useRelay && relayStatus.enabled ? 'Waiting for optional Relay delivery' : 'Queued locally',
    createdAt: now,
    notBefore: now + delay,
    viaRelay: Boolean(useRelay && relayStatus.enabled),
    transport: useRelay && relayStatus.enabled ? 'relay' : 'local-durable',
  };
}
async function retainAndDispatch(job) {
  const { kind, taskId } = job;
  // Persist this account’s interest even when the model was already installed
  // by a different account. A later chat deletion must not drop this reference.
  if (kind !== 'model-check') {
    const { keepStorageReferences } = await import('./account-workspace.mjs');
    const records = await state(), sourceKey = taskId ? 'task:' + taskId : 'job:' + job.id;
    if (records[sourceKey]) await keepStorageReferences(records, [sourceKey], true);
  }
  return dispatch(job);
}
export async function enqueueWelcomeInstall({ modelId, digest, byteLimit }, retryJobId) {
  if (retryJobId !== undefined) {
    const { queue, active } = JSON.parse(await device.read());
    if ([active, ...queue].some(item => item?.id === retryJobId))
      throw Error('Wait for the previous download to stop before trying again.');
  }
  const approval = { recommendationId:randomUUID(), model:modelId, digest, byteLimit };
  const job = newQueuedJob('install', null, { approval, welcomeSetup:true,
    ...(retryJobId !== undefined ? { welcomeRetryOf:retryJobId } : {}) });
  const receipt = JSON.parse(await project.admitWelcomeInstall(JSON.stringify({ job, retryJobId })));
  if (receipt.status !== 'queued') return receipt;
  await preemptImprovement('install');
  return retainAndDispatch(receipt);
}
const dispatch = job => dispatchQueuedJob(job, {
  read: getJob, persist: putJob,
  routeLocal: async job => JSON.parse(await project.routeJob(job.id, JSON.stringify({...job,viaRelay:false,transport:'local-durable'}))),
  enqueueLocal: async value => {
    await device.enqueue(value);
    if (job.kind === 'trend-calculate') {
      reportPending = true;
      if (timer) startTick(reportWorker);
    }
  }, sendRelay: requestWork,
  relayReady: Boolean(relayStatus.enabled && relayStatus.ready),
});
// Confirmed DuckDB report steps run in the Device's separate report slot
// beside model work (src/actor.ts reserve): they never preempt improvement.
export const reportSlotJob = job => job?.kind === 'trend-calculate' &&
  ((job.payload?.fromCsv === true && job.payload.confirmedOperation === 'monthly-sum') || typeof job.payload?.reuseToolId === 'string');
const INTERACTIVE_EXEMPT = ['model-check', 'profile-adapt', 'chat-summary', 'model-improve'];
async function preemptImprovement(kind) {
  const reason = 'Paused for your work. It will try again when the Mac is idle.';
  if (modelWorker.current?.kind === 'model-improve') {
    await device.cancel(modelWorker.current.id);
    modelWorker.abort?.abort(Error(reason));
  }
  if (INTERACTIVE_EXEMPT.includes(kind)) return;
  for (const job of Object.values(await state()))
    if (job?.kind === 'model-improve' && job.status === 'queued') await cancelJob(job.id, reason);
}
export async function createTask(input) {
  const s = await state(),
    dataset = s["dataset:" + input.datasetId];
  if(input.documentId) {
    const document=s['document:'+input.documentId];
    if(!document)throw Error('Document not found');
    if(typeof input.request!=='string'||input.request.trim().length<3||input.request.length>2000)throw Error('Describe your task in 3–2000 characters');
    const {model,selection}=await selectedTaskModel({...input,inputKind:'document'});
    const task={id:randomUUID(),kind:'document',documentId:document.id,request:input.request,model,selection,status:'queued',createdAt:Date.now()};
    await save('task:'+task.id,task);
    const job=await enqueue('document',task.id);return {taskId:task.id,jobId:job.id};
  }
  if (!dataset && !input.datasetId) {
    const {model,selection}=await selectedTaskModel(input);
    const task={id:randomUUID(),kind:'text',request:input.request,model,selection,status:'queued',createdAt:Date.now()};
    await save('task:'+task.id,task);
    const job=await enqueue('text',task.id);return {taskId:task.id,jobId:job.id};
  }
  if (!dataset) throw Error("Dataset not found");
  if (
    typeof input.request !== "string" ||
    input.request.length < 3 ||
    input.request.length > 4000
  )
    throw Error("Describe your task in 3–4000 characters");
  validateDefinition(dataset, input);
  const {model,selection}=await selectedTaskModel({...input,inputKind:"csv"});
  const task = {
    request: input.request,
    datasetId: input.datasetId,
    measure: input.measure,
    dateColumn: input.dateColumn ?? null,
    groupColumn: input.groupColumn,
    filterColumn: input.filterColumn ?? null,
    negativePolicy: input.negativePolicy,
    followup: input.followup === true,
    id: randomUUID(),
    model,
    selection,
    configuration: s.recipe?.model?.digest===model.digest?(s.recipe.configuration??"baseline"):"baseline",
    status: "queued",
    createdAt: Date.now(),
  };
  await save("task:" + task.id, task);
  const job = await enqueue("plan", task.id, {}, !input.reuseRecipe);
  return { taskId: task.id, jobId: job.id };
}
export async function cancelJob(id, reason = "Cancelled") {
  const job = await getJob(id);
  if (!job) throw Error("Job not found");
  if (!["queued", "running"].includes(job.status)) return;
  await device.cancel(id);
  const owner = [modelWorker,reportWorker].find(worker => worker.current?.id === id);
  if (owner) owner.abort.abort();
  else if (job.status === "queued") {
    await putJob({ ...job, status: "cancelled", stage: reason });
    if (job.kind === "trend-calculate" && job.payload?.fromCsv && !job.payload.confirmedOperation) {
      const planner = await getJob(job.payload.reviewJobId);
      if (planner?.kind === "trend-plan" && planner.taskId === job.taskId) await cancelJob(planner.id, reason);
    }
    if (job.kind === "agentloop") {
      const key = "loop:" + job.id;
      const loop = (await state())[key];
      if (!loop || ["queued", "running"].includes(loop.status)) {
        await save(key, { id: job.id, taskId: job.taskId, events: [], ...loop, status: "cancelled", completedAt: Date.now() });
      }
    }
    if (job.taskId && !job.payload?.confirmPublicLookup &&
        ["document", "text", "vision", "tool-build", "trend-plan", "trend-calculate", "conversation-turn"].includes(job.kind)) {
      const key = "task:" + job.taskId;
      const task = (await state())[key];
      if (task && (job.kind !== "vision" || ["queued", "running"].includes(task.status))) {
        if (job.kind.startsWith('trend-')) await project.updateTrend(task.id,JSON.stringify({kind:job.kind,status:'cancelled',error:reason}));
        else await save(key, { ...task, status: "cancelled", error: reason });
      }
    }
    if (["evalcase", "optimize"].includes(job.kind)) {
      const key = "evaluation:" + job.taskId;
      const evaluation = (await state())[key];
      if (evaluation && !["complete", "failed", "cancelled"].includes(evaluation.stage)) {
        await save(key, { ...evaluation, stage: "cancelled", error: reason, failedJobId: job.id });
      }
    }
  }
}
// Background work the person never waits on: it yields to replies and is
// stopped (never refused) when a chat, a model or the workspace needs it gone.
export const BACKGROUND_JOBS = Object.freeze(['chat-summary', 'model-improve']);
/**
 * Cancel matching background jobs and wait until none is queued or running.
 * A running one stops at its next safe point; its partial output is dropped.
 */
export async function stopBackgroundJobs(match, reason = 'Stopped for a change you made.', { timeoutMs = 15000 } = {}) {
  const live = records => Object.values(records).filter(job => job?.id && BACKGROUND_JOBS.includes(job.kind) &&
    ['queued', 'running'].includes(job.status) && match(job));
  const pending = live(await state());
  for (const job of pending) await cancelJob(job.id, reason);
  const deadline = Date.now() + timeoutMs;
  while (live(await state()).length) {
    if (Date.now() > deadline) throw Error('Background work on this Mac is still stopping. Try again in a moment.');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return pending.length;
}
export async function initializeWorker() {
  const boot = await bootSession();
  // A prior process must be gone before freeing its reservation. PID reuse errs on the safe side.
  try {
    const old = JSON.parse(await readFile(".local-lab/executor.json", "utf8"));
    let alive = !bootChanged(old.boot, boot);
    if (alive) {
      try {
        process.kill(old.pid, 0);
      } catch (e) {
        if (e.code === "ESRCH") alive = false;
      }
    }
    if (alive)
      throw Error(
        "Another executor may still be alive; stop it before restarting",
      );
    const previous = JSON.parse(await device.read());
    if (previous.active)
      throw Error(
        "Previous job may still be running in Ollama or the fine-tuning process group. Stop the task-owned runtime and follow the documented recovery steps before restarting.",
      );
    const report = previous.activeReport;
    if (report?.executor === old.executor) await withAccount(report.accountId, async () => {
      const snapshot = await state(), saved = snapshot['job:'+report.id], result = snapshot['trendResult:'+report.id];
      if (saved && ['queued','running'].includes(saved.status)) {
        const error = 'The app closed during this calculation. Confirm the definition again to retry.';
        if (!result) await project.updateTrend(report.taskId,JSON.stringify({kind:'trend-calculate',status:'interrupted',error}));
        await putJob({...saved,status:result?'ready':'interrupted',stage:result?'Complete':'Interrupted',result,error:result?null:error,finishedAt:Date.now()});
      }
    });
    await device.reconcile(old.executor);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  await writeFile(
    ".local-lab/executor.json",
    JSON.stringify({ pid: process.pid, executor, boot }),
    { mode: 0o600, flush:true },
  );
  const recovered = await state();
  for (const [key, task] of Object.entries(recovered)) {
    if (key.startsWith('task:') && task.kind === 'conversation') reserveConversation(task.id);
  }
  if (recovered.recipe && !recovered.recipe.evaluation) {
    const completed = Object.entries(recovered)
      .filter(([key, value]) => key.startsWith("evaluation:") && !value.benchmark && value.stage === "complete" && value.selected === recovered.recipe.configuration && recovered["task:" + key.slice(11)]?.model?.digest === recovered.recipe.model?.digest)
      .map(([, value]) => value).sort((a, b) => b.completedAt - a.completedAt)[0];
    if (completed) await save("recipe", { ...recovered.recipe, evaluation: completed });
  }
  const inJobAccount = callback => async (message, messageId) => {
    for (const id of ownerIds()) {
      const found = await withAccount(id, async () => {
        if (!await getJob(message.jobId)) return false;
        await callback(message, messageId);
        return true;
      });
      if (found) return;
    }
  };
  await connectRelay(
    inJobAccount(async (message, messageId) => {
      const job = await getJob(message.jobId);
      if (!job || !job.viaRelay || job.taskId !== message.taskId || job.status !== "queued")
        return;
      await save("job:" + job.id, {
        ...job,
        receivedMessageId: messageId,
        stage: "Relay received; queued",
      });
      await device.enqueue(JSON.stringify(job));
    }),
    inJobAccount(async (message, messageId) => {
      const job = await getJob(message.jobId);
      if (job) await putJob({ ...job, completionReceivedId: messageId });
    }),
  );
  // Recover between jobs: local queued tasks can be re-enqueued idempotently. Relay requests are re-sent with same job ID.
  for (const owner of ownerIds()) await withAccount(owner, async () => {
    for (const [key, job] of Object.entries(await state())) {
      if (!key.startsWith('job:') || !job?.id || job.status !== 'queued') continue;
      if (job.kind === 'profile-adapt') await cancelJob(job.id, 'App restarted. Review and explicitly retry this profile update.');
      else if (job.kind === 'model-improve' && job.payload?.trigger !== 'manual' &&
          !(await import('./model-improvement.mjs')).scheduledImprovementAllowed(await state(), job))
        await cancelJob(job.id, 'Background improvement requires current opt-in.');
      else if (retiredJobs.has(job.kind)) await cancelJob(job.id, 'This workflow has been retired.');
      else await dispatch(job);
    }
  });
  timer = setInterval(
    () => {
      startTick(modelWorker);
      startTick(reportWorker);
    },
    400,
  );
  timer.unref();
  // Background improvement: once a minute, outside any reservation, free
  // what finished runs left behind and queue a run where it is allowed.
  improvementTimer = setInterval(() => {
    if (stopping || improvementPass) return;
    improvementPass = (async () => {
      const { improvementPassFor } = await import('./improvement-runtime.mjs');
      // Compacting older chats (off unless the person turned it on; at most
      // every 6 hours) runs first, so a run queued after it reads the result.
      const { compactionPass } = await import('./memory-archive.mjs');
      for (const owner of ownerIds()) {
        await withAccount(owner, () => compactionPass()).catch(error => console.error('Compacting older chats:', error.message));
        await withAccount(owner, () => improvementPassFor(enqueue));
      }
    })().catch(error => console.error('Improvement:', error.message)).finally(() => { improvementPass = null; });
  }, 60000);
  improvementTimer.unref();
}
async function expireRelayRequests() {
  const snapshot = await state();
  for (const pending of Object.values(snapshot).filter(
    (v) =>
      v?.kind &&
      v.viaRelay &&
      v.status === "queued" &&
      !v.receivedMessageId &&
      Date.now() - v.createdAt > 60000,
  )) {
    await putJob({
      ...pending,
      status: "failed",
      stage: "Relay delivery timed out",
      error:
        "No correlated Relay delivery within 60 seconds; retry as a new job.",
    });
    if (pending.taskId && pending.kind === "plan") {
      const task = snapshot["task:" + pending.taskId];
      await save("task:" + pending.taskId, {
        ...task,
        status: "failed",
        error: "Relay delivery timed out",
      });
    }
  }
}
async function tick(worker) {
  if (worker === modelWorker && relayStatus.enabled) {
    for (const owner of ownerIds()) await withAccount(owner, expireRelayRequests);
  }
  const attempt = randomUUID();
  const job = JSON.parse(await device.reserve(executor, attempt, worker === reportWorker));
  if (!job) return;
  return withAccount(job.accountId, () => runReserved(worker, job, attempt));
}
async function runReserved(worker, job, attempt) {
  try {
    if (worker === reportWorker) reportPending = true;
    worker.current = job;
    const abort = worker.abort = new AbortController();
    if(stopping)abort.abort(Error("Local Lab is stopping"));
    const saved = await getJob(job.id);
    if (job.payload?.welcomeSetup && saved?.status !== 'queued') {
      // A delayed queue delivery cannot restart a terminal approval.
      const status = ['ready','failed','cancelled','interrupted'].includes(saved?.status) ? saved.status : 'cancelled';
      await device.finish(attempt, JSON.stringify({status}));
      return;
    }
    await putJob({
      ...saved,
      attempt,
      executor,
      status: "running",
      startedAt: Date.now(),
      stage: job.kind === 'trend-calculate' ? 'Calculating monthly totals' : job.kind === "install" ? "Downloading" : job.kind === "deferred" ? "Running deferred work" : "Running local model",
    });
    const watcher = setInterval(async () => {
      try {
        const d = JSON.parse(await device.read());
        if (d[worker.slot]?.attempt === attempt && d[worker.slot].cancel) abort.abort();
      } catch {}
    }, 500);
    let result,
      status = "ready",
      error, cleanupUnconfirmed = false;
    try {
      result = await (worker === modelWorker
        ? withDeviceProcesses(device, attempt, () => execute(job, abort.signal, attempt))
        : execute(job, abort.signal));
    } catch (e) {
      status = abort.signal.aborted ? "cancelled" : "failed";
      error = e.message;
      cleanupUnconfirmed = e.code === 'LOCAL_PROCESS_CLEANUP_UNCONFIRMED';
    } finally {
      clearInterval(watcher);
    }
    const final = {
      ...(await getJob(job.id)),
      status,
      stage: status === "ready" ? "Complete" : status,
      result,
      error,
      finishedAt: Date.now(),
    };
    await putJob(final);
    if (!cleanupUnconfirmed) {
      try {
        await device.finish(attempt, JSON.stringify({ status, error }));
      } catch (e) {
        if (!/Local process cleanup is unconfirmed/.test(e.message)) throw e;
        cleanupUnconfirmed = true;
      }
    }
    if (cleanupUnconfirmed) {
      clearInterval(timer);
      await putJob({...final,status:'failed',stage:'Cleanup requires attention; Device queue blocked',
        error:'Training process cleanup could not be confirmed. The Device reservation remains blocked; inspect local recovery details before restarting.'});
      return;
    }
    if (job.taskId && ["plan", "document", "text", "vision", "tool-build", "trend-plan", "trend-calculate", "conversation-turn"].includes(job.kind) && status !== "ready" && !job.payload?.confirmPublicLookup) {
      if (job.kind.startsWith('trend-')) await project.updateTrend(job.taskId,JSON.stringify({kind:job.kind,status,error}));
      else {
        const t = (await state())["task:" + job.taskId];
        await save("task:" + job.taskId, { ...t, status, error });
      }
    }
    if (job.viaRelay) {
      try {
        const messageId = await completed(final);
        await putJob({
          ...(await getJob(job.id)),
          completionMessageId: messageId,
        });
      } catch (e) {
        await putJob({ ...(await getJob(job.id)), relayError: e.message });
      }
    }
  } finally {
    worker.current = null;
    worker.abort = null;
  }
}
async function execute(job, signal, attempt) {
  signal.throwIfAborted();
  if (job.kind === 'profile-adapt') {
    const {runProfileAdaptation}=await import('./personal-profiles.mjs');
    return runProfileAdaptation(job,signal,async stage=>putJob({...await getJob(job.id),stage}));
  }
  if (job.kind === 'chat-setup') {
    const { prepareChatModel } = await import('./chat-setup.mjs');
    return prepareChatModel(job, signal, async stage => putJob({...await getJob(job.id),stage}));
  }
  if (job.kind === 'model-check') {
    const { checkInstalledConversationModels } = await import('./conversation-model-checks.mjs');
    return checkInstalledConversationModels(job, signal, async stage => putJob({ ...await getJob(job.id), stage }));
  }
  if(job.kind==='conversation-turn'){
    // A streamed reply previews in memory only; it is never saved as the answer.
    const preview=liveReplyPublisher(job.id);
    try{return await runConversation(job,signal,stage=>getJob(job.id).then(latest=>putJob({...latest,stage})),{enqueue,preview});}
    finally{preview.close();}
  }
  if (job.kind === 'model-improve') {
    const { improvementJob } = await import('./improvement-runtime.mjs');
    return improvementJob(job, signal, async stage => putJob({ ...await getJob(job.id), stage }));
  }
  if (job.kind === 'draft-examples') {
    const { runDraftExamples } = await import('./example-drafts.mjs');
    const { generateText } = await import('./conversation-model.mjs');
    const { sizedModel, currentMachine } = await import('./context-window.mjs');
    const machine = await currentMachine();
    return runDraftExamples(job, signal, async stage => putJob({...await getJob(job.id),stage}), {
      read: state,
      recordExposure: async draftExposure => {
        const latest = await getJob(job.id);
        if (latest?.attempt !== attempt || latest.status !== 'running') throw Error('The draft job stopped before generation.');
        if (latest.draftExposure !== undefined) throw Error('This draft already started. Start a new draft to try again.');
        await putJob({ ...latest, draftExposure });
      },
      generate: async (task, messages, tokens, abort) => (await generateText(job, sizedModel(task.model, machine),
        task.prepared.binding, {}, abort, messages[0].content, undefined, tokens, messages)).value,
    });
  }
  if (job.kind === 'chat-summary') {
    const { runChatSummary } = await import('./chat-summaries.mjs');
    const { generateText } = await import('./conversation-model.mjs');
    const { sizedModel, currentMachine } = await import('./context-window.mjs');
    const machine = await currentMachine();
    const { workspaceJobChange } = await import('./account-workspace.mjs');
    return runChatSummary(job, signal, async stage => putJob({...await getJob(job.id),stage}), {
      read: state, commit: workspaceJobChange,
      change: async (id, summary) => JSON.parse(await project.chatSummary(id, JSON.stringify(summary))),
      generate: (task, brief, instructions, format, tokens, abort) =>
        generateText(job, sizedModel(task.model, machine), task.prepared.binding, brief, abort, instructions, format, tokens),
    });
  }
  if(job.kind==='trend-plan')return interpretTrend(job,signal,async stage=>putJob({...await getJob(job.id),stage}));
  if(job.kind==='trend-calculate')return runTrendCalculation(job,signal,async stage=>putJob({...await getJob(job.id),stage}));
  if(job.kind==='tool-build')return buildTool(job,signal,async stage=>putJob({...await getJob(job.id),stage}));
  if(job.kind==='tool-run')return runTool(job,signal,async stage=>putJob({...await getJob(job.id),stage}));
  if(job.kind==='tool-calculate')return calculateTool(job,signal,async stage=>putJob({...await getJob(job.id),stage}));
  if (job.kind === "deferred") return { alarmTriggered: true, at: Date.now() };
  const s = await state(),
    task = s["task:" + job.taskId],
    dataset = task ? s["dataset:" + task.datasetId] : null;
  const generate=async (...args)=>{
    const trial=await generateModel(...args,task?.model??{id:MODEL});
    if(Number.isFinite(trial.inputTokens)&&Number.isFinite(trial.tokens)){
      const latest=await getJob(job.id), usage=latest.usage||{inputTokens:0,outputTokens:0,calls:0};
      await putJob({...latest,usage:{inputTokens:usage.inputTokens+trial.inputTokens,outputTokens:usage.outputTokens+trial.tokens,calls:usage.calls+1}});
    }
    return trial;
  };
  if(job.kind==='text'){
    const trial=await generate('Answer the user request directly. Output JSON with an answer string containing the answer, not a plan to answer. You cannot execute code, access files, or use tools. Code is text for review only.',{request:task.request},documentSchema,signal);
    if(typeof trial.value?.answer!=='string'||trial.value.answer.length>12000)throw Error('Invalid text answer');
    signal.throwIfAborted();const result={answer:trial.value.answer,model:trial.model,elapsedMs:trial.elapsedMs};
    await save('task:'+task.id,{...task,status:'ready',textResult:result,completedAt:Date.now()});return result;
  }
  if (job.kind === 'document') {
    const document=s['document:'+task.documentId];
    if(!document || !/^[a-f0-9-]{36}$/.test(document.id))throw Error('Document not found');
    const text=await readFile(path.resolve('.local-lab','documents',document.id+'.txt'),'utf8');
    const synthesized=await answerDocument({text,request:task.request,generate,signal,context:task.model.context??4096,progress:async stage=>putJob({...await getJob(job.id),stage})});
    signal.throwIfAborted();
    const result={name:document.name,characters:document.characters,...synthesized,model:task.model.id,modelBinding:task.model};
    await save('task:'+task.id,{...task,status:'ready',documentResult:result});
    return result;
  }
  if (job.kind === "install") {
    const requested = job.payload?.approval;
    const approval = requireApproval(requested, s['recommendation:'+requested?.recommendationId]?.approval);
    const candidate = await checkInstall(approval.model);
    if (candidate.digest !== approval.digest) throw Error(freshApproval);
    const binding = {id:approval.model, digest:approval.digest};
    if (candidate.installed) return {...await verifyModel(binding), cacheReused:true};
    const key = 'downloadDebit:' + approval.recommendationId;
    await installBlobs({approval, manifest:reviewedManifest(candidate), debited:s[key] ?? 0,
      debit:bytes => save(key,bytes), signal:AbortSignal.any([signal,AbortSignal.timeout(20*60*1000)]),
      progress:async update => putJob({...await getJob(job.id), ...update})});
    return {...await verifyModel(binding), cacheReused:false};
  }
  if (job.kind === "plan") {
    const system = task.followup
      ? prompts[task.configuration] +
        " For this follow-up, the previous choices below are context rather than binding: infer the requested operation, grouping and date from the new request, using only listed columns. Keep the original numeric measure columns; if unsupported, preserve choices and explain the limitation."
      : prompts[task.configuration];
    const trial = await generate(
      system,
      {
        request: task.request,
        columns: dataset.columns,
        [task.followup ? "previous" : "confirmed"]: {
          measure: task.measure,
          groupColumn: task.groupColumn,
          dateColumn: task.dateColumn ?? null,
        },
      },
      planSchema,
      signal,
    );
    const selected = task.followup
      ? {
          ...task,
          measure: { ...task.measure, operation: trial.value.operation },
          groupColumn: trial.value.groupColumn,
          dateColumn: trial.value.dateColumn,
        }
      : task;
    validateDefinition(dataset, selected);
    const plan = validatePlan(trial.value, selected);
    const output = await dashboard(dataset, { ...selected, plan });
    await save("task:" + task.id, {
      ...selected,
      status: "ready",
      plan,
      dashboard: output,
      measurement: {
        elapsedMs: trial.elapsedMs,
        tokens: trial.tokens,
        loadMs: trial.loadMs,
      },
      completedAt: Date.now(),
    });
    await save("recipe", {
      ...s.recipe,
      taskId: task.id,
      model: task.model,
      configuration: task.configuration,
      version: 1,
      measure: selected.measure,
      selectedAt: Date.now(),
    });
    return {
      taskId: task.id,
      elapsedMs: trial.elapsedMs,
      tokens: trial.tokens,
    };
  }
  throw Error("Unsupported local job type");
}
export async function stopWorker() {
  stopping=true;clearInterval(timer);clearInterval(improvementTimer);
  for (const worker of [modelWorker,reportWorker]) worker.abort?.abort(Error("Local Lab is stopping"));
  // Keep actor services alive until detached processes and durable reservation cleanup finish.
  await Promise.all([modelWorker.tick,reportWorker.tick]);
  const snapshot=JSON.parse(await device.read());
  if([snapshot.active,snapshot.activeReport].some(job=>job?.executor===executor))throw Error('Owned work cleanup is unconfirmed; the Device reservation was preserved');
}
