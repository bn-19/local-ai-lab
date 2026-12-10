import { element as el } from './dashboard.js';
import { icons } from './sidebar.js';
import { lastUsedLabel } from './models-index.js';

// The model page (redesign phase 3) and the delete confirmation shared with
// the Models page cards. Every figure comes from the companion: sizes and the
// space a deletion frees are measured file sizes, never estimates made here.
// Model names, purposes and chat titles are untrusted text (textContent only).

/** Bytes for people: 2.4 GB, 380 MB, 12 KB, 10 bytes. */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return 'Unknown';
  const units = [[1e9, 'GB'], [1e6, 'MB'], [1e3, 'KB']];
  for (const [size, unit] of units) if (bytes >= size) {
    const value = bytes / size;
    return (value >= 100 ? Math.round(value) : Math.round(value * 10) / 10).toLocaleString() + ' ' + unit;
  }
  return bytes === 1 ? '1 byte' : bytes.toLocaleString() + ' bytes';
}
const exactBytes = bytes => Number.isFinite(bytes) ? bytes.toLocaleString() + ' bytes' : '';
export const statusLabel = status => ({ saved: 'Saved', 'in-use': 'In use', deleting: 'Deleting' })[status] || 'In use';
const iconFor = kind => (kind === 'report' ? icons.report : kind === 'tool' ? icons.tool : icons.model)();
const chatCount = count => count === 1 ? '1 chat' : `${count} chats`;
export const canStartChat = model => ['chat', 'profile'].includes(model?.kind);
export const openLabel = model => model?.kind === 'tool' ? 'Open tool' : model?.kind === 'report' ? 'Use report' : null;

let confirmSeq = 0;
/**
 * The delete step, inside the page or a card (never a browser confirm()).
 * Shows the exact space freed for the chosen option, what is kept and why,
 * and a Keep chats / Delete chats too choice that defaults to keep.
 */
export function deleteConfirm(api, model, { onDeleted = () => {}, onCancel = () => {} } = {}) {
  const uid = 'model-delete-' + (++confirmSeq);
  const title = el('h3', { class: 'model-delete-title', id: uid + '-title' }, 'Delete ' + model.name + '?');
  const freed = el('p', { class: 'model-delete-freed' }, 'Measuring the space on this Mac…');
  const kept = el('ul', { class: 'model-delete-kept', hidden: true });
  const keepChats = el('input', { type: 'radio', name: uid + '-chats', id: uid + '-keep', value: 'keep', checked: true });
  const dropChats = el('input', { type: 'radio', name: uid + '-chats', id: uid + '-drop', value: 'delete' });
  keepChats.checked = true; dropChats.checked = false;
  const chats = model.chatIds?.length || 0;
  const choice = el('fieldset', { class: 'model-delete-choice', hidden: !chats },
    el('legend', {}, 'Chats in this model'),
    el('label', { for: keepChats.id }, keepChats, el('span', {}, el('strong', {}, 'Keep chats'), el('small', {}, 'They stay readable and can continue with a base model.'))),
    el('label', { for: dropChats.id }, dropChats, el('span', {}, el('strong', {}, 'Delete chats too'), el('small', {}, chatCount(chats) + ' will be deleted from this Mac.'))));
  const confirm = el('button', { type: 'button', class: 'danger', disabled: true }, 'Delete model');
  const cancel = el('button', { type: 'button', class: 'text-button' }, 'Cancel');
  const status = el('p', { class: 'model-delete-status', role: 'status' });
  const element = el('section', { class: 'model-delete', 'aria-labelledby': title.id }, title,
    el('p', { class: 'model-delete-note' }, 'Deleting removes this model’s tuned weights and run files from this Mac. Base models other models or chats use are kept.'),
    freed, kept, choice, el('div', { class: 'model-delete-actions' }, confirm, cancel), status);
  let preview = null, busy = false;
  const dropping = () => dropChats.checked === true;
  const option = () => preview?.[dropping() ? 'deleteChats' : 'keepChats'];
  function render() {
    const current = option();
    if (!current) return;
    freed.textContent = current.freedBytes > 0 ? 'Frees ' + formatBytes(current.freedBytes) + ' on this Mac' : 'Frees no space on this Mac: nothing here is only this model’s';
    freed.title = exactBytes(current.freedBytes);
    kept.replaceChildren(...(current.kept || []).map(item => el('li', {}, 'Kept · ' + (item.detail || item.name) + (item.bytes ? ' · ' + formatBytes(item.bytes) : ''))));
    kept.hidden = !current.kept?.length;
    confirm.textContent = current.freedBytes > 0 ? 'Delete and free ' + formatBytes(current.freedBytes) : 'Delete model';
    confirm.disabled = busy || Boolean(current.blockedBy?.length);
    if (current.blockedBy?.length) status.textContent = 'This model is in use by work on this Mac. Wait for it to finish, then try again.';
  }
  for (const input of [keepChats, dropChats]) input.addEventListener('change', render);
  cancel.addEventListener('click', () => { if (!busy) onCancel(); });
  confirm.addEventListener('click', async () => {
    if (busy || confirm.disabled) return;
    busy = true; confirm.disabled = cancel.disabled = keepChats.disabled = dropChats.disabled = true;
    status.textContent = 'Deleting…';
    try {
      const result = await api.post('/api/models/' + model.id + '/delete', { deleteChats: dropping() });
      status.textContent = '';
      onDeleted(result);
    } catch (error) {
      status.textContent = error.message;
      busy = false; cancel.disabled = keepChats.disabled = dropChats.disabled = false; render();
    }
  });
  (async () => {
    try {
      preview = model.deletePreview || (await api.get('/api/models/' + model.id)).deletePreview;
      if (!preview) throw Error('This companion did not report the space a deletion frees.');
      render();
    } catch (error) { freed.textContent = 'The space this frees is unavailable: ' + error.message; }
  })();
  return { element, focus: () => (chats ? keepChats : confirm.disabled ? cancel : confirm).focus() };
}

/**
 * A model's page: name (inline rename), purpose, base model, status, size on
 * disk, last used, its chats, New chat in this model, Save model and Delete.
 */
export function modelPage(api, { onOpenChat = () => {}, onNewChat = () => {}, onOpenTool = () => {}, onBack = () => {}, onDeleted = () => {}, onChanged = () => {}, now = () => Date.now() } = {}) {
  const back = el('button', { type: 'button', class: 'text-button model-page-back', onClick: () => onBack() }, '← Models');
  const heading = el('h1', { id: 'model-page-title', tabindex: '-1' });
  const purpose = el('p', { class: 'model-page-purpose' });
  const rename = el('button', { type: 'button', class: 'text-button' }, 'Rename');
  const nameField = el('input', { id: 'model-name-field', maxlength: 60, required: true, autocomplete: 'off' });
  const purposeField = el('textarea', { id: 'model-purpose-field', rows: 2, maxlength: 300 });
  const saveName = el('button', { type: 'submit', class: 'primary' }, 'Save');
  const cancelName = el('button', { type: 'button', class: 'text-button' }, 'Cancel');
  const renameForm = el('form', { class: 'model-rename', hidden: true },
    el('label', { for: nameField.id }, 'Name'), nameField, el('label', { for: purposeField.id }, 'What it’s for'), purposeField,
    el('div', { class: 'model-page-actions' }, saveName, cancelName));
  const icon = el('span', { class: 'model-card-icon', 'aria-hidden': 'true' });
  const newChat = el('button', { type: 'button', class: 'primary' }, 'New chat in this model');
  const openTool = el('button', { type: 'button', class: 'primary', hidden: true });
  const save = el('button', { type: 'button', class: 'secondary' }, 'Save model');
  const remove = el('button', { type: 'button', class: 'secondary danger-text' }, 'Delete model');
  const facts = el('dl', { class: 'model-page-facts' });
  const chats = el('ul', { class: 'model-page-chats', role: 'list' });
  const noChats = el('p', { class: 'muted' }, 'No chats yet.');
  const confirmSlot = el('div', { class: 'model-page-confirm' });
  const status = el('p', { class: 'model-page-status', role: 'status' });
  const element = el('article', { class: 'model-page', 'aria-labelledby': heading.id }, back,
    el('header', { class: 'model-page-header' }, icon, el('div', { class: 'model-page-title' }, el('div', { class: 'model-page-name' }, heading, rename), purpose, renameForm)),
    el('div', { class: 'model-page-actions' }, newChat, openTool, save, remove),
    confirmSlot, facts,
    el('section', { class: 'model-page-section', 'aria-labelledby': 'model-page-chats-title' }, el('h2', { id: 'model-page-chats-title' }, 'Chats'), chats, noChats),
    status);
  let model = null, version = 0, busy = false, confirmer = null;
  function render() {
    if (!model) return;
    heading.textContent = model.name;
    purpose.textContent = model.purpose || (model.kind === 'chat' ? 'A model made from your chats.' : '');
    purpose.hidden = !purpose.textContent;
    icon.replaceChildren(iconFor(model.kind));
    const unsaved = model.status === 'in-use';
    newChat.hidden = !canStartChat(model);
    openTool.hidden = !openLabel(model);
    openTool.textContent = openLabel(model) || '';
    save.hidden = !unsaved;
    remove.hidden = Boolean(confirmer);
    for (const button of [newChat, openTool, save, remove, rename]) button.disabled = busy || model.status === 'deleting';
    const base = model.baseModel;
    const rows = [
      ['Status', statusLabel(model.status) + (unsaved ? ' · not saved yet' : '')],
      ['Base model', base ? [base.id.split('/').pop(), base.revision ? String(base.revision).slice(0, 7) : null, base.shared ? 'shared with other models' : null].filter(Boolean).join(' · ') : 'None'],
      ['Size on this Mac', Number.isFinite(model.sizeBytes) ? formatBytes(model.sizeBytes) + (base?.bytes ? ' · base model ' + formatBytes(base.bytes) : '') : 'Not measured'],
      ['Last used', lastUsedLabel(model.lastUsedAt, now())],
    ];
    facts.replaceChildren(...rows.flatMap(([label, value]) => [el('dt', {}, label), el('dd', {}, value)]));
    chats.replaceChildren(...(model.chats || []).map(chat => el('li', {}, el('button', { type: 'button', class: 'model-page-chat', 'data-chat-id': chat.id, onClick: () => onOpenChat(chat.id) },
      el('span', { class: 'model-page-chat-title' }, chat.title), el('small', {}, lastUsedLabel(chat.at, now()))))));
    noChats.hidden = Boolean(model.chats?.length);
  }
  async function show(id, { focus = true } = {}) {
    const stamp = ++version;
    confirmer = null; confirmSlot.replaceChildren(); renameForm.hidden = true; status.textContent = '';
    if (!model || model.id !== id) { heading.textContent = 'Loading model…'; facts.replaceChildren(); chats.replaceChildren(); }
    try {
      const loaded = await api.get('/api/models/' + id);
      if (stamp !== version) return;
      model = loaded; render();
      if (focus) heading.focus();
    } catch (error) {
      if (stamp !== version) return;
      model = null; heading.textContent = 'Model unavailable'; status.textContent = error.message;
    }
  }
  rename.addEventListener('click', () => {
    if (!model) return;
    nameField.value = model.name; purposeField.value = model.purpose || '';
    renameForm.hidden = false; rename.hidden = true; nameField.focus();
  });
  cancelName.addEventListener('click', () => { renameForm.hidden = true; rename.hidden = false; rename.focus(); });
  renameForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || !model) return;
    const changes = {};
    if (nameField.value.trim() !== model.name) changes.name = nameField.value;
    if (purposeField.value.trim() !== (model.purpose || '')) changes.purpose = purposeField.value;
    if (!Object.keys(changes).length) { renameForm.hidden = true; rename.hidden = false; rename.focus(); return; }
    busy = true; saveName.disabled = true; status.textContent = 'Saving…';
    try {
      const updated = await api.patch('/api/models/' + model.id, changes);
      model = { ...model, ...updated, deletePreview: model.deletePreview };
      renameForm.hidden = true; rename.hidden = false; status.textContent = 'Saved.';
      onChanged(model); render(); rename.focus();
    } catch (error) { status.textContent = error.message; }
    finally { busy = false; saveName.disabled = false; render(); }
  });
  save.addEventListener('click', async () => {
    if (busy || !model) return;
    busy = true; render(); status.textContent = 'Saving model…';
    try {
      model = { ...model, ...(await api.post('/api/models/' + model.id + '/save')) };
      status.textContent = model.name + ' is saved. It stays in Models, ready for a new chat.';
      onChanged(model);
    } catch (error) { status.textContent = error.message; }
    finally { busy = false; render(); (save.hidden ? newChat.hidden ? remove : newChat : save).focus(); }
  });
  newChat.addEventListener('click', () => { if (model && !newChat.disabled) onNewChat(model); });
  openTool.addEventListener('click', () => { if (model && !openTool.disabled) onOpenTool(model); });
  remove.addEventListener('click', () => {
    if (!model || busy) return;
    confirmer = deleteConfirm(api, model, {
      onDeleted: result => { confirmer = null; confirmSlot.replaceChildren(); const name = model.name; model = null; onDeleted(result, name); },
      onCancel: () => { confirmer = null; confirmSlot.replaceChildren(); render(); remove.focus(); },
    });
    confirmSlot.replaceChildren(confirmer.element);
    render(); confirmer.focus();
  });
  return { element, show, current: () => model };
}
