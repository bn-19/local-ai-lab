import { element as el } from './dashboard.js';
import { chatRows } from './chat-history.js';
import { buildModelsIndex, filterModelsIndex, groupByDate } from './models-index.js';

const svg = (paths) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [key, value] of Object.entries({viewBox:'0 0 20 20', 'aria-hidden':'true', fill:'none', stroke:'currentColor',
    'stroke-width':'1.5', 'stroke-linecap':'round', 'stroke-linejoin':'round', class:'sidebar-icon'})) node.setAttribute(key, value);
  for (const d of paths) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d); node.append(path);
  }
  return node;
};
export const icons = {
  compose: () => svg(['M11.5 3.5H5a1.5 1.5 0 0 0-1.5 1.5v10A1.5 1.5 0 0 0 5 16.5h10a1.5 1.5 0 0 0 1.5-1.5V8.5', 'M14.2 2.8a1.4 1.4 0 0 1 2 2L10 11l-2.6.6L8 9z']),
  search: () => svg(['M9 15A6 6 0 1 0 9 3a6 6 0 0 0 0 12zM13.5 13.5 17 17']),
  chevron: () => svg(['M7.5 5l5 5-5 5']),
  plus: () => svg(['M10 4.5v11M4.5 10h11']),
  model: () => svg(['M10 2.8 16.2 6.4v7.2L10 17.2l-6.2-3.6V6.4z', 'M3.8 6.4 10 10l6.2-3.6M10 10v7.2']),
  report: () => svg(['M3.5 3.5v13h13', 'M6.5 12.5l3-3.5 2.5 2 4-5']),
  tool: () => svg(['M4 4h5v5H4zM11 4h5v5h-5zM4 11h5v5H4zM11 11h5v5h-5z']),
};
const modelIcon = kind => (kind === 'report' ? icons.report : kind === 'tool' ? icons.tool : icons.model)();

/**
 * The sidebar's chat and model lists: New chat, Search, Models (expandable,
 * with their chats) and Recent chats grouped by day. Rows keep their DOM
 * identity across updates so focus and screen-reader position survive polls.
 * All text is set with textContent; chat titles are untrusted.
 */
export function chatSidebar({ onOpenChat = () => {}, onNewChat = () => {}, onOpenModel = () => {}, onNewModel = null, now = () => Date.now() } = {}) {
  const newChat = el('button', {type:'button', class:'sidebar-item new-chat', id:'new-chat', onClick:() => onNewChat()}, icons.compose(), el('span', {}, 'New chat'));
  const search = el('input', {type:'search', id:'sidebar-search', placeholder:'Search chats', 'aria-label':'Search chats', autocomplete:'off', spellcheck:'false'});
  const searchBox = el('div', {class:'sidebar-search'}, icons.search(), search);
  const savedWork = el('button', {type:'button', class:'sidebar-item', 'data-view':'saved-work'}, icons.report(), el('span', {}, 'Saved work'));
  const modelsList = el('ul', {class:'sidebar-models', role:'list'});
  const newModel = onNewModel ? el('button', {type:'button', class:'sidebar-item sidebar-new-model', onClick:() => onNewModel()}, icons.plus(), el('span', {}, 'New model')) : null;
  const modelsHeading = el('button', {type:'button', class:'sidebar-heading', 'data-view':'models'}, 'Models');
  const modelsSection = el('section', {class:'sidebar-section', 'aria-labelledby':'sidebar-models-title'},
    el('h2', {id:'sidebar-models-title', class:'sidebar-section-title'}, modelsHeading), modelsList, newModel);
  const recentGroups = el('div', {class:'sidebar-groups'});
  const recentSection = el('section', {class:'sidebar-section', 'aria-labelledby':'sidebar-recent-title'},
    el('h2', {id:'sidebar-recent-title', class:'sidebar-section-title'}, 'Recent chats'), recentGroups);
  // Always rendered (a live region that is toggled hidden can lose its
  // announcement); empty text collapses it.
  const empty = el('p', {class:'sidebar-empty', role:'status'});
  const nav = el('nav', {class:'sidebar-nav', 'aria-label':'Models and chats'}, modelsSection, recentSection, empty);
  const element = el('div', {class:'sidebar-chats'}, newChat, el('label', {class:'sr-only', for:'sidebar-search'}, 'Search chats'), searchBox, savedWork, nav);
  const chatNodes = new Map(), modelNodes = new Map(), groupNodes = new Map();
  const expanded = new Set();
  let snapshot = {}, submissions = [], current = null, currentModel = null, autoExpanded = null, index = {models:[], recent:[]}, modelListSeq = 0;

  // A chat that belongs to a model is listed under its model and in Recent, so
  // each list keeps its own node for it (scope 'model' or 'recent').
  function chatNode(row, scope) {
    const key = scope + ':' + row.id;
    let node = chatNodes.get(key);
    if (!node) {
      const title = el('span', {class:'sidebar-chat-title'});
      const model = el('small', {class:'sidebar-chat-model', hidden:true});
      const status = el('small', {class:'sidebar-chat-status'});
      // A chat in a model shows the model on a second, smaller line, so the
      // title keeps the full width.
      const text = el('span', {class:'sidebar-chat-text'}, title, model);
      const button = el('button', {type:'button', class:'sidebar-item sidebar-chat', 'data-chat-id':row.id, onClick:() => onOpenChat(row.id)}, text, status);
      node = el('li', {}, button); chatNodes.set(key, node);
    }
    const button = node.firstElementChild, [text, status] = button.children, [title, model] = text.children;
    const modelName = scope === 'recent' ? row.modelName || '' : '';
    if (title.textContent !== row.title) title.textContent = row.title;
    if (model.textContent !== modelName) model.textContent = modelName;
    model.hidden = !modelName;
    button.classList.toggle('has-model', Boolean(modelName));
    if (status.textContent !== row.status) status.textContent = row.status;
    button.setAttribute('aria-label', [row.title, modelName, row.status].filter(Boolean).join(' · '));
    button.title = modelName ? row.title + ' · ' + modelName : row.title;
    if (current === row.id) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
    button.dataset.status = row.state;
    return node;
  }
  function place(parent, nodes) {
    nodes.forEach((node, position) => { if (parent.children[position] !== node) parent.insertBefore(node, parent.children[position] || null); });
    while (parent.children.length > nodes.length) parent.lastElementChild.remove();
  }
  function modelNode(model, searching) {
    let node = modelNodes.get(model.key);
    if (!node) {
      // Ids only ever increase, so a removed model never frees an id that a
      // later model would then share with a still-present one.
      const listId = 'sidebar-model-' + (++modelListSeq);
      const toggle = el('button', {type:'button', class:'sidebar-disclosure', 'aria-controls':listId, 'aria-expanded':'false'}, icons.chevron());
      const name = el('span', {class:'sidebar-model-name'});
      const open = el('button', {type:'button', class:'sidebar-item sidebar-model-open', 'data-model-key':model.key}, el('span', {class:'sidebar-model-icon'}), name);
      const chats = el('ul', {class:'sidebar-model-chats', id:listId, role:'list', hidden:true});
      const none = el('li', {class:'sidebar-muted'}, 'No chats yet');
      node = {item: el('li', {class:'sidebar-model', 'data-model-key':model.key}, el('div', {class:'sidebar-model-row'}, toggle, open), chats), toggle, open, name, chats, none, model};
      toggle.addEventListener('click', () => { if (expanded.has(node.model.key)) expanded.delete(node.model.key); else expanded.add(node.model.key); render(); });
      open.addEventListener('click', () => onOpenModel(node.model));
      modelNodes.set(model.key, node);
    }
    node.model = model;
    if (node.name.textContent !== model.name) node.name.textContent = model.name;
    if (node.open.dataset.kind !== model.kind) { node.open.dataset.kind = model.kind; node.open.firstElementChild.replaceChildren(modelIcon(model.kind)); }
    node.open.setAttribute('aria-label', model.name + ' · ' + model.kindLabel + ' · ' + model.chatCount + (model.chatCount === 1 ? ' chat' : ' chats'));
    node.open.title = model.name;
    if (currentModel === model.key) node.open.setAttribute('aria-current', 'page'); else node.open.removeAttribute('aria-current');
    const isOpen = searching || expanded.has(model.key);
    node.toggle.setAttribute('aria-expanded', String(isOpen));
    node.toggle.setAttribute('aria-label', (isOpen ? 'Hide chats in ' : 'Show chats in ') + model.name);
    node.chats.hidden = !isOpen;
    place(node.chats, model.chats.length ? model.chats.map(row => chatNode(row, 'model')) : [node.none]);
    return node.item;
  }
  function groupNode(group) {
    let node = groupNodes.get(group.id);
    if (!node) {
      const list = el('ul', {class:'sidebar-chat-list', role:'list', 'aria-labelledby':'sidebar-group-' + group.id});
      node = {item: el('div', {class:'sidebar-group'}, el('h3', {id:'sidebar-group-' + group.id, class:'sidebar-group-title'}, group.label), list), list};
      groupNodes.set(group.id, node);
    }
    place(node.list, group.rows.map(row => chatNode(row, 'recent')));
    return node.item;
  }
  function render() {
    const query = search.value.trim();
    const searching = Boolean(query);
    const visible = filterModelsIndex(index, query);
    const matchedInModels = searching ? new Set(visible.models.flatMap(model => model.chats.map(row => row.id))) : new Set();
    const recent = visible.recent.filter(row => !matchedInModels.has(row.id));
    const shown = new Set([...recent.map(row => 'recent:' + row.id), ...visible.models.flatMap(model => model.chats.map(row => 'model:' + row.id))]);
    for (const [key, node] of chatNodes) if (!shown.has(key)) { node.remove(); chatNodes.delete(key); }
    const liveModels = new Set(index.models.map(model => model.key));
    for (const [key, node] of modelNodes) if (!liveModels.has(key)) { node.item.remove(); modelNodes.delete(key); }
    place(modelsList, visible.models.map(model => modelNode(model, searching)));
    modelsSection.hidden = searching && !visible.models.length;
    if (newModel) newModel.hidden = searching;
    place(recentGroups, groupByDate(recent, now()).map(groupNode));
    recentSection.hidden = !recent.length;
    const nothing = !visible.recent.length && (searching ? !visible.models.length : true);
    const message = !nothing ? '' : searching ? 'No chats match your search.' : 'Your chats will appear here.';
    if (empty.textContent !== message) empty.textContent = message;
  }
  search.addEventListener('input', render);
  search.addEventListener('keydown', event => { if (event.key === 'Escape' && search.value) { event.stopPropagation(); search.value = ''; render(); } });
  function update({snapshot: next, current: chat = null, submissions: pending = [], reset = false} = {}) {
    if (reset) { search.value = ''; expanded.clear(); autoExpanded = null; }
    snapshot = next || {}; submissions = pending; current = chat;
    index = buildModelsIndex(snapshot, chatRows(snapshot, submissions));
    // Reveal the model that holds the open chat once, without overriding a later collapse.
    const owner = current && index.models.find(model => model.chats.some(row => row.id === current));
    if (owner && autoExpanded !== current) { expanded.add(owner.key); autoExpanded = current; }
    render();
  }
  function setCurrentModel(key) { if (currentModel !== key) { currentModel = key; render(); } }
  return {element, update, setCurrentModel, models: () => index.models, newChatButton: newChat, search};
}

/**
 * Desktop: a column that collapses (saved in localStorage).
 * Narrow windows (≤800px): a slide-over with a backdrop, closed by default,
 * dismissed with Escape, the backdrop, or any navigation. While it is open the
 * main content is inert.
 */
export const SIDEBAR_KEY = 'local-lab-sidebar';
export function sidebarLayout({ shell, sidebar, toggle, backdrop, content = null, storage = globalThis.localStorage, media = null }) {
  const read = () => { try { return storage?.getItem(SIDEBAR_KEY); } catch { return null; } };
  const write = value => { try { storage?.setItem(SIDEBAR_KEY, value); } catch { /* storage unavailable: keep in memory */ } };
  let desktopOpen = read() !== 'collapsed', overlayOpen = false;
  const overlay = () => Boolean(media?.matches);
  const isOpen = () => overlay() ? overlayOpen : desktopOpen;
  function apply() {
    const open = isOpen(), mode = overlay() ? 'overlay' : 'desktop';
    shell.dataset.sidebar = open ? 'open' : 'closed';
    shell.dataset.sidebarMode = mode;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Close sidebar' : 'Open sidebar');
    toggle.title = open ? 'Close sidebar' : 'Open sidebar';
    if (backdrop) backdrop.hidden = !(mode === 'overlay' && open);
    sidebar.toggleAttribute('inert', !open);
    // While the phone slide-over is open, the page behind it is out of reach.
    content?.toggleAttribute('inert', mode === 'overlay' && open);
  }
  function set(open, {focus = true} = {}) {
    if (overlay()) overlayOpen = open; else { desktopOpen = open; write(open ? 'expanded' : 'collapsed'); }
    apply();
    if (!focus) return;
    if (open && overlay()) sidebar.querySelector('button:not([hidden]):not([disabled]), input')?.focus();
    else if (!open && sidebar.contains(document.activeElement)) toggle.focus();
  }
  toggle.addEventListener('click', () => set(!isOpen()));
  backdrop?.addEventListener('click', () => set(false));
  sidebar.addEventListener('keydown', event => { if (event.key === 'Escape' && overlay() && overlayOpen) { event.preventDefault(); set(false); } });
  media?.addEventListener?.('change', () => { overlayOpen = false; apply(); });
  apply();
  return {
    isOpen, open: () => set(true), close: () => set(false), toggle: () => set(!isOpen()),
    closeOverlay() { if (overlay() && overlayOpen) set(false, {focus:false}); },
    mode: () => overlay() ? 'overlay' : 'desktop',
  };
}
