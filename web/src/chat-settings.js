import { element as el } from './dashboard.js';

// The compact "This chat" block at the end of the chat drawer (after pins,
// summaries and recalled passages): whether this chat recalls earlier chats
// and saved notes, an older free-text model note (only when one exists), New
// chat with this setup, and Delete this chat. Saved notes now live in
// Settings › Personalisation and on each model's page.
let deleteDialogCount = 0;

export function chatSettings(api, { openChat, deleted }) {
  const heading = el('h3', { class: 'chat-settings-title' }, 'Memory and actions');
  const body = el('div', { class: 'chat-settings-body' });
  const element = el('section', { class: 'chat-settings', hidden: true, 'aria-label': 'Memory and actions' }, heading, body);
  let deleting = false;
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
  const confirm = el('button', { type: 'button', class: 'danger' }, 'Permanently delete chat');
  const cancel = el('button', { type: 'button', class: 'secondary', autofocus: true }, 'Cancel');
  const deletionError = el('p', { role: 'status' });
  const titleId = 'chat-delete-title-' + (++deleteDialogCount);
  const warning = el('dialog', { class: 'chat-settings-confirm', 'aria-labelledby': titleId, 'aria-describedby': titleId + '-detail' },
    el('h3', { id: titleId }, 'Delete this chat?'),
    el('p', { id: titleId + '-detail' }, 'The chat and its saved messages and pictures will be deleted. Model weights and saved memory are kept.'),
    el('div', { class: 'chat-delete-actions' }, cancel, confirm), deletionError);
  function dismissDeletion({ restore = true } = {}) {
    if (!warning.hasAttribute('open')) return;
    if (typeof warning.close === 'function') warning.close();
    else warning.removeAttribute('open');
    if (restore) remove.focus();
  }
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
          ? 'Memory across chats is off in Settings, under Account.'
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
    if (remove.disabled || warning.hasAttribute('open')) return;
    deletionError.textContent = '';
    if (typeof warning.showModal === 'function') warning.showModal();
    else warning.setAttribute('open', '');
    cancel.focus();
  });
  cancel.addEventListener('click', () => { if (!deleting) dismissDeletion(); });
  warning.addEventListener('cancel', event => {
    event.preventDefault();
    if (!deleting) dismissDeletion();
  });
  warning.addEventListener('keydown', event => {
    if (event.key !== 'Tab') return;
    event.preventDefault();
    if (deleting) return;
    (document.activeElement === cancel ? confirm : cancel).focus();
  });
  confirm.addEventListener('click', async () => {
    if (!warning.hasAttribute('open') || confirm.disabled || !target) return;
    const stamp = version;
    deleting = busy = true;
    cancel.disabled = true;
    deletionError.textContent = '';
    disabled();
    try {
      await api.post('/api/conversations/' + target.id + '/delete', { confirm: true });
      if (stamp !== version) return;
      dismissDeletion({ restore:false });
      deleted();
      await api.get('/api/state');
    } catch (error) {
      if (stamp === version) {
        const showing = warning.hasAttribute('open');
        (showing ? deletionError : message).textContent = error.message;
        if (showing) { cancel.disabled = false; cancel.focus(); }
      }
    } finally {
      if (stamp === version) {
        deleting = busy = cancel.disabled = false;
        disabled();
      }
    }
  });
  function update(task, active) {
    working = active;
    const key = task && [task.id, task.model?.id, task.prepared?.binding?.fingerprint].join('/');
    if (key !== identity) {
      target = task;
      identity = key;
      version++;
      loaded = busy = deleting = cancel.disabled = false;
      dismissDeletion({ restore:false });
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
