import { Actor, Persisted } from "terse-sdk/actor";

// Feedback reaches a conversation only through turnFeedback and through a
// workspace archive restore (the person's own exported ratings, decrypted and
// validated by lib/workspace-portability.mjs). Any other write (a first save,
// a stale save) cannot carry it in.
function withoutFeedback(record: any): any {
  if (record?.kind !== 'conversation' || !Array.isArray(record.turns)) return record;
  return { ...record, turns: record.turns.map((turn: any) => {
    if (!turn || typeof turn !== 'object' || !('feedback' in turn)) return turn;
    const { feedback: _dropped, ...rest } = turn;
    return rest;
  }) };
}

// A restored rating keeps only its rating and time; the tuning exclusion is
// worked out again from the restored chat, never taken from the archive.
// Malformed ratings are dropped.
function archivedFeedback(record: any): any {
  if (record?.kind !== 'conversation' || !Array.isArray(record.turns)) return record;
  const chatExcluded = record.useModelMemory === false || Boolean(record.personalProfile);
  return { ...record, turns: record.turns.map((turn: any) => {
    if (!turn || typeof turn !== 'object' || !('feedback' in turn)) return turn;
    const { feedback, ...rest } = turn;
    if (!feedback || !['good', 'needs-work'].includes(feedback.rating) || !Number.isFinite(feedback.at)) return rest;
    const excluded = chatExcluded || turn.privateTurn === true;
    return { ...rest, feedback: { rating: feedback.rating, at: feedback.at, ...(excluded ? { excludedFromTuning: true } : {}) } };
  }) };
}

// Single persisted assignment makes every state transition atomic.
export class Project extends Actor {
  @Persisted private state = "{}";
  async read(): Promise<string> {
    return this.state;
  }
  async eraseAccount(): Promise<string> {
    const records=JSON.parse(this.state);
    if(Object.entries<any>(records).some(([key,value])=>key.startsWith('job:') && ['queued','running'].includes(value.status)))throw Error('Wait for account jobs to finish.');
    // Keep the release journal and its references only while files still need cleanup.
    this.state = records.accountDeletion
      ? JSON.stringify(Object.fromEntries(Object.entries(records).filter(([key]) => key.startsWith('storageRef:') || key === 'accountDeletion')))
      : '{}';
    return 'ok';
  }
  async put(key: string, value: string): Promise<string> {
    const state = JSON.parse(this.state);
    const next = JSON.parse(value);
    const taskId = key.startsWith('task:') ? key.slice(5) : key.startsWith('job:') ? next?.taskId : null;
    if (taskId && state['forgottenChat:' + taskId]) throw Error('This conversation was deleted.');
    // Feedback belongs to turnFeedback alone. A reply saved from an earlier read
    // keeps the ratings given while it ran instead of erasing them.
    const previous = key.startsWith('task:') ? state[key] : null;
    let record = key.startsWith('task:') ? withoutFeedback(next) : next;
    if (previous?.kind === 'conversation' && record?.kind === 'conversation' && Array.isArray(record.turns)) {
      const ratings = new Map((previous.turns ?? []).filter((turn: any) => turn?.feedback).map((turn: any) => [turn.id, turn.feedback]));
      record = { ...record, turns: record.turns.map((turn: any) => ratings.has(turn?.id) ? { ...turn, feedback: ratings.get(turn.id) } : turn) };
    }
    state[key] = record;
    this.state = JSON.stringify(state);
    return this.state;
  }
  // Good / Needs work on one saved reply, in one persisted assignment. The same
  // rating again is a no-op (it keeps its first time); null clears it.
  async turnFeedback(id: string, turnId: string, input: string): Promise<string> {
    const records = JSON.parse(this.state), key = 'task:' + id, task = records[key];
    const { rating, at } = JSON.parse(input);
    if (!['good', 'needs-work', null].includes(rating) || (rating !== null && !Number.isFinite(at)))
      throw Error('Invalid feedback.');
    if (records['forgottenChat:' + id] || task?.kind !== 'conversation') throw Error('Conversation not found.');
    const index = (task.turns ?? []).findIndex((turn: any) => turn?.id === turnId);
    if (index < 0) throw Error('Message not found.');
    const turn = task.turns[index];
    if (rating === null) {
      if (!turn.feedback) return 'null';
      const { feedback: _cleared, ...rest } = turn;
      task.turns[index] = rest;
    } else if (turn.feedback?.rating === rating) {
      return JSON.stringify(turn.feedback);
    } else {
      // Private chats and private turns never feed tuning (redesign phase 6);
      // the mark is stored with the rating so later readers need not re-derive it.
      const excluded = task.useModelMemory === false || turn.privateTurn === true || Boolean(task.personalProfile);
      task.turns[index] = { ...turn, feedback: { rating, at, ...(excluded ? { excludedFromTuning: true } : {}) } };
    }
    this.state = JSON.stringify(records);
    return JSON.stringify(task.turns[index].feedback ?? null);
  }
  // A restore publishes every record and its receipt in one persisted assignment.
  // Clearing the ticket also fences a delayed commit after rollback or restart.
  async workspaceRestore(action: string, ticket: string, receipt: string, input: string): Promise<string> {
    const state = JSON.parse(this.state), key = 'workspaceImport:' + receipt;
    if (state[key]) return 'committed';
    if (action === 'begin') {
      state.workspaceImportPending = ticket;
    } else if (action === 'abort') {
      if (state.workspaceImportPending !== ticket) return 'aborted';
      delete state.workspaceImportPending;
    } else if (action === 'commit' && state.workspaceImportPending === ticket) {
      for (const [name, record] of Object.entries(JSON.parse(input))) {
        if (Object.hasOwn(state, name) && !/^(modelMemory:|selectedAdapter:|storageRef:|recipe$)/.test(name))
          throw Error('Workspace record already exists.');
        state[name] = name.startsWith('task:') ? archivedFeedback(record) : record;
      }
      state[key] = true;
      delete state.workspaceImportPending;
    } else throw Error('Workspace restore ticket is no longer active.');
    this.state = JSON.stringify(state);
    return action === 'commit' ? 'committed' : action === 'abort' ? 'aborted' : 'pending';
  }
  async forgetConversation(id: string): Promise<string> {
    const records = JSON.parse(this.state);
    if (records['task:' + id]?.kind !== 'conversation') throw Error('Conversation not found');
    for (const [key, record] of Object.entries<any>(records)) {
      if (!key.startsWith('job:') || record.taskId !== id) continue;
      if (['queued', 'running'].includes(record.status)) throw Error('Wait for this conversation’s job to finish.');
      delete records[key];
    }
    delete records['task:' + id];
    records['forgottenChat:' + id] = true;
    this.state = JSON.stringify(records);
    return 'ok';
  }
  // Model review and confirmed arithmetic can finish in either order.
  async updateTrend(id: string, input: string): Promise<string> {
    const s = JSON.parse(this.state), task = s['task:' + id], update = JSON.parse(input);
    if (task?.kind !== 'trend') throw Error('Trend task unavailable');
    if (update.review) {
      task.trendReview = update.review;
      if (!task.trendResult && !task.error) task.status = 'review';
    } else if (update.result) {
      const result = update.result;
      if (result.taskId !== id) throw Error('Trend result belongs to another task');
      s['trendResult:' + result.jobId] = result;
      Object.assign(task, {trendResult:result, status:'ready', error:null});
    } else if (['trend-plan','trend-calculate'].includes(update.kind) && ['failed','cancelled','interrupted'].includes(update.status)) {
      if (update.kind === 'trend-plan' && task.trendDraft?.confirmedOperation === 'monthly-sum') {
        // The job records the model error. The confirmed report is independent.
        if (!task.trendResult && !task.error) task.status = 'review';
      } else {
        task.status = update.status;
        task.error = update.error;
      }
    } else throw Error('Invalid trend task update');
    this.state = JSON.stringify(s);
    return JSON.stringify(task);
  }
  // Save the reply and its idempotency receipt together, without acquiring
  // or interacting with a Device reservation. Only bounded arithmetic and
  // authored tutoring rules can call this path from conversation admission.
  async finishInstantConversation(id: string, input: string): Promise<string> {
    const records = JSON.parse(this.state), { initialTask, job, turn } = JSON.parse(input);
    const key = 'task:' + id;
    if (records['forgottenChat:' + id]) throw Error('This conversation was deleted.');
    if (job.taskId !== id || job.kind !== 'conversation-turn' || job.status !== 'ready' ||
        job.transport !== 'local-instant' || turn.id !== job.payload.turnId ||
        turn.request !== job.payload.request || turn.modelMs !== 0 || turn.answer?.kind !== 'text')
      throw Error('Invalid immediate reply.');
    const jobs = Object.entries<any>(records).filter(([k,j])=>k.startsWith('job:') && j.taskId===id && j.kind==='conversation-turn');
    const existing = jobs.find(([,j])=>j.payload.turnId===turn.id)?.[1];
    if (existing) {
      if (JSON.stringify(existing.payload)!==JSON.stringify(job.payload))
        throw Error('This turn ID already belongs to another message.');
      return JSON.stringify(existing);
    }
    const task = records[key] ?? initialTask;
    if (!task || task.id!==id || task.kind!=='conversation' || task.recipeKind!=='general' ||
        (task.turns.at(-1)?.id??null)!==job.payload.parent || jobs.some(([,j])=>['queued','running'].includes(j.status)))
      throw Error('This conversation changed. Reopen it before sending another message.');
    if (records['job:'+job.id]) throw Error('Immediate reply already exists.');
    if (!task.request && !task.turns.length) task.request = job.payload.request;
    records[key]={...task,status:'ready',error:null,turns:[...task.turns,turn]};
    records['job:'+job.id]=job;
    this.state=JSON.stringify(records);
    return JSON.stringify(job);
  }
  async routeJob(id: string, input: string): Promise<string> {
    const s = JSON.parse(this.state), job = s['job:' + id];
    if (!job || job.status !== 'queued') return JSON.stringify(job ?? null);
    const route = JSON.parse(input);
    if (route.viaRelay !== false || route.transport !== 'local-durable') throw Error('Invalid local route');
    const updated = {...job, viaRelay:false, transport:'local-durable', stage:'Queued locally', ...(route.routingReason ? {routingReason:String(route.routingReason).slice(0,300)} : {})};
    updated.events = [...(job.events ?? []), {at:Date.now(),actor:'System',phase:job.kind,status:'queued',summary:'Queued locally'}].slice(-200);
    s['job:' + id] = updated;
    this.state = JSON.stringify(s);
    return JSON.stringify(updated);
  }
}
export class Device extends Actor {
  @Persisted private state =
    '{"queue":[],"active":null,"history":[],"alarms":0}';
  async read(): Promise<string> {
    return this.state;
  }
  async enqueue(input: string): Promise<string> {
    const s = JSON.parse(this.state),
      job = JSON.parse(input);
    if (
      ![...s.queue, ...s.history, s.active, s.activeReport].some(
        (j) => j?.id === job.id,
      )
    ) {
      s.queue.push({ ...job, status: "queued" });
      if(job.kind === "conversation-turn" && s.active?.kind === "profile-adapt")s.active.cancel=true;
      this.state = JSON.stringify(s);
      if (job.notBefore > Date.now()) await this.alarm.set(job.notBefore);
    }
    return this.state;
  }
  async reserve(executor: string, attempt: string, reportOnly = false): Promise<string> {
    const s = JSON.parse(this.state);
    const slot = reportOnly ? 'activeReport' : 'active';
    if (s[slot]) return s[slot].attempt === attempt ? JSON.stringify(s[slot]) : "null";
    const eligible = j => {
      // Only these bounded, deterministic DuckDB operations can overlap a model job.
      const confirmedReport = j.kind === 'trend-calculate' &&
        ((j.payload?.fromCsv === true && j.payload.confirmedOperation === 'monthly-sum') || typeof j.payload?.reuseToolId === 'string');
      return confirmedReport === reportOnly && (!j.notBefore || j.notBefore <= Date.now());
    };
    // A waiting conversation gets the device before an idle model check.
    let index = s.queue.findIndex(j => !['model-check','profile-adapt'].includes(j.kind) && eligible(j));
    if (index < 0) index = s.queue.findIndex(eligible);
    if (index < 0) return "null";
    const [job] = s.queue.splice(index, 1);
    s[slot] = {
      ...job,
      executor,
      attempt,
      startedAt: Date.now(),
      status: "running",
      cancel: false,
      ...(reportOnly ? {} : { processes: {} }),
    };
    this.state = JSON.stringify(s);
    return JSON.stringify(s[slot]);
  }
  async updateProcess(attempt: string, change: string): Promise<string> {
    const s = JSON.parse(this.state);
    const { action, token, pid } = JSON.parse(change);
    if (!s.active || s.active.attempt !== attempt || !s.active.processes)
      throw Error('Stale process attempt fenced');
    if (typeof token !== 'string' || !/^[a-f0-9-]{36}$/.test(token))
      throw Error('Invalid local process token');
    const processes = s.active.processes;
    if (action === 'begin') {
      if (!Object.hasOwn(processes, token)) processes[token] = null;
    } else if (action === 'launched') {
      if (!Number.isInteger(pid) || pid < 2 ||
          (processes[token] !== null && processes[token] !== pid))
        throw Error('Local process launch was not recorded');
      processes[token] = pid;
    } else if (action === 'finished') {
      delete processes[token];
    } else throw Error('Invalid local process update');
    this.state = JSON.stringify(s);
    return 'ok';
  }
  async finish(attempt: string, result: string, recovery?: string): Promise<string> {
    const s = JSON.parse(this.state);
    const slot = s.activeReport?.attempt === attempt ? 'activeReport' : 'active';
    if (!s[slot] || s[slot].attempt !== attempt) {
      if (s.history.some((j) => j.attempt === attempt)) return this.state;
      throw new Error("Stale attempt fenced");
    }
    const processes = s[slot].processes ?? null;
    if (recovery) {
      const proof = JSON.parse(recovery);
      if (slot !== 'active' || proof.executor !== s[slot].executor ||
          JSON.stringify(proof.processes) !== JSON.stringify(processes))
        throw Error('Stale process recovery fenced');
    } else if (Object.keys(processes ?? {}).length) {
      throw Error('Local process cleanup is unconfirmed');
    }
    s.history = [
      ...s.history,
      { ...s[slot], ...JSON.parse(result), finishedAt: Date.now() },
    ].slice(-200);
    s[slot] = null;
    this.state = JSON.stringify(s);
    return this.state;
  }
  async cancel(id: string): Promise<string> {
    const s = JSON.parse(this.state);
    if (s.active?.id === id) s.active = { ...s.active, cancel: true };
    if (s.activeReport?.id === id) s.activeReport = { ...s.activeReport, cancel: true };
    const pending = s.queue.filter((j) => j.id === id);
    s.queue = s.queue.filter((j) => j.id !== id);
    s.history = [
      ...s.history,
      ...pending.map((j) => ({ ...j, status: "cancelled" })),
      // Fence delivery that arrives after cancellation but before enqueue.
      ...(!pending.length && s.active?.id !== id && s.activeReport?.id !== id && !s.history.some(j => j.id === id) ? [{id,status:'cancelled'}] : []),
    ].slice(-200);
    this.state = JSON.stringify(s);
    return this.state;
  }
  async forgetAccount(ownerId: string): Promise<string> {
    const s=JSON.parse(this.state);
    const matches=(job:any)=>job && (job.accountId??'analytics')===ownerId;
    if([s.active,s.activeReport,...s.queue].some(matches))throw Error('Wait for account jobs to finish.');
    s.history=s.history.filter((job:any)=>!matches(job));
    this.state=JSON.stringify(s);
    return 'ok';
  }
  async forgetConversation(ownerId: string, taskId: string): Promise<string> {
    const s = JSON.parse(this.state);
    const matches = (job: any) => job?.taskId === taskId && (job.accountId ?? 'analytics') === ownerId;
    if ([s.active, s.activeReport, ...s.queue].some(matches)) throw Error('Wait for this conversation’s job to finish.');
    s.history = s.history.filter((job: any) => !matches(job));
    this.state = JSON.stringify(s);
    return 'ok';
  }
  // A report runs in-process. Model recovery uses the attempt-fenced finish method.
  async reconcile(executor: string): Promise<string> {
    const s = JSON.parse(this.state);
    if (s.activeReport?.executor !== executor) return this.state;
    s.history = [
      ...s.history,
      { ...s.activeReport, status: "interrupted", finishedAt: Date.now() },
    ].slice(-200);
    s.activeReport = null;
    this.state = JSON.stringify(s);
    return this.state;
  }
  async onAlarm(): Promise<void> {
    const s = JSON.parse(this.state);
    s.alarms += 1;
    s.lastAlarmAt = Date.now();
    this.state = JSON.stringify(s);
    const next = s.queue
      .filter((j) => j.notBefore > Date.now())
      .sort((a, b) => a.notBefore - b.notBefore)[0];
    if (next) await this.alarm.set(next.notBefore);
  }
}
