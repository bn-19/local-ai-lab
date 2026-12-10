import { element as el } from './dashboard.js';
import { icons } from './sidebar.js';
import { lastUsedLabel } from './models-index.js';
import { deleteConfirm, formatBytes, statusLabel, canStartChat, openLabel as recordOpenLabel } from './model-page.js';

const legacyOpenLabel = model => model.kind === 'tool' ? 'Open tool' : model.kind === 'report' ? 'Use report'
  : model.chatCount ? 'Open latest chat' : null;
const iconFor = kind => (kind === 'report' ? icons.report : kind === 'tool' ? icons.tool : icons.model)();

/**
 * The Models page: a storage bar, one card per model, or a plain empty state.
 * With model records (features.modelLifecycle) each card offers New chat,
 * Save and Delete, and Delete confirms inside the card. Without them, cards
 * open the model's tool, report or latest chat as before.
 */
export function modelsPage({ api = null, onOpenModel = () => {}, onNewChat = () => {}, onCreateTool = null, onMonthlyReport = null,
  onDeleted = () => {}, onChanged = () => {}, now = () => Date.now() } = {}) {
  const createTool = el('button', {type:'button', class:'secondary', onClick:() => onCreateTool?.()}, 'Create a tool');
  const monthly = el('button', {type:'button', class:'secondary', onClick:() => onMonthlyReport?.()}, 'Monthly CSV report');
  const actions = el('div', {class:'models-actions'}, createTool, monthly);
  const storageText = el('p', {class:'models-storage-text'});
  const storageFill = el('span', {class:'models-storage-fill'});
  const storageBar = el('section', {class:'models-storage', 'aria-label':'Storage on this Mac', hidden:true},
    el('span', {class:'models-storage-track', 'aria-hidden':'true'}, storageFill), storageText);
  const showAll = el('button', {type:'button', class:'text-button', onClick:() => { filter = null; render(true); }}, 'Show all models');
  const filterNote = el('p', {class:'models-filter', role:'status', hidden:true}, el('span', {}, 'Showing models that are not saved'), showAll);
  const grid = el('ul', {class:'model-grid', role:'list'});
  const emptyCreate = el('button', {type:'button', class:'primary', onClick:() => onCreateTool?.()}, 'Create a tool');
  const emptyMonthly = el('button', {type:'button', class:'secondary', onClick:() => onMonthlyReport?.()}, 'Monthly CSV report');
  const empty = el('section', {class:'models-empty', hidden:true, 'aria-labelledby':'models-empty-title'},
    el('span', {class:'models-empty-icon', 'aria-hidden':'true'}, icons.model()),
    el('h2', {id:'models-empty-title'}, 'No models yet'),
    el('p', {}, 'A model is made for one job, like drafting email replies or a monthly sales report. It runs on this Mac and keeps its chats together.'),
    el('div', {class:'models-actions'}, emptyCreate, emptyMonthly));
  const status = el('p', {class:'models-status', role:'status'});
  const element = el('div', {class:'models-page'},
    el('header', {class:'models-header'}, el('div', {}, el('h1', {id:'models-heading'}, 'Models'),
      el('p', {class:'heading-note'}, 'Models made for your work. They run on this Mac.')), actions),
    storageBar, filterNote, status, grid, empty);
  let signature = '', latest = new Map(), shown = [], options = {}, filter = null;
  const confirming = new Map();

  function legacyCard(model) {
    const label = legacyOpenLabel(model);
    return el('li', {class:'model-card', 'data-model-key':model.key, 'data-kind':model.kind},
      el('div', {class:'model-card-head'},
        el('span', {class:'model-card-icon', 'aria-hidden':'true'}, iconFor(model.kind)),
        el('div', {}, el('h2', {}, model.name), el('p', {class:'model-card-kind'}, model.kindLabel))),
      model.description ? el('p', {class:'model-card-description'}, model.description) : null,
      el('p', {class:'model-card-meta'}, el('span', {}, lastUsedLabel(model.lastUsed, now())), el('span', {'aria-hidden':'true'}, '·'), el('span', {}, model.chatCount === 1 ? '1 chat' : `${model.chatCount} chats`)),
      label ? el('div', {class:'model-card-actions'}, el('button', {type:'button', class:'secondary', 'aria-label':label + ' · ' + model.name, onClick:() => onOpenModel(latest.get(model.key) || model)}, label)) : null);
  }
  function recordCard(model) {
    const record = model.record;
    const open = el('button', {type:'button', class:'model-card-open', onClick:() => onOpenModel(latest.get(model.key) || model)}, model.name);
    const meta = [lastUsedLabel(record.lastUsedAt, now()), model.chatCount === 1 ? '1 chat' : `${model.chatCount} chats`,
      Number.isFinite(record.sizeBytes) ? formatBytes(record.sizeBytes) + ' on this Mac' : null].filter(Boolean);
    const buttons = [];
    if (canStartChat(record)) buttons.push(el('button', {type:'button', class:'secondary', 'aria-label':'New chat in ' + model.name, onClick:() => onNewChat(record)}, 'New chat'));
    else if (recordOpenLabel(record)) buttons.push(el('button', {type:'button', class:'secondary', 'aria-label':recordOpenLabel(record) + ' · ' + model.name, onClick:() => onOpenModel(latest.get(model.key) || model)}, recordOpenLabel(record)));
    if (record.status === 'in-use') buttons.push(el('button', {type:'button', class:'secondary', 'aria-label':'Save ' + model.name, onClick:event => save(record, event.currentTarget)}, 'Save'));
    const remove = el('button', {type:'button', class:'text-button danger-text', 'aria-label':'Delete ' + model.name}, 'Delete');
    buttons.push(remove);
    const slot = el('div', {class:'model-card-confirm'});
    const card = el('li', {class:'model-card', 'data-model-key':model.key, 'data-model-id':record.id, 'data-kind':model.kind, 'data-status':record.status},
      el('div', {class:'model-card-head'},
        el('span', {class:'model-card-icon', 'aria-hidden':'true'}, iconFor(model.kind)),
        el('div', {}, el('h2', {}, open), el('p', {class:'model-card-kind'}, model.kindLabel + ' · ' + statusLabel(record.status)))),
      record.purpose ? el('p', {class:'model-card-description'}, record.purpose) : null,
      el('p', {class:'model-card-meta'}, ...meta.flatMap((item, index) => index ? [el('span', {'aria-hidden':'true'}, '·'), el('span', {}, item)] : [el('span', {}, item)])),
      el('div', {class:'model-card-actions'}, ...buttons), slot);
    remove.addEventListener('click', () => {
      const confirmer = deleteConfirm(api, record, {
        onDeleted: result => { confirming.delete(record.id); onDeleted(result, record.name); },
        onCancel: () => { confirming.delete(record.id); slot.replaceChildren(); remove.hidden = false; remove.focus(); },
      });
      confirming.set(record.id, confirmer);
      remove.hidden = true; slot.replaceChildren(confirmer.element); confirmer.focus();
    });
    return card;
  }
  async function save(record, button) {
    if (!api || button.disabled) return;
    button.disabled = true; status.textContent = 'Saving ' + record.name + '…';
    try {
      const saved = await api.post('/api/models/' + record.id + '/save');
      status.textContent = saved.name + ' is saved. It stays here, ready for a new chat.';
      onChanged(saved);
    } catch (error) { status.textContent = error.message; button.disabled = false; }
  }
  function render(force = false) {
    const lifecycle = Boolean(options.lifecycle);
    const visible = filter === 'unsaved' ? shown.filter(model => model.record?.status === 'in-use') : shown;
    const next = JSON.stringify([lifecycle, filter, options.canCreateTool, options.canMonthlyReport, options.storage, visible.map(model =>
      [model.key, model.name, model.kind, model.description, model.chatCount, lastUsedLabel(model.lastUsed, now()), model.record?.status, model.record?.sizeBytes, model.record?.purpose])]);
    // Polls arrive every few seconds; rebuild only when what is shown changes,
    // so a focused card button keeps focus. An open delete step is never rebuilt away.
    if (next === signature && !force) return;
    if (confirming.size && !force && visible.some(model => confirming.has(model.record?.id))) return;
    signature = next; confirming.clear();
    createTool.hidden = emptyCreate.hidden = !onCreateTool || !options.canCreateTool;
    monthly.hidden = emptyMonthly.hidden = !onMonthlyReport || !options.canMonthlyReport;
    actions.hidden = !shown.length || (createTool.hidden && monthly.hidden);
    const storage = options.storage;
    storageBar.hidden = !lifecycle || !storage || !Number.isFinite(storage.usedBytes);
    if (!storageBar.hidden) {
      storageText.textContent = formatBytes(storage.usedBytes) + ' used by Local Lab' +
        (Number.isFinite(storage.freeBytes) ? ' · ' + formatBytes(storage.freeBytes) + ' free on this Mac' : '');
      const total = storage.usedBytes + (Number.isFinite(storage.freeBytes) ? storage.freeBytes : 0);
      storageFill.style.width = total > 0 ? Math.max(1, Math.round(storage.usedBytes / total * 100)) + '%' : '0%';
    }
    filterNote.hidden = filter !== 'unsaved';
    grid.replaceChildren(...visible.map(model => lifecycle && model.record ? recordCard(model) : legacyCard(model)));
    grid.hidden = !visible.length;
    empty.hidden = shown.length > 0;
    if (filter === 'unsaved' && !visible.length) status.textContent = 'Every model is saved.';
  }
  /**
   * @param models index models (from buildModelsIndex / indexFromRecords)
   * @param {{canCreateTool?, canMonthlyReport?, lifecycle?, storage?}} next
   */
  function update(models = [], next = {}) {
    options = { canCreateTool: true, canMonthlyReport: true, ...next };
    shown = models;
    latest = new Map(models.map(model => [model.key, model]));
    render();
  }
  function setFilter(next) { filter = next === 'unsaved' ? 'unsaved' : null; render(true); }
  update([]);
  return { element, update, setFilter, filter: () => filter, status };
}
