import { loadingState, errorState } from './states.js';
import { element as el } from './dashboard.js';
import { icons } from './sidebar.js';
import { lastUsedLabel } from './models-index.js';
import { fitBadge } from './welcome.js';
import { deleteConfirm, formatBytes, sizeOnMac, statusLabel, canStartChat, openLabel as recordOpenLabel } from './model-page.js';

const legacyOpenLabel = model => model.kind === 'tool' ? 'Open tool' : model.kind === 'report' ? 'Run on a new file'
  : model.chatCount ? 'Open latest chat' : null;
const iconFor = kind => (kind === 'report' ? icons.report : kind === 'tool' ? icons.tool : icons.model)();

/**
 * The Models page: a storage bar, one card per model, or a plain empty state,
 * then "Other saved work": one-off dashboards, documents, answers and
 * monthly reports that are neither a model nor a chat.
 * With model records (features.modelLifecycle) each card offers New chat,
 * Save and Delete, and Delete confirms inside the card. Without them, cards
 * open the model's tool, report or latest chat as before.
 * New models start in a chat (redesign phase 4): the page has no separate
 * tool or report builders.
 */
export function modelsPage({ api = null, onOpenModel = () => {}, onNewChat = () => {}, onOpenWork = () => {},
  onDeleted = () => {}, onChanged = () => {}, onRetryStorage = async () => {}, now = () => Date.now() } = {}) {
  const storageText = el('p', {class:'models-storage-text'});
  const storageFill = el('span', {class:'models-storage-fill'});
  const storageBar = el('section', {class:'models-storage', 'aria-label':'Storage on this Mac', hidden:true},
    el('span', {class:'models-storage-track', 'aria-hidden':'true'}, storageFill), storageText);
  const showAll = el('button', {type:'button', class:'text-button', onClick:() => { filter = null; render(true); status.textContent = 'Showing all models.'; }}, 'Show all models');
  const filterNote = el('p', {class:'models-filter', hidden:true}, el('span', {}, 'Showing models that are not saved'), showAll);
  const grid = el('ul', {class:'model-grid', role:'list'});
  const startChat = el('button', {type:'button', class:'primary', onClick:() => onNewChat(null)}, 'Start a chat');
  const empty = el('section', {class:'models-empty', hidden:true, 'aria-labelledby':'models-empty-title'},
    el('span', {class:'models-empty-icon', 'aria-hidden':'true'}, icons.model()),
    el('h2', {id:'models-empty-title'}, 'No models yet'),
    el('p', {}, 'Describe a recurring job in a chat to make a model for it.'),
    el('div', {class:'models-actions'}, startChat));
  const workList = el('ul', {class:'other-work-list', id:'other-work-list', role:'list'});
  const workTitle = el('h2', {id:'other-work-title'}, 'Other saved work');
  const workEmpty = el('p', {class:'muted', hidden:true}, 'Finished dashboards, monthly reports and documents will appear here.');
  const work = el('section', {class:'other-work', hidden:true, 'aria-labelledby':'other-work-title'},
    workTitle, workEmpty, workList);
  // Reviewed base models and how each fits this Mac (from /api/health catalogFit).
  const fitList = el('ul', {class:'model-fit-list', role:'list'});
  const fitIntro = [el('h2', {id:'model-fit-title'}, 'Base models for this Mac'),
    el('p', {class:'muted'}, 'Reviewed models Local Lab can download. Labels are estimates from this Mac’s memory and disk, not speed tests.')];
  // Empty until there is a list, so the page reads the same without one.
  const fitSection = el('section', {class:'model-fit', hidden:true, 'aria-labelledby':'model-fit-title'});
  const status = el('p', {class:'models-status', role:'status'});
  // Waiting for the first list: card-shaped placeholders, not a spinner.
  const loading = el('div', {class:'models-loading', hidden:true}, loadingState({label:'Loading models…', lines:3, kind:'card'}));
  // Storage figures that failed to load: the real error and Try again.
  const storageError = el('div', {class:'models-storage-error', hidden:true});
  const element = el('div', {class:'models-page'},
    el('header', {class:'models-header'}, el('h1', {id:'models-heading'}, 'Models')),
    storageBar, storageError, filterNote, status, loading, grid, empty, fitSection, work);
  let signature = '', latest = new Map(), shown = [], options = {}, filter = null;
  const confirming = new Map();
  let workView = false;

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
      sizeOnMac(record.sizeBytes)].filter(Boolean);
    const buttons = [];
    const deleting = record.status === 'deleting';
    const status = statusLabel(record.status);
    const kindAndStatus = !deleting && model.kind !== 'chat' ? model.kindLabel + ' · ' + status : status;
    if (!deleting && canStartChat(record)) buttons.push(el('button', {type:'button', class:'secondary', 'aria-label':'New chat in ' + model.name, onClick:() => onNewChat(record)}, 'New chat'));
    else if (!deleting && recordOpenLabel(record)) buttons.push(el('button', {type:'button', class:'secondary', 'aria-label':recordOpenLabel(record) + ' · ' + model.name, onClick:() => onOpenModel(latest.get(model.key) || model)}, recordOpenLabel(record)));
    if (!deleting && record.status === 'in-use') buttons.push(el('button', {type:'button', class:'secondary', 'aria-label':'Save ' + model.name, onClick:event => save(record, event.currentTarget)}, 'Save'));
    const remove = deleting
      ? el('button', {type:'button', class:'secondary', 'aria-label':'Resume deleting ' + model.name}, 'Resume')
      : el('button', {type:'button', class:'text-button danger-text', 'aria-label':'Delete ' + model.name}, 'Delete');
    buttons.push(remove);
    const slot = el('div', {class:'model-card-confirm'});
    const card = el('li', {class:'model-card', 'data-model-key':model.key, 'data-model-id':record.id, 'data-kind':model.kind, 'data-status':record.status},
      el('div', {class:'model-card-head'},
        el('span', {class:'model-card-icon', 'aria-hidden':'true'}, iconFor(model.kind)),
        el('div', {}, el('h2', {}, open), el('p', {class:'model-card-kind'}, kindAndStatus))),
      record.purpose ? el('p', {class:'model-card-description'}, record.purpose) : null,
      el('p', {class:'model-card-meta'}, ...meta.flatMap((item, index) => index ? [el('span', {'aria-hidden':'true'}, '·'), el('span', {}, item)] : [el('span', {}, item)])),
      // Plain improvement progress from the companion ("v3 · learned from 12 replies").
      !deleting && record.improvement?.progress?.text ? el('p', {class:'model-card-progress'}, record.improvement.progress.text) : null,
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
    const next = JSON.stringify([lifecycle, filter, options.storage, options.work, options.catalogFit, Boolean(options.loading), options.storageError || '', visible.map(model =>
      [model.key, model.name, model.kind, model.description, model.chatCount, lastUsedLabel(model.lastUsed, now()), model.record?.status, model.record?.sizeBytes, model.record?.purpose, model.record?.improvement?.progress?.text])]);
    // Polls arrive every few seconds; rebuild only when what is shown changes,
    // so a focused card button keeps focus. An open delete step is never rebuilt away.
    if (next === signature && !force) return;
    if (confirming.size && !force && visible.some(model => confirming.has(model.record?.id))) return;
    signature = next; confirming.clear();
    startChat.hidden = options.canChat === false;
    const storage = options.storage;
    storageBar.hidden = !lifecycle || !storage || !Number.isFinite(storage.usedBytes);
    if (!storageBar.hidden) {
      const used = storage.usedBytes > 0;
      storageText.textContent = (used ? formatBytes(storage.usedBytes) + ' used by Local Lab' : 'Nothing stored yet') +
        (Number.isFinite(storage.freeBytes) ? ' · ' + formatBytes(storage.freeBytes) + ' free on this Mac' : '');
      const total = storage.usedBytes + (Number.isFinite(storage.freeBytes) ? storage.freeBytes : 0);
      // A tiny use still shows a sliver; nothing stored shows no dot at all.
      storageFill.style.width = used && total > 0 ? Math.max(1, Math.round(storage.usedBytes / total * 100)) + '%' : '0%';
      storageFill.hidden = !used;
    }
    filterNote.hidden = filter !== 'unsaved';
    grid.replaceChildren(...visible.map(model => lifecycle && model.record ? recordCard(model) : legacyCard(model)));
    grid.hidden = !visible.length;
    const waiting = Boolean(options.loading) && !shown.length;
    loading.hidden = !waiting;
    empty.hidden = waiting || shown.length > 0;
    storageError.hidden = !lifecycle || !options.storageError;
    storageError.replaceChildren(...(storageError.hidden ? [] : [errorState({ title: 'Storage figures unavailable', error: options.storageError,
      onRetry: () => onRetryStorage(), headingLevel: 2 })]));
    const fits = filter || !Array.isArray(options.catalogFit) ? [] : options.catalogFit.filter(item => item && typeof item.id === 'string');
    fitList.replaceChildren(...fits.map(fitRow));
    fitSection.replaceChildren(...(fits.length ? [...fitIntro, fitList] : []));
    fitSection.hidden = !fits.length;
    const items = filter ? [] : options.work || [];
    workList.replaceChildren(...items.map(workRow));
    work.hidden = !workView && !items.length;
    workList.hidden = !items.length;
    workEmpty.hidden = Boolean(items.length);
    if (filter === 'unsaved' && !visible.length) status.textContent = 'Every model is saved.';
  }
  function fitRow(item) {
    const size = Number.isFinite(item.downloadGB) ? item.downloadGB.toFixed(1) + ' GB download' : null;
    const detail = [item.installed ? 'On this Mac' : size, typeof item.reason === 'string' ? item.reason : null].filter(Boolean).join(' · ');
    return el('li', {class:'model-fit-row', 'data-model-id':item.id, 'data-fit':item.fit},
      el('div', {}, el('h3', {}, String(item.name || item.id)), detail ? el('p', {class:'muted'}, detail) : null),
      fitBadge(item));
  }
  function workRow(item) {
    return el('li', {class:'other-work-row', 'data-task-id':item.id, 'data-kind':item.kind},
      el('span', {class:'task-icon', 'data-kind':item.icon || item.kind, 'aria-hidden':'true'}),
      el('div', {}, el('h3', {}, el('button', {type:'button', class:'text-button other-work-open',
        'aria-label':'Open ' + item.title, onClick:() => onOpenWork(item)}, item.title)), el('p', {}, item.detail)),
      icons.chevron());
  }
  /**
   * @param models index models (from buildModelsIndex / indexFromRecords)
   * @param {{lifecycle?, storage?, storageError?: string, loading?: boolean, canChat?, work?: {id,title,detail,kind,icon}[], catalogFit?: {id,name,fit,label,reason,installed,downloadGB}[]}} next
   */
  function update(models = [], next = {}) {
    options = { ...next };
    shown = models;
    latest = new Map(models.map(model => [model.key, model]));
    render();
  }
  function setFilter(next) {
    filter = next === 'unsaved' ? 'unsaved' : null; render(true);
    if (filter) status.textContent = 'Showing models that are not saved.';
  }
  function setWorkView(host) {
    if (Boolean(host) === workView) return;
    workView = Boolean(host);
    workTitle.hidden = workView;
    work.setAttribute('aria-labelledby', workView ? 'saved-work-heading' : workTitle.id);
    (host || element).append(work);
    work.hidden = !workView && !workList.children.length;
  }
  update([]);
  return { element, setWorkView, update, setFilter, filter: () => filter, status };
}
