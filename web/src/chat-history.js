import { modelKeyFor } from './models-index.js';

// Only the account-scoped snapshot is searched. Never read another account,
// browser storage, or model memory to construct chat history.
const STATUS_LABELS = {sending:'Sending…', unknown:'Check submission', queued:'Queued', running:'Replying…',
  failed:'Failed', cancelled:'Stopped', interrupted:'Interrupted', ready:'Saved'};

/**
 * One row per saved conversation or pending submission, newest first.
 * Rows are plain data: {id,title,status,state,search,at,modelKey}.
 */
export function chatRows(snapshot = {}, submissions = []) {
  const jobs = new Map();
  for (const job of snapshot?.jobs || []) if (job.kind === 'conversation-turn') {
    const previous = jobs.get(job.taskId);
    if (!previous || (job.createdAt || 0) >= (previous.createdAt || 0)) jobs.set(job.taskId, job);
  }
  const records = new Map((snapshot?.tasks || []).filter(task=>task.kind === 'conversation').map(task=>[task.id,task]));
  for (const item of submissions) if (!records.has(item.id)) records.set(item.id, {
    id:item.id, request:item.payload.request, createdAt:item.createdAt, turns:[],
  });
  return [...records.values()].map(task => {
    const submission = submissions.find(item=>item.id === task.id);
    const job = jobs.get(task.id);
    const state = submission?.state || job?.status || task.status || 'ready';
    const status = STATUS_LABELS[state] || 'Saved';
    const title = task.request || task.turns?.[0]?.request || 'New chat';
    const text = (task.turns || []).map(turn=>[turn.request,turn.answer?.text].filter(Boolean).join(' ')).join(' ');
    return {id:task.id, title, status, state, search:(title+' '+text).toLocaleLowerCase(), modelKey:modelKeyFor(task),
      at:Math.max(task.createdAt || 0, task.turns?.at(-1)?.at || 0, job?.createdAt || 0, submission?.createdAt || 0)};
  }).sort((a,b)=>b.at-a.at || a.id.localeCompare(b.id));
}
