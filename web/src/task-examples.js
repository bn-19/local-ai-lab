import { element as el } from './dashboard.js';

const GENERAL_NOTE = 'Training runs on this Mac and needs at least 16 GB of memory and 8 GB of free disk. Macs with 24 GB or more use the full recipe; 16 GB Macs use a lighter one.';

export function taskExamples(onTune, onRestore) {
  const request = el('textarea', { rows: 2, maxlength: 600, 'aria-label': 'Example request', placeholder: 'Example request' });
  const response = el('textarea', { rows: 2, maxlength: 500, 'aria-label': 'Preferred answer', placeholder: 'Preferred answer' });
  const count = el('p', { class: 'muted', role: 'status' });
  const list = el('ol', {});
  const add = el('button', { type: 'button', class: 'secondary' }, 'Add example');
  const tune = el('button', { type: 'button', class: 'secondary' }, 'Test and tune on this Mac');
  const restore = el('button', { type: 'button', class: 'text-button', hidden: true }, 'Use original model');
  // What this Mac can run (lib/tuning-tiers.mjs via /api/health machine.tuning).
  const note = el('p', { class: 'muted tuning-note' }, GENERAL_NOTE);
  let tunable = true;
  const element = el('details', { class: 'chat-setup', hidden: true }, el('summary', {}, 'Tune with examples'),
    el('p', {}, 'Add 6 to 12 examples of a task with short, repeatable answers. Local Lab holds out the last two and switches weights only when the trained model matches both answers and beats the original.'),
    note, list, request, response, add, count, tune, restore);
  let pairs = [], id = null, busy = false;
  function controls() {
    request.disabled = response.disabled = busy;
    add.disabled = busy || pairs.length >= 12 || !request.value.trim() || !response.value.trim();
    tune.disabled = busy || !tunable || pairs.length < 6 || Boolean(request.value.trim() || response.value.trim());
    restore.disabled = busy;
    for (const button of list.querySelectorAll('button')) button.disabled = busy;
  }
  function render() {
    list.replaceChildren();
    pairs.forEach((pair, i) => {
      const remove = el('button', { type: 'button', class: 'text-button', 'aria-label': 'Remove example ' + (i+1) }, 'Remove');
      remove.addEventListener('click', () => { pairs.splice(i, 1); render(); });
      list.append(el('li', {}, pair.request + ' → ' + pair.response + ' ', remove));
    });
    count.textContent = pairs.length + ' of 12 examples';
    controls();
  }
  add.addEventListener('click', () => {
    const key = text => text.trim().toLowerCase().replace(/\s+/g, ' ');
    if (pairs.some(pair => key(pair.request) === key(request.value))) {
      count.textContent = 'Give this example a different request.';
      return;
    }
    pairs.push({ request: request.value.trim(), response: response.value.trim() });
    request.value = response.value = '';
    render(); request.focus();
  });
  for (const field of [request, response]) field.addEventListener('input', controls);
  tune.addEventListener('click', () => onTune(pairs.map(pair => ({ ...pair }))));
  restore.addEventListener('click', onRestore);
  return { element, update(task, working, tuning = null) {
    // Without a reading the server still checks the Mac when tuning starts.
    tunable = tuning?.tier !== 'none';
    const text = tuning?.tier ? [tuning.summary, tuning.tier !== 'none' && !tuning.ready ? tuning.reason : null].filter(Boolean).join(' ') : GENERAL_NOTE;
    if (note.textContent !== text) note.textContent = text;
    const available = task?.recipeKind === 'general' && task.taskPlan && task.prepared && task.model?.runtime === 'mlx';
    element.hidden = !available;
    busy = working;
    if (id !== (task?.id ?? null)) {
      id = task?.id ?? null; pairs = []; request.value = response.value = ''; element.open = false; render();
    }
    restore.hidden = task?.prepared?.selected !== 'adapter';
    controls();
  } };
}
