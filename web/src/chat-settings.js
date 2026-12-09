import { element as el } from './dashboard.js';

export function chatSettings(api, { openChat, deleted }) {
  const body = el('div', { class: 'chat-settings-body' });
  const element = el(
    'details',
    { class: 'chat-settings', hidden: true },
    el('summary', {}, 'Chat settings'),
    body,
  );
  let target,
    identity,
    version = 0,
    busy = false,
    working = false;
  const memory = el('input', { type: 'checkbox' });
  const notes = el('textarea', { rows: 3, maxlength: 2000, 'aria-label': 'Details to remember' });
  const useMemory = el('input', { type: 'checkbox', id: 'new-chat-memory' });
  const message = el('p', { role: 'status' });
  const memoryBox = el('section');
  const memorySave = el('button', { type: 'button', class: 'secondary' }, 'Save model memory');
  const copy = el('button', { type: 'button', class: 'secondary' }, 'New chat with this setup');
  const remove = el('button', { type: 'button', class: 'text-button' }, 'Delete this chat');
  const confirm = el('button', { type: 'button', class: 'secondary' }, 'Permanently delete chat');
  const cancel = el('button', { type: 'button', class: 'text-button' }, 'Cancel');
  const warning = el(
    'div',
    { hidden: true },
    el(
      'p',
      {},
      'Delete this chat and its saved turns and pictures? Model weights and separately saved model memory are kept.',
    ),
    confirm,
    cancel,
  );
  const scope = el('p');
  const memoryStatus = el('p');
  const legacy = el('input', { type: 'checkbox' });
  const earlier = el(
    'label',
    { class: 'checkbox-field' },
    legacy,
    'Include messages from before this account or from the original Mac workspace.',
  );
  let modelScope;
  const include = el(
    'label',
    { class: 'checkbox-field' },
    useMemory,
    'Let the new chat use and contribute to model memory',
  );
  memoryBox.append(
    el('h3', {}, 'Model memory'),
    scope,
    memoryStatus,
    el(
      'label',
      { class: 'checkbox-field' },
      memory,
      'Recall relevant earlier messages and my saved notes with this model',
    ),
    earlier,
    el('label', {}, 'Additional details to remember', notes),
    memorySave,
  );
  body.append(
    memoryBox,
    el('h3', {}, 'New conversation'),
    el('p', {}, 'Reuse the model and task setup with an empty history.'),
    include,
    copy,
    remove,
    warning,
    message,
  );
  let loaded = false;
  function disabled() {
    confirm.disabled = remove.disabled = busy || working;
    copy.disabled = busy || working || Boolean(target?.personalProfile);
    memory.disabled = notes.disabled = memorySave.disabled = busy || !loaded;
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
  function load() {
    if (element.open && target && !memoryBox.hidden && !loaded)
      void action(async (url, current) => {
        const value = await api.get(url + '/memory');
        if (!current()) return;
        modelScope = value.scope;
        memory.checked = value.enabled;
        notes.value = value.notes;
        loaded = true;
        earlier.hidden = !value.hasEarlierChats;
        legacy.checked = value.includeEarlierChats === true;
        memoryStatus.textContent = !value.useInChat
          ? 'This private chat neither uses nor contributes to cross-chat memory.'
          : value.accountAllows === false
            ? 'Cross-chat memory is off in Account & storage.'
            : '';
      });
  }
  element.addEventListener('toggle', () => {
    if (!element.open) loaded = false;
    else load();
  });
  memorySave.addEventListener('click', () =>
    action(async (url, current) => {
      await api.post(url + '/memory', {
        enabled: memory.checked === true,
        notes: notes.value,
        ...(modelScope ? { scope: modelScope, includeEarlierChats: legacy.checked === true } : {}),
      });
      if (current()) message.textContent = 'Model memory saved on this Mac.';
    }),
  );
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
      element.open = false;
      warning.hidden = true;
      message.textContent = memoryStatus.textContent = notes.value = '';
      memory.checked = false;
      useMemory.checked = true;
      const supported = !task?.personalProfile && task?.model?.runtime !== 'none' && ['general', 'email'].includes(task?.recipeKind);
      if(task?.personalProfile)message.textContent='This profile uses approved preferences only, never other-chat memory. Use New chat and choose the profile explicitly.';
      memoryBox.hidden = include.hidden = !supported;
      scope.textContent = task
        ? 'For your local account and ' +
          task.model.id +
          (task.prepared?.binding?.adapter ? ' with this adapter.' : '.')
        : '';
    }
    element.hidden = !task;
    disabled();
  }
  return { element, update };
}
