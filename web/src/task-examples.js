import { element as el } from './dashboard.js';

const GENERAL_NOTE = 'Training runs on this Mac and needs at least 16 GB of memory and 8 GB of free disk. Macs with 24 GB or more use the full recipe; 16 GB Macs use a lighter one.';

const MIN = 6, MAX = 12;
const key = text => text.trim().toLowerCase().replace(/\s+/g, ' ');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const finished = status => !['queued', 'running'].includes(status);

// Tune with examples. Pairs the person types are approved as they are added.
// Pairs the chat's local model drafts from the task description arrive as
// drafts: each one can be edited, approved or removed, and only approved
// pairs are sent to "Test and tune on this Mac". The last two user-written
// pairs are sent separately as the final cases; edits never change a draft's origin.
export function taskExamples(api, onTune, onRestore) {
  const request = el('textarea', { rows: 2, maxlength: 600, 'aria-label': 'Example request', placeholder: 'Example request' });
  const response = el('textarea', { rows: 2, maxlength: 500, 'aria-label': 'Preferred answer', placeholder: 'Preferred answer' });
  const count = el('p', { class: 'muted', role: 'status' });
  const draftNote = el('p', { class: 'muted', role: 'status', hidden: true });
  const list = el('ol', {});
  const draft = el('button', { type: 'button', class: 'secondary' }, 'Draft examples from my task');
  const add = el('button', { type: 'button', class: 'secondary' }, 'Add example');
  const tune = el('button', { type: 'button', class: 'secondary' }, 'Test and tune on this Mac');
  const restore = el('button', { type: 'button', class: 'text-button', hidden: true }, 'Use original model');
  // What this Mac can run (lib/tuning-tiers.mjs via /api/health machine.tuning).
  const tierNote = el('p', { class: 'muted tuning-note' }, GENERAL_NOTE);
  let tunable = true;
  const element = el('details', { class: 'chat-setup', hidden: true }, el('summary', {}, 'Tune with examples'),
    el('p', {}, 'Teach this chat’s model with 6 to 12 examples: a request and the answer you want back. Short, repeatable answers work best.'),
    el('p', {}, 'Not sure what to write? Local Lab can draft examples from your task with the model on this Mac. Read each draft, fix anything that’s off and approve it. Drafts are never used until you approve them.'),
    draft, draftNote, tierNote, list, request, response, add, count, tune, restore,
    el('p', { class: 'muted' }, 'Write two test examples yourself. Local Lab uses approved drafts only for training or validation and keeps your test examples separate.'));
  // Each pair: { request, response, approved }.
  let pairs = [], id = null, busy = false, drafting = false, draftJob = null, generation = 0;
  const approved = () => pairs.filter(pair => pair.approved);
  const testPairs = () => approved().filter(pair => !pair.draft).slice(-2);
  function note(text) {
    draftNote.textContent = text || '';
    draftNote.hidden = !text;
  }
  function controls() {
    const ready = approved().length, typed = Boolean(request.value.trim() || response.value.trim());
    request.disabled = response.disabled = busy;
    add.disabled = busy || pairs.length >= MAX || !request.value.trim() || !response.value.trim();
    tune.disabled = busy || !tunable || drafting || ready < MIN || ready > MAX || testPairs().length < 2 || typed;
    restore.disabled = busy;
    draft.textContent = drafting ? 'Stop drafting' : 'Draft examples from my task';
    draft.disabled = drafting ? !draftJob : busy || pairs.length >= MAX - 2 + testPairs().length;
    for (const control of list.querySelectorAll('button, textarea')) control.disabled = busy;
  }
  function summary() {
    const ready = approved().length, review = pairs.length - ready;
    const parts = [ready + ' of ' + MAX + ' examples approved.'];
    if (review) parts.push(review + (review === 1 ? ' draft' : ' drafts') + ' to check.');
    if (ready < MIN) parts.push('Approve ' + (MIN - ready) + ' more to tune.');
    if (testPairs().length < 2) parts.push('Write ' + (2 - testPairs().length) + ' more of your own for testing.');
    count.textContent = parts.join(' ');
  }
  function render() {
    list.replaceChildren();
    pairs.forEach((pair, i) => {
      const remove = el('button', { type: 'button', class: 'text-button', 'aria-label': 'Remove example ' + (i + 1) }, 'Remove');
      remove.addEventListener('click', () => { pairs.splice(i, 1); render(); });
      if (pair.approved) {
        const edit = el('button', { type: 'button', class: 'text-button', 'aria-label': 'Edit example ' + (i + 1) }, 'Edit');
        edit.addEventListener('click', () => { pair.approved = false; render(); });
        list.append(el('li', {}, (testPairs().includes(pair) ? 'Test · ' : pair.draft ? 'Approved draft · ' : '') + pair.request + ' → ' + pair.response + ' ', edit, ' ', remove));
        return;
      }
      const asked = el('textarea', { rows: 2, maxlength: 600, 'aria-label': 'Draft request ' + (i + 1) });
      const answer = el('textarea', { rows: 2, maxlength: 500, 'aria-label': 'Draft answer ' + (i + 1) });
      asked.value = pair.request; answer.value = pair.response;
      asked.addEventListener('input', () => { pair.request = asked.value; });
      answer.addEventListener('input', () => { pair.response = answer.value; });
      const approve = el('button', { type: 'button', class: 'secondary', 'aria-label': 'Approve example ' + (i + 1) }, 'Approve');
      approve.addEventListener('click', () => {
        const text = pair.request.trim(), reply = pair.response.trim();
        if (!text || !reply) { count.textContent = 'Fill in both the request and the answer before approving.'; return; }
        if (pairs.some(other => other !== pair && key(other.request) === key(text))) {
          count.textContent = 'Another example already has this request. Change it or remove one of them.';
          return;
        }
        Object.assign(pair, { request: text, response: reply, approved: true });
        render();
      });
      list.append(el('li', { class: 'example-draft' }, el('p', { class: 'muted' }, 'Draft · check it, then approve'),
        asked, answer, approve, ' ', remove));
    });
    summary();
    controls();
  }
  add.addEventListener('click', () => {
    if (pairs.some(pair => key(pair.request) === key(request.value))) {
      count.textContent = 'Give this example a different request.';
      return;
    }
    pairs.push({ request: request.value.trim(), response: response.value.trim(), approved: true });
    request.value = response.value = '';
    render(); request.focus();
  });
  for (const field of [request, response]) field.addEventListener('input', controls);
  tune.addEventListener('click', () => {
    const tests = testPairs();
    if (tune.disabled || tests.length !== 2) return;
    const examples = [...approved().filter(pair => !tests.includes(pair)), ...tests];
    onTune(examples.map(({ request, response, draft }) => ({ request, response, ...(draft ? { draft } : {}) })));
  });
  restore.addEventListener('click', onRestore);

  function received(result, jobId) {
    const room = MAX - (2 - testPairs().length) - pairs.length, fresh = [];
    for (const [index, item] of (Array.isArray(result?.examples) ? result.examples : []).entries()) {
      if (fresh.length >= room) break;
      if (typeof item?.request !== 'string' || typeof item.response !== 'string') continue;
      if ([...pairs, ...fresh].some(pair => key(pair.request) === key(item.request))) continue;
      fresh.push({ request: item.request, response: item.response, approved: false, draft: { jobId, index } });
    }
    pairs.push(...fresh);
    const skipped = Number.isInteger(result?.skipped) && result.skipped > 0
      ? ' ' + result.skipped + (result.skipped === 1 ? ' draft was' : ' drafts were') + ' left out because they were too long, repeated or incomplete.' : '';
    note(fresh.length
      ? 'Drafted ' + fresh.length + (fresh.length === 1 ? ' example' : ' examples') + ' from your task. Read each one, fix anything that’s wrong, then choose Approve.' + skipped
      : 'The new drafts matched examples already in your list. Edit the list or add your own.');
  }
  async function startDraft() {
    const stamp = ++generation, taskId = id;
    drafting = true; draftJob = null;
    note('Asking the model on this Mac to draft examples…'); controls();
    try {
      const avoid = pairs.filter(pair => pair.draft).map(pair => pair.request.trim()).filter(Boolean);
      const { jobId } = await api.post('/api/conversations/' + taskId + '/draft-examples', { avoid });
      if (stamp !== generation) return;
      draftJob = jobId; controls();
      for (;;) {
        const job = await api.get('/api/jobs/' + encodeURIComponent(jobId));
        if (stamp !== generation) return;
        if (job.status === 'ready') { received(job.result, jobId); break; }
        if (job.status === 'failed') { note((job.error || 'Drafting did not finish.') + ' You can try again or add your own examples.'); break; }
        if (finished(job.status)) { note('Drafting stopped. Nothing was added.'); break; }
        note(job.status === 'queued' ? 'Waiting for this Mac to finish other work before drafting…' : (job.stage || 'Drafting examples from your task on this Mac') + '…');
        await wait(1000);
        if (stamp !== generation) return;
      }
    } catch (error) {
      if (stamp === generation) note(error.message + ' You can try again or add your own examples.');
    } finally {
      if (stamp === generation) { drafting = false; draftJob = null; render(); }
    }
  }
  draft.addEventListener('click', async () => {
    if (!drafting) return startDraft();
    if (!draftJob) return;
    draft.disabled = true;
    try { await api.post('/api/jobs/' + encodeURIComponent(draftJob) + '/cancel'); }
    catch (error) { note(error.message); controls(); }
  });

  return { element, update(task, working, tuning = null) {
    // Without a reading the server still checks the Mac when tuning starts.
    tunable = tuning?.tier !== 'none';
    const text = tuning?.tier ? [tuning.summary, tuning.tier !== 'none' && !tuning.ready ? tuning.reason : null].filter(Boolean).join(' ') : GENERAL_NOTE;
    if (tierNote.textContent !== text) tierNote.textContent = text;
    const available = task?.recipeKind === 'general' && task.taskPlan && task.prepared && task.model?.runtime === 'mlx';
    element.hidden = !available;
    busy = working;
    if (id !== (task?.id ?? null)) {
      // A draft for the chat being left is stopped: its result would have nowhere to go.
      if (drafting && draftJob) api.post('/api/jobs/' + encodeURIComponent(draftJob) + '/cancel').catch(() => {});
      generation++; drafting = false; draftJob = null; note('');
      id = task?.id ?? null; pairs = []; request.value = response.value = ''; element.open = false; render();
    }
    restore.hidden = task?.prepared?.selected !== 'adapter';
    controls();
  } };
}
