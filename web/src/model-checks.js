import { element as el } from './dashboard.js';

export function modelCheckPanel(api) {
  let taskId, checkJob, sending = false, requestVersion = 0, startError = '';
  const note = el('p', { role: 'status' });
  const results = el('ul', { 'aria-label': 'Local model check scores' });
  const control = el('button', { type: 'button', class: 'secondary' }, 'Check installed models');
  const region = el('section', { hidden: true, 'aria-label': 'Model suitability' }, note, results, control);
  let plan, version, renderedScores;
  const labels = {
    capacity: 'Capacity calculation', 'structured-extraction': 'Extracting the requested items',
    'missing-evidence': 'Recognizing missing information', 'corrected-context': 'Revising earlier wording',
    'shared-time': 'Finding a shared start time', 'pantry-adjustment': 'Updating a shopping list',
    'shorten-sign': 'Editing a public notice', 'bundle-choice': 'Choosing within a budget',
    'javascript-trace': 'Tracing JavaScript', 'boundary-repair': 'Correcting a boundary condition',
    'python-trace': 'Tracing Python', 'corrected-code-requirement': 'Revising a coding requirement',
  };
  function render() {
    region.hidden = !plan;
    if (!plan) return;
    const running = ['queued', 'running'].includes(checkJob?.status);
    const result = version && checkJob?.result?.version === version ? checkJob.result : null;
    const scores = result?.scores ?? (version && plan.version === version ? plan.scores : []);
    const pending = checkJob?.status === 'queued' ? 'Model checks are queued on this Mac.' : checkJob?.stage;
    note.textContent = startError || (running ? pending : checkJob?.status === 'failed' ? checkJob.error :
      checkJob?.status === 'cancelled' ? 'Model checks stopped.' : scores?.length
      ? 'These scores measure the original models on local examples of this kind of work. New chats use them to choose a model.'
      : 'Optional: compare your installed models on sample tasks when you’re done chatting. Checks use this Mac until they finish or you stop them.');
    const unavailable = result?.unavailable || [];
    const scoreKey = JSON.stringify([scores, unavailable]);
    if (renderedScores !== scoreKey) {
      renderedScores = scoreKey;
      results.replaceChildren(...(scores || []).map(score => {
        const heading = score.modelId + ' · ' + score.passed + '/' + score.total + ' checks passed';
        if (!score.checks?.length) return el('li', {}, heading);
        const list = el('ul', {}, ...score.checks.map(check => el('li', {}, (labels[check.id] || check.id) + ' · ' + (check.passed ? 'Passed' : 'Missed'))));
        return el('li', {}, el('details', {}, el('summary', {}, heading), list));
      }), ...unavailable.map(id => el('li', {}, id + ' · Checks did not finish. Retry to measure this model.')));
    }
    results.hidden = !scores?.length && !unavailable.length;
    control.hidden = !taskId;
    control.disabled = sending;
    control.textContent = running ? 'Stop model checks' : 'Check installed models';
  }
  control.addEventListener('click', async () => {
    if (!taskId || sending) return;
    const stamp = requestVersion;
    sending = true; startError = ''; render();
    try {
      if (['queued', 'running'].includes(checkJob?.status)) {
        await api.post('/api/jobs/' + checkJob.id + '/cancel');
      } else {
        const result = await api.post('/api/conversations/' + taskId + '/model-checks', {});
        if (stamp === requestVersion) checkJob = { id: result.jobId, status: 'queued' };
      }
    } catch (error) {
      if (stamp === requestVersion) startError = error.message;
    } finally {
      if (stamp === requestVersion) { sending = false; render(); }
    }
  });
  return { element: region, update(nextPlan, id, job, currentVersion) {
    if (taskId !== id) { requestVersion++; checkJob = null; startError = ''; sending = false; }
    taskId = id; plan = nextPlan; version = currentVersion ?? nextPlan?.version;
    if (job) checkJob = job;
    render();
  } };
}
