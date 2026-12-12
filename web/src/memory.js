// Memory in the web workspace (redesign phase 5): Settings › Personalisation
// (About you), the "Memory updated" chip on a reply, model suggestions from
// repeated quick chats and personalised starters. Memory text is untrusted
// data: it is only ever set with textContent through element().
import { canNameChat, canStartNamedChat } from './named-chat.js';
import { element as el } from './dashboard.js';
import { loadingState, errorState } from './states.js';

export const MEMORY_CHARS = 300;
const DAY = 24 * 60 * 60 * 1000;
const list = value => Array.isArray(value) ? value : [];

let panelSeq = 0;
/**
 * The About you list with edit and delete, Add, Delete all (inline confirm)
 * and the two switches. load() reads GET /api/memory.
 */
export function personalisationPanel(api, { available = () => true, onChanged = () => {} } = {}) {
  const uid = 'memory-' + (++panelSeq);
  const heading = el('h4', { id: uid + '-title', tabindex: '-1' }, 'About you');
  const intro = el('p', { class: 'settings-note' }, 'Notes Local Lab keeps about you on this Mac. It adds one when you say “Remember that…”, and you can add your own. Replies see them as quoted notes, never as instructions. Private chats never read or change them.');
  const across = el('input', { type: 'checkbox', role: 'switch', id: uid + '-across' });
  const learn = el('input', { type: 'checkbox', role: 'switch', id: uid + '-learn' });
  const chats = el('input', { type: 'checkbox', role: 'switch', id: uid + '-chats' });
  const switches = el('div', { class: 'memory-switches' },
    el('label', { class: 'memory-switch', for: across.id }, across, el('span', {}, el('strong', {}, 'Use memory across models'), el('small', {}, 'About you is used by every model. Off: each model keeps only its own notes.'))),
    el('label', { class: 'memory-switch', for: learn.id }, learn, el('span', {}, el('strong', {}, 'Learn from how I use Local Lab'), el('small', {}, 'Lets the chat’s model suggest notes, and suggests models for tasks you repeat.'))),
    el('label', { class: 'memory-switch', for: chats.id }, chats, el('span', {}, el('strong', {}, 'Share eligible chats across models'), el('small', {}, 'Allow recall and learning from eligible chats of the same kind on this Mac. Turning this off stops using guides and weight versions made with shared examples.'))));
  const field = el('input', { type: 'text', id: uid + '-add', maxlength: MEMORY_CHARS, autocomplete: 'off', placeholder: 'Something Local Lab should remember about you' });
  const add = el('button', { type: 'submit', class: 'secondary' }, 'Add');
  const form = el('form', { class: 'memory-add' }, el('label', { for: field.id, class: 'sr-only' }, 'Add to About you'), field, add);
  const items = el('ul', { class: 'memory-list', role: 'list', 'aria-labelledby': heading.id });
  const empty = el('p', { class: 'muted memory-empty' }, 'Nothing saved yet.');
  const clear = el('button', { type: 'button', class: 'text-button danger-text' }, 'Delete all');
  const confirmText = el('p', {});
  const confirmYes = el('button', { type: 'button', class: 'danger' }, 'Delete all');
  const confirmNo = el('button', { type: 'button', class: 'text-button' }, 'Cancel');
  const confirm = el('div', { class: 'memory-confirm', role: 'group', 'aria-label': 'Confirm deleting all memory', hidden: true }, confirmText, confirmYes, confirmNo);
  const status = el('p', { class: 'settings-note memory-status', role: 'status' });
  const unavailable = el('p', { class: 'settings-note' }, 'Connect your Mac to see and change what Local Lab remembers.');
  const body = el('div', { class: 'memory-body' }, switches, form, items, empty, el('div', { class: 'memory-clear' }, clear), confirm, status);
  // First load: a skeleton; a failed load: the real error and Try again (never "Nothing saved yet").
  const stateSlot = el('div', { class: 'memory-state', hidden: true });
  const element = el('section', { class: 'settings-row memory-panel', 'aria-labelledby': heading.id }, el('div', {}, heading, intro, unavailable, stateSlot, body));
  let memory = { items: [], settings: {} }, busy = false, editing = null, loaded = 'idle';

  const call = async (work, done) => {
    if (busy) return;
    busy = true; render();
    try { const result = await work(); status.textContent = done ? done(result) : ''; onChanged(); return result; }
    catch (error) { status.textContent = error.message; return null; }
    finally { busy = false; render(); }
  };
  const sourceLabel = item => item.scope === 'model' ? 'Only for one model' : item.source === 'user' ? 'Added by you' : 'From a chat';
  function row(item) {
    const text = el('p', { class: 'memory-text' }, item.text);
    const edit = el('button', { type: 'button', class: 'text-button', 'aria-label': 'Edit: ' + item.text.slice(0, 60) }, 'Edit');
    const remove = el('button', { type: 'button', class: 'text-button', 'aria-label': 'Delete: ' + item.text.slice(0, 60) }, 'Delete');
    const li = el('li', { class: 'memory-item', 'data-memory-id': item.id, tabindex: '-1' }, text, el('small', { class: 'muted' }, sourceLabel(item)), el('div', { class: 'memory-actions' }, edit, remove));
    edit.disabled = remove.disabled = busy;
    if (editing === item.id) {
      const input = el('input', { type: 'text', maxlength: MEMORY_CHARS, value: item.text, 'aria-label': 'Edit memory' });
      input.value = item.text;
      const save = el('button', { type: 'submit', class: 'secondary' }, 'Save');
      const cancel = el('button', { type: 'button', class: 'text-button' }, 'Cancel');
      const editor = el('form', { class: 'memory-edit' }, input, save, cancel);
      editor.addEventListener('submit', async event => {
        event.preventDefault();
        const saved = await call(() => api.patch('/api/memory/' + item.id, { text: input.value }), () => 'Saved.');
        if (saved) { editing = null; await load(); focusItem(item.id); }
      });
      cancel.addEventListener('click', () => { editing = null; render(); focusItem(item.id, { button: 'Edit' }); });
      li.replaceChildren(editor);
      queueMicrotask(() => input.focus());
    }
    edit.addEventListener('click', () => { editing = item.id; render(); });
    remove.addEventListener('click', async () => {
      const index = memory.items.findIndex(other => other.id === item.id);
      const done = await call(() => api.delete('/api/memory/' + item.id), () => 'Deleted.');
      if (!done) return;
      await load();
      const next = memory.items[Math.min(index, memory.items.length - 1)];
      if (next) focusItem(next.id); else field.focus();
    });
    return li;
  }
  function render() {
    const on = available();
    unavailable.hidden = on; body.hidden = !on || loaded !== 'ready';
    stateSlot.hidden = !on || loaded === 'ready' || loaded === 'idle';
    across.checked = memory.settings?.useAcrossModels !== false;
    learn.checked = memory.settings?.learnFromUse !== false;
    chats.checked = memory.settings?.learnAcrossModels === true;
    for (const node of [across, learn, chats, field, add, clear, confirmYes]) node.disabled = busy || !on;
    items.replaceChildren(...list(memory.items).slice().reverse().map(row));
    empty.hidden = memory.items.length > 0;
    clear.hidden = !memory.items.length || !confirm.hidden;
  }
  async function load() {
    if (!available()) { memory = { items: [], settings: {} }; loaded = 'idle'; render(); return memory; }
    if (loaded !== 'ready') { loaded = 'loading'; stateSlot.replaceChildren(loadingState({ label: 'Loading memory…', lines: 4 })); render(); }
    try { memory = await api.get('/api/memory'); status.textContent = ''; loaded = 'ready'; stateSlot.replaceChildren(); }
    catch (error) {
      if (loaded !== 'ready') { loaded = 'error'; stateSlot.replaceChildren(errorState({ title: 'Memory couldn’t be loaded', error, onRetry: () => load(), headingLevel: 5 })); }
      else status.textContent = error.message;
    }
    render();
    return memory;
  }
  function focusItem(id, { button = null } = {}) {
    const node = [...items.children].find(item => item.dataset.memoryId === id);
    if (!node) return false;
    const target = button ? [...node.querySelectorAll('button')].find(item => item.textContent === button) : node;
    (target || node).focus();
    node.dataset.highlight = 'true';
    return true;
  }
  for (const [input, key] of [[across, 'useAcrossModels'], [learn, 'learnFromUse'], [chats, 'learnAcrossModels']]) {
    input.addEventListener('change', async () => {
      const value = input.checked;
      const saved = await call(() => api.patch('/api/memory/settings', { [key]: value }), () => 'Saved.');
      if (saved?.settings) memory = { ...memory, settings: saved.settings };
      render();
    });
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!field.value.trim()) { status.textContent = 'Write something to remember.'; field.focus(); return; }
    const saved = await call(() => api.post('/api/memory', { text: field.value }), result => result?.added === false ? 'Already saved.' : 'Added.');
    if (saved) { field.value = ''; await load(); field.focus(); }
  });
  clear.addEventListener('click', () => {
    confirmText.textContent = `Delete all ${memory.items.length === 1 ? '1 note' : memory.items.length + ' notes'}? This removes them from this Mac and from future workspace archives, along with the summaries and replies kept from compacted older chats.`;
    confirm.hidden = false; render(); confirmNo.focus();
  });
  confirmNo.addEventListener('click', () => { confirm.hidden = true; render(); clear.focus(); });
  confirmYes.addEventListener('click', async () => {
    const done = await call(() => api.delete('/api/memory', { confirm: true }), () => 'Deleted all memory.');
    confirm.hidden = true;
    if (done) await load();
    render(); field.focus();
  });
  render();
  return { element, load, focusItem, heading, current: () => memory };
}

/**
 * "Memory updated" under a reply: what was saved, with View and Undo.
 * items: [{id, text}] from turn.memoryUpdated.
 */
export function memoryChip(api, items, { onView = () => {}, onChanged = () => {} } = {}) {
  const saved = list(items).filter(item => item && typeof item.text === 'string');
  if (!saved.length) return null;
  const label = el('span', { class: 'memory-chip-label' }, 'Memory updated');
  const detail = el('span', { class: 'memory-chip-text' }, saved.map(item => item.text).join(' · '));
  const view = el('button', { type: 'button', class: 'text-button', 'aria-label': 'View in About you' }, 'View');
  const undo = el('button', { type: 'button', class: 'text-button', 'aria-label': 'Undo: forget ' + saved.map(item => item.text).join(', ').slice(0, 80) }, 'Undo');
  const note = el('span', { class: 'memory-chip-note', role: 'status' });
  const element = el('p', { class: 'memory-chip' }, label, detail, view, undo, note);
  view.addEventListener('click', () => onView(saved[0].id));
  undo.addEventListener('click', async () => {
    undo.disabled = true;
    try {
      for (const item of saved) await api.delete('/api/memory/' + item.id);
      label.textContent = 'Removed from memory';
      view.hidden = undo.hidden = true; note.textContent = 'Removed.';
      onChanged();
    } catch (error) { note.textContent = error.message; undo.disabled = false; }
  });
  return element;
}

/**
 * "Forgot …" under a reply after "Forget that I…": what was removed, with
 * Undo, which puts the same notes back. items: [{id, text}] from
 * turn.memoryForgotten; a number from older turns (no Undo).
 */
export function forgottenChip(api, items, { onChanged = () => {} } = {}) {
  if (Number.isInteger(items) && items > 0)
    return el('p', { class: 'memory-chip memory-chip-forgot' }, el('span', { class: 'memory-chip-label' }, items === 1 ? 'Forgot 1 saved note' : `Forgot ${items} saved notes`));
  const removed = list(items).filter(item => item && typeof item.text === 'string');
  if (!removed.length) return null;
  const label = el('span', { class: 'memory-chip-label' }, 'Forgot');
  const detail = el('span', { class: 'memory-chip-text' }, removed.map(item => item.text).join(' · '));
  const undo = el('button', { type: 'button', class: 'text-button', 'aria-label': 'Undo: keep ' + removed.map(item => item.text).join(', ').slice(0, 80) }, 'Undo');
  const note = el('span', { class: 'memory-chip-note', role: 'status' });
  // Dismissed: the notes are forgotten for good (Undo also ends after a day).
  const dismiss = el('button', { type: 'button', class: 'icon-button memory-chip-dismiss', 'aria-label': 'Dismiss: forget for good' }, el('span', { 'aria-hidden': 'true' }, '×'));
  const element = el('p', { class: 'memory-chip memory-chip-forgot' }, label, detail, undo, dismiss, note);
  dismiss.addEventListener('click', async () => {
    dismiss.disabled = undo.disabled = true;
    try {
      await api.post('/api/memory/forgotten/dismiss', { ids: removed.map(item => item.id) });
      element.remove();
      onChanged();
    } catch (error) { note.textContent = error.message; dismiss.disabled = undo.disabled = false; }
  });
  undo.addEventListener('click', async () => {
    undo.disabled = true;
    try {
      await api.post('/api/memory/restore', { ids: removed.map(item => item.id) });
      label.textContent = 'Kept in memory';
      undo.hidden = dismiss.hidden = true; note.textContent = 'Restored.';
      onChanged();
    } catch (error) { note.textContent = error.message; undo.disabled = false; }
  });
  return element;
}

// Quick chats that repeat one kind of task suggest a model for it.
const TASKS = [
  { key: 'email-replies', label: 'email replies', test: task => task.recipeKind === 'email' || /\b(?:reply|respond|answer)\b.{0,40}\b(?:e-?mail|message)s?\b|\be-?mail\b.{0,40}\brepl(?:y|ies)\b/i.test(task.request) },
  { key: 'summaries', label: 'summaries', test: task => /\bsummar(?:y|ies|i[sz]e)\b|\btl;?dr\b/i.test(task.request) },
  { key: 'translations', label: 'translations', test: task => /\btranslat/i.test(task.request) },
  { key: 'code-fixes', label: 'code fixes', test: task => /\b(?:fix|debug)\b.{0,40}\b(?:code|function|script|bug|error)\b/i.test(task.request) },
  { key: 'meeting-notes', label: 'meeting notes', test: task => /\bmeeting (?:notes|minutes)\b|\bminutes of\b/i.test(task.request) },
  { key: 'cover-letters', label: 'cover letters', test: task => /\bcover letter/i.test(task.request) },
];
/**
 * A model suggestion, or null: three or more quick chats (not private, not
 * already in a model) of one kind in the last 14 days, while Learn from how
 * I use Local Lab is on and the suggestion was not dismissed.
 */
export function modelSuggestion(state, now = Date.now()) {
  const settings = state?.memory?.settings || {};
  if (!state?.memory || settings.learnFromUse === false) return null;
  const dismissed = new Set(list(settings.dismissedSuggestions));
  const inModel = new Set(list(state.models).flatMap(model => list(model.chatIds)));
  const quick = list(state.tasks).filter(task => canNameChat(task) &&
    !task.personalProfile && task.useModelMemory !== false && typeof task.request === 'string' && !inModel.has(task.id) && !task.modelId &&
    Number.isFinite(task.createdAt) && now - task.createdAt <= 14 * DAY && task.turns?.length);
  let best = null;
  for (const kind of TASKS) {
    const key = 'suggest:' + kind.key;
    if (dismissed.has(key)) continue;
    const matches = quick.filter(task => { try { return kind.test(task); } catch { return false; } });
    if (matches.length >= 3 && (!best || matches.length > best.count)) {
      const latest = matches.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));
      best = { key, label: kind.label, count: matches.length, chatId: latest.id };
    }
  }
  return best;
}

/**
 * The landing shows at most one banner above the composer. With an account,
 * a model suggestion; without one, Protect your chats comes first (it is
 * the only banner then, even when a suggestion is waiting).
 */
export function landingBanner({ hasAccount = false, protect = false, suggestion = null } = {}) {
  if (!hasAccount && protect) return 'protect';
  return suggestion ? 'suggestion' : null;
}

export function suggestionCard(api, suggestion, { onMade = () => {}, onDismissed = () => {} } = {}) {
  if (!suggestion) return null;
  const text = el('p', {}, `You’ve asked for ${suggestion.label} ${suggestion.count} times. Make a model for this?`);
  const make = el('button', { type: 'button', class: 'text-button' }, 'Make a model');
  const dismiss = el('button', { type: 'button', class: 'icon-button', 'aria-label': 'Not now', title: 'Not now' }, el('span', { 'aria-hidden': 'true' }, '×'));
  const status = el('span', { class: 'sr-only', role: 'status' });
  const element = el('div', { class: 'chat-banner model-suggestion', role: 'region', 'aria-label': 'Model suggestion', 'data-key': suggestion.key }, text, make, dismiss, status);
  make.addEventListener('click', async () => {
    make.disabled = dismiss.disabled = true;
    try {
      const made = await api.post('/api/models', { chatId: suggestion.chatId });
      await api.post('/api/memory/suggestions/dismiss', { key: suggestion.key });
      element.remove(); onMade(made);
    } catch (error) { text.textContent = error.message; make.disabled = dismiss.disabled = false; }
  });
  dismiss.addEventListener('click', async () => {
    dismiss.disabled = make.disabled = true;
    try { await api.post('/api/memory/suggestions/dismiss', { key: suggestion.key }); element.remove(); onDismissed(suggestion); }
    catch (error) { text.textContent = error.message; dismiss.disabled = make.disabled = false; }
  });
  return element;
}

/** "Continue with <model>": the two most recently used chat models, first on the landing. */
export function personalStarters(state) {
  return list(state?.models).filter(model => canStartNamedChat(model) && model.status !== 'deleting' && model.name)
    .sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0)).slice(0, 2)
    .map(model => ({ key: 'continue:' + model.id, label: 'Continue with ' + model.name, model }));
}

let olderSeq = 0;
/**
 * Settings › Personalisation › Older chats (memory layer 2,
 * lib/memory-archive.mjs): the Compact older chats switch (off by default,
 * confirmed before it is turned on), how many days chats are kept whole,
 * Compact now, and what was kept from compacted chats, each deletable.
 * load() reads GET /api/memory/archive.
 */
export function olderChatsPanel(api, { available = () => true, onChanged = () => {} } = {}) {
  const uid = 'older-' + (++olderSeq);
  const heading = el('h4', { id: uid + '-title', tabindex: '-1' }, 'Older chats');
  const intro = el('p', { class: 'settings-note' }, 'Compacting deletes the original chat and keeps a digest and eligible replies for future learning. Private chats, chats with memory off, and chats with attachments stay whole. This does not undo existing adapters.');
  const toggle = el('input', { type: 'checkbox', role: 'switch', id: uid + '-on' });
  const days = el('input', { type: 'number', id: uid + '-days', min: 7, max: 365, step: 1, inputmode: 'numeric' });
  const saveDays = el('button', { type: 'button', class: 'secondary' }, 'Save');
  const controls = el('div', { class: 'memory-switches' },
    el('label', { class: 'memory-switch', for: toggle.id }, toggle, el('span', {}, el('strong', {}, 'Compact older chats'), el('small', {}, 'Off until you turn it on.'))),
    el('div', { class: 'memory-add' }, el('label', { for: days.id }, 'Keep chats whole for (days)'), days, saveDays));
  const confirmText = el('p', {});
  const confirmYes = el('button', { type: 'button', class: 'danger' }, 'Compact');
  const confirmNo = el('button', { type: 'button', class: 'text-button' }, 'Cancel');
  const confirm = el('div', { class: 'memory-confirm', role: 'group', 'aria-label': 'Confirm compacting older chats', hidden: true }, confirmText, confirmYes, confirmNo);
  const now = el('button', { type: 'button', class: 'text-button' }, 'Compact now');
  const preview = el('p', { class: 'settings-note' });
  const chats = el('ul', { class: 'memory-list', role: 'list', 'aria-label': 'Compacted chats' });
  const empty = el('p', { class: 'muted memory-empty' }, 'No chats compacted yet.');
  const status = el('p', { class: 'settings-note memory-status', role: 'status' });
  const body = el('div', { class: 'memory-body' }, controls, preview, el('div', { class: 'memory-clear' }, now), confirm, chats, empty, status);
  const element = el('section', { class: 'settings-row memory-panel', 'aria-labelledby': heading.id }, el('div', {}, heading, intro, body));
  const emptyArchive = () => ({ settings: { compactOlderChats: false, keepChatsDays: 30 }, preview: { chats: 0, examples: 0 }, chats: [], examples: [] });
  let archive = emptyArchive(), loadId = 0;
  let busy = false, pending = null, open = null;
  const plural = (count, one, many) => count === 1 ? '1 ' + one : count + ' ' + many;
  const call = async (work, done) => {
    if (busy) return null;
    const generation = api.workspaceGeneration;
    busy = true; render();
    try {
      const result = await work();
      if (generation !== api.workspaceGeneration) return null;
      status.textContent = done ? done(result) : ''; onChanged(); return result;
    } catch (error) {
      if (generation === api.workspaceGeneration) status.textContent = error.message;
      return null;
    } finally {
      if (generation === api.workspaceGeneration) { busy = false; render(); }
    }
  };
  const ask = (text, action) => { pending = action; confirmText.textContent = text; confirm.hidden = false; render(); confirmNo.focus(); };
  const dueText = () => `${plural(archive.preview.chats, 'chat', 'chats')} not used for ${archive.settings.keepChatsDays} days would be compacted now, keeping ${plural(archive.preview.examples, 'reply', 'replies')} for learning. Each original chat is deleted from this Mac. Existing adapters are unchanged.`;
  function chatRow(chat) {
    const kept = list(archive.examples).filter(example => example.chatId === chat.chatId);
    const title = el('p', { class: 'memory-text' }, chat.title || 'Chat');
    const when = chat.lastAt ? new Date(chat.lastAt).toLocaleDateString() : '';
    const meta = el('small', { class: 'muted' }, `${when ? 'Last used ' + when + ' · ' : ''}${plural(chat.turnCount || 0, 'message', 'messages')} · ${plural(kept.length, 'kept reply', 'kept replies')}`);
    const show = el('button', { type: 'button', class: 'text-button', 'aria-expanded': String(open === chat.chatId) }, open === chat.chatId ? 'Hide' : 'Show');
    const remove = el('button', { type: 'button', class: 'text-button', 'aria-label': 'Delete what was kept from: ' + String(chat.title || 'Chat').slice(0, 60) }, 'Delete');
    show.disabled = remove.disabled = busy;
    const li = el('li', { class: 'memory-item' }, title, meta, el('div', { class: 'memory-actions' }, show, remove));
    if (open === chat.chatId) {
      const summary = [...list(chat.summaries), ...(list(chat.summaries).length ? [] : list(chat.asked).map(item => 'You asked: ' + item))];
      li.append(el('div', { class: 'memory-detail' },
        ...summary.map(text => el('p', { class: 'settings-note' }, text)),
        el('ul', { class: 'memory-list', role: 'list', 'aria-label': 'Kept replies' }, ...kept.map(example => {
          const drop = el('button', { type: 'button', class: 'text-button', 'aria-label': 'Delete kept reply: ' + example.request.slice(0, 60) }, 'Delete');
          drop.disabled = busy;
          drop.addEventListener('click', async () => {
            if (await call(() => api.delete('/api/memory/archive/examples/' + example.id), () => 'Deleted.')) await load();
          });
          return el('li', { class: 'memory-item' }, el('p', { class: 'memory-text' }, example.request), el('small', { class: 'muted' }, example.response.slice(0, 280)), el('div', { class: 'memory-actions' }, drop));
        }))));
    }
    show.addEventListener('click', () => { open = open === chat.chatId ? null : chat.chatId; render(); });
    remove.addEventListener('click', () => ask(`Delete the summary of “${String(chat.title || 'Chat').slice(0, 60)}” and ${plural(kept.length, 'kept reply', 'kept replies')}? They will not be used for future learning. Existing adapters are unchanged.`,
      () => api.delete('/api/memory/archive/chats/' + chat.chatId)));
    return li;
  }
  function render() {
    const on = available();
    element.hidden = !on;
    toggle.checked = archive.settings.compactOlderChats === true;
    if (globalThis.document?.activeElement !== days) days.value = String(archive.settings.keepChatsDays);
    for (const node of [toggle, days, saveDays, now, confirmYes]) node.disabled = busy || !on;
    now.hidden = !archive.settings.compactOlderChats;
    preview.textContent = archive.settings.compactOlderChats || archive.preview.chats ? dueText() : '';
    chats.replaceChildren(...list(archive.chats).map(chatRow));
    empty.hidden = list(archive.chats).length > 0;
  }
  async function load() {
    if (!available()) { render(); return archive; }
    const generation = api.workspaceGeneration, request = ++loadId;
    const current = () => generation === api.workspaceGeneration && request === loadId;
    try {
      const data = await api.get('/api/memory/archive');
      if (current()) { archive = data; status.textContent = ''; }
    } catch (error) { if (current()) status.textContent = error.message; }
    render();
    return archive;
  }
  toggle.addEventListener('change', async () => {
    const value = toggle.checked;
    if (value) {
      toggle.checked = false;
      const confirmed = archive.preview.token;
      return ask(dueText() + ' Turn on automatic compaction for future eligible chats?', () => api.patch('/api/memory/settings', { compactOlderChats: true, compactionPreview: confirmed }));
    }
    if (await call(() => api.patch('/api/memory/settings', { compactOlderChats: false }), () => 'Compacting is off. Chats already compacted stay as they are.')) await load();
  });
  saveDays.addEventListener('click', async () => {
    const value = Number(days.value);
    if (!Number.isInteger(value) || value < 7 || value > 365) { status.textContent = 'Keep chats from 7 to 365 days.'; days.focus(); return; }
    if (archive.settings.compactOlderChats && value < archive.settings.keepChatsDays) {
      const generation = api.workspaceGeneration;
      try {
        const { preview: next } = await api.get('/api/memory/archive?days=' + value);
        if (generation !== api.workspaceGeneration) return;
        return ask(`Keep chats whole for ${value} days? The preview covers ${plural(next.chats, 'chat', 'chats')} and ${plural(next.examples, 'kept reply', 'kept replies')}. The original chats will be deleted. Existing adapters are unchanged.`,
          () => api.patch('/api/memory/settings', { keepChatsDays: value, compactionPreview: next.token }));
      } catch (error) { if (generation === api.workspaceGeneration) status.textContent = error.message; return; }
    }
    if (await call(() => api.patch('/api/memory/settings', { keepChatsDays: value }), () => 'Saved.')) await load();
  });
  now.addEventListener('click', () => {
    const previewToken = archive.preview.token;
    if (!previewToken) return;
    ask(dueText() + ' Compact now?', () => api.post('/api/memory/archive/compact', { previewToken }));
  });
  confirmNo.addEventListener('click', () => { pending = null; confirm.hidden = true; render(); });
  confirmYes.addEventListener('click', async () => {
    const action = pending;
    pending = null; confirm.hidden = true;
    const result = action && await call(action, done => Number.isInteger(done?.compacted) ? `Compacted ${plural(done.compacted, 'chat', 'chats')}.` : 'Saved.');
    if (result) await load(); else render();
  });
  api.onWorkspaceChange?.(() => {
    archive = emptyArchive();
    pending = open = null;
    busy = false;
    confirm.hidden = true;
    status.textContent = '';
    render();
  });
  render();
  return { element, load, heading, current: () => archive };
}
