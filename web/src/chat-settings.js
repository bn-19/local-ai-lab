import { element as el } from './dashboard.js';

// The compact "This chat" block at the end of the chat drawer (after pins,
// summaries and recalled passages): whether this chat recalls earlier chats
// and saved notes, an older free-text model note (only when one exists), New
// chat with this setup, and Delete this chat. Saved notes now live in
// Settings › Personalisation and on each model's page.
export function chatSettings(api, { openChat, deleted }) {
  const heading = el('h3', { class: 'chat-settings-title' }, 'This chat');
  const body = el('div', { class: 'chat-settings-body' });
  const element = el('section', { class: 'chat-settings', hidden: true, 'aria-label': 'This chat' }, heading, body);
  let target,
    identity,
    version = 0,
    busy = false,
    working = false,
    loaded = false,
    saved = { notes: '' };
  const memory = el('input', { type: 'checkbox' });
  const notes = el('textarea', { rows: 3, maxlength: 2000, 'aria-label': 'Older model note' });
  const useMemory = el('input', { type: 'checkbox', id: 'new-chat-memory' });
  const message = el('p', { class: 'chat-settings-status', role: 'status' });
  const memoryBox = el('div', { class: 'chat-settings-memory' });
  const memorySave = el('button', { type: 'button', class: 'secondary' }, 'Save older note');
  const copy = el('button', { type: 'button', class: 'secondary' }, 'New chat with this setup');
  const remove = el('button', { type: 'button', class: 'text-button danger-text' }, 'Delete this chat');
  const confirm = el('button', { type: 'button', class: 'secondary' }, 'Permanently delete chat');
  const cancel = el('button', { type: 'button', class: 'text-button' }, 'Cancel');
  const warning = el(
    'div',
    { class: 'chat-settings-confirm', hidden: true },
    el('p', {}, 'Delete this chat and its saved turns and pictures? Model weights and saved memory are kept.'),
    confirm,
    cancel,
  );
  const memoryStatus = el('p', { class: 'muted', hidden: true });
  const legacy = el('input', { type: 'checkbox' });
  const earlier = el('label', { class: 'checkbox-field' }, legacy, 'Include messages from before this account or from the original Mac workspace.');
  // The free-text note from before About you and model memory. Shown only
  // when this model has one, so nothing typed earlier is lost.
  const older = el(
    'details',
    { class: 'chat-older-note', hidden: true },
    el('summary', {}, 'Older model note'),
    el('p', { class: 'muted' }, 'Written before About you. Replies with this model still use it. New notes belong in Settings › Personalisation.'),
    notes,
    memorySave,
  );
  const include = el('label', { class: 'checkbox-field' }, useMemory, 'Let the new chat use and contribute to memory');
  memoryBox.append(
    memoryStatus,
    el('label', { class: 'checkbox-field' }, memory, 'Recall relevant earlier messages and saved notes in this chat'),
    earlier,
    older,
  );
  body.append(
    memoryBox,
    include,
    el('div', { class: 'chat-settings-actions' }, copy, remove),
    warning,
    message,
  );
  let modelScope;
  function disabled() {
    confirm.disabled = remove.disabled = busy || working;
    copy.disabled = busy || working || Boolean(target?.personalProfile);
    memory.disabled = legacy.disabled = notes.disabled = memorySave.disabled = busy || !loaded;
  }
  async function action(work) {
    if (!target || busy) return;
    const stamp = version;
    busy = true;
    message.textContent = '';
    disabled();
    try {
      await work('/api/conversations/' + target.id, () => version === stamp);
    } catch (error) {
      if (version === stamp) message.textContent = error.message;
    } finally {
      if (version === stamp) {
        busy = false;
        disabled();
      }
    }
  }
  /** Read this chat's memory settings (when the drawer opens). */
  function load() {
    if (!target || memoryBox.hidden || loaded) return;
    void action(async (url, current) => {
      const value = await api.get(url + '/memory');
      if (!current()) return;
      modelScope = value.scope;
      memory.checked = value.enabled === true;
      saved = { notes: typeof value.notes === 'string' ? value.notes : '' };
      notes.value = saved.notes;
      older.hidden = !saved.notes;
      loaded = true;
      earlier.hidden = !value.hasEarlierChats;
      legacy.checked = value.includeEarlierChats === true;
      // Only a private chat says so; an ordinary chat shows no line here.
      memoryStatus.textContent = value.useInChat === false
        ? 'This private chat neither uses nor contributes to memory.'
        : value.accountAllows === false
          ? 'Memory across chats is off in Account & storage.'
          : '';
      memoryStatus.hidden = !memoryStatus.textContent;
    });
  }
  const saveMemory = done => action(async (url, current) => {
    await api.post(url + '/memory', {
      enabled: memory.checked === true,
      notes: notes.value,
      ...(modelScope ? { scope: modelScope, includeEarlierChats: legacy.checked === true } : {}),
    });
    saved = { notes: notes.value.trim() };
    if (current()) message.textContent = done;
  });
  memory.addEventListener('change', () => saveMemory(memory.checked ? 'This chat recalls earlier messages and saved notes.' : 'This chat no longer recalls earlier messages or saved notes.'));
  legacy.addEventListener('change', () => saveMemory('Saved on this Mac.'));
  memorySave.addEventListener('click', () => saveMemory('Older note saved on this Mac.'));
  copy.addEventListener('click', () =>
    action(async (url, current) => {
      const next = await api.post(url + '/new', { useModelMemory: useMemory.checked === true });
      if (current()) {
        openChat(next);
        await api.get('/api/state');
      }
    }),
  );
  remove.addEventListener('click', () => {
    warning.hidden = false;
    confirm.focus();
  });
  cancel.addEventListener('click', () => {
    warning.hidden = true;
    remove.focus();
  });
  confirm.addEventListener('click', () =>
    action(async (url, current) => {
      await api.post(url + '/delete', { confirm: true });
      if (current()) {
        deleted();
        await api.get('/api/state');
      }
    }),
  );
  function update(task, active) {
    working = active;
    const key = task && [task.id, task.model?.id, task.prepared?.binding?.fingerprint].join('/');
    if (key !== identity) {
      target = task;
      identity = key;
      version++;
      loaded = busy = false;
      warning.hidden = true;
      older.hidden = true;
      older.open = false;
      message.textContent = memoryStatus.textContent = notes.value = '';
      memoryStatus.hidden = true;
      saved = { notes: '' };
      memory.checked = false;
      useMemory.checked = true;
      const supported = !task?.personalProfile && task?.model?.runtime !== 'none' && ['general', 'email'].includes(task?.recipeKind);
      if(task?.personalProfile)message.textContent='This profile uses approved preferences only, never other-chat memory. Use New chat and choose the profile explicitly.';
      memoryBox.hidden = include.hidden = !supported;
    }
    element.hidden = !task;
    disabled();
  }
  return { element, update, load };
}
