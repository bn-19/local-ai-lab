import { element as el } from './dashboard.js';
import { icons } from './sidebar.js';
import { lastUsedLabel } from './models-index.js';

const openLabel = model => model.kind === 'tool' ? 'Open tool' : model.kind === 'report' ? 'Use report'
  : model.chatCount ? 'Open latest chat' : null;
const iconFor = kind => (kind === 'report' ? icons.report : kind === 'tool' ? icons.tool : icons.model)();

/** The Models page: one card per model, or a plain empty state. */
export function modelsPage({ onOpenModel = () => {}, onCreateTool = null, onMonthlyReport = null, now = () => Date.now() } = {}) {
  const createTool = el('button', {type:'button', class:'secondary', onClick:() => onCreateTool?.()}, 'Create a tool');
  const monthly = el('button', {type:'button', class:'secondary', onClick:() => onMonthlyReport?.()}, 'Monthly CSV report');
  const actions = el('div', {class:'models-actions'}, createTool, monthly);
  const grid = el('ul', {class:'model-grid', role:'list'});
  const emptyCreate = el('button', {type:'button', class:'primary', onClick:() => onCreateTool?.()}, 'Create a tool');
  const emptyMonthly = el('button', {type:'button', class:'secondary', onClick:() => onMonthlyReport?.()}, 'Monthly CSV report');
  const empty = el('section', {class:'models-empty', hidden:true, 'aria-labelledby':'models-empty-title'},
    el('span', {class:'models-empty-icon', 'aria-hidden':'true'}, icons.model()),
    el('h2', {id:'models-empty-title'}, 'No models yet'),
    el('p', {}, 'A model is made for one job, like drafting email replies or a monthly sales report. It runs on this Mac and keeps its chats together.'),
    el('div', {class:'models-actions'}, emptyCreate, emptyMonthly));
  const element = el('div', {class:'models-page'},
    el('header', {class:'models-header'}, el('div', {}, el('h1', {id:'models-heading'}, 'Models'),
      el('p', {class:'heading-note'}, 'Models made for your work. They run on this Mac.')), actions),
    grid, empty);
  function card(model) {
    const label = openLabel(model);
    const chats = model.chatCount === 1 ? '1 chat' : `${model.chatCount} chats`;
    return el('li', {class:'model-card', 'data-model-key':model.key, 'data-kind':model.kind},
      el('div', {class:'model-card-head'},
        el('span', {class:'model-card-icon', 'aria-hidden':'true'}, iconFor(model.kind)),
        el('div', {}, el('h2', {}, model.name), el('p', {class:'model-card-kind'}, model.kindLabel))),
      model.description ? el('p', {class:'model-card-description'}, model.description) : null,
      el('p', {class:'model-card-meta'}, el('span', {}, lastUsedLabel(model.lastUsed, now())), el('span', {'aria-hidden':'true'}, '·'), el('span', {}, chats)),
      label ? el('div', {class:'model-card-actions'}, el('button', {type:'button', class:'secondary', 'aria-label':label + ' · ' + model.name, onClick:() => onOpenModel(latest.get(model.key) || model)}, label)) : null);
  }
  let signature = '', latest = new Map();
  // Polls arrive every few seconds; rebuild only when what is shown changes,
  // so a focused card button keeps focus.
  function update(models = [], { canCreateTool = true, canMonthlyReport = true } = {}) {
    latest = new Map(models.map(model => [model.key, model]));
    const next = JSON.stringify([canCreateTool, canMonthlyReport, models.map(model =>
      [model.key, model.name, model.kind, model.description, model.chatCount, lastUsedLabel(model.lastUsed, now()), openLabel(model)])]);
    if (next === signature) return;
    signature = next;
    createTool.hidden = emptyCreate.hidden = !onCreateTool || !canCreateTool;
    monthly.hidden = emptyMonthly.hidden = !onMonthlyReport || !canMonthlyReport;
    actions.hidden = !models.length || (createTool.hidden && monthly.hidden);
    grid.replaceChildren(...models.map(card));
    grid.hidden = !models.length;
    empty.hidden = models.length > 0;
  }
  update([]);
  return { element, update };
}
