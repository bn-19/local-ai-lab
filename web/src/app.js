import {restoreAccount} from './account-return.js';
import {conversationTitle,conversationWorkspace} from './conversation.js';
import {trendWorkspace} from './trends.js';
import {toolBuilderView,savedToolView,savedBuildSetup} from './tools.js';
import {toolBuildView} from './tool-build.js';
import {accountWorkspace} from './accounts.js';
import {modelInventoryView} from './model-inventory.js';
import { LocalAPI, selectActivityTask, observeLocalActivity } from './api.js';
import { element as el, chartView, number, measureColumns, tuningResultView, statisticalInsightsView } from './dashboard.js';
import { chatSidebar, sidebarLayout } from './sidebar.js';
import { macStatus } from './mac-status.js';
import { settingsDialog, applyAppearance, readAppearance, saveAppearance } from './settings.js';
import { modelsPage } from './models-page.js';
import { modelPage, formatBytes } from './model-page.js';
const $ = id => document.getElementById(id);
const api = new LocalAPI();
applyAppearance(readAppearance());
let latestState = null, currentView = null;
// The sidebar owns the only chat list. Its callbacks resolve lazily because
// the conversation workspace feeds it.
const sidebar = chatSidebar({
  onNewChat: () => startNewChat(),
  onOpenChat: id => openChat(id),
  onOpenModel: model => openModel(model),
  onNewModel: () => { layout.closeOverlay(); newTool(); },
});
$('sidebar-slot').append(sidebar.element);
const layout = sidebarLayout({shell:document.querySelector('.shell'), sidebar:$('sidebar'), toggle:$('sidebar-toggle'), backdrop:$('sidebar-backdrop'), content:$('main'),
  media: typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 800px)') : null});
let selection=null,selectionKey='';
const preferences=()=>({priority:$('model-priority').value,allowDownload:$('allow-download').checked,...($('download-budget').value!==''?{maxDownloadGB:Number($('download-budget').value)}:{})});
const requestKey=()=>JSON.stringify([$ ('task').value.trim(),dataset?.id,preferences()]);
let health=null, dataset=null, currentTask=null, activeJob=null, timer=null, busy=false, pairing=false, epoch=0, taskLoad=0;
let displayedChat = null;
const supports = feature => health?.features?.[feature] === true;
const hasConversations = () => ['generalConversations','emailConversations','imageConversations','tripConversations','researchConversations','salesConversations'].some(supports);
const lifecycle = () => api.connected && supports('modelLifecycle');
const mac = macStatus({chip:$('mac-status'), badge:$('connection-badge'), jobs:$('mac-jobs'), popover:$('mac-popover'),
  onConnect:()=>view('connection'), onActivity:()=>{if(!holdActiveBuild())view('activity');}, onSettings:()=>openSettings('mac', $('mac-status')),
  onOpen:()=>{ void loadModelList(); }, onReview:()=>reviewUnsaved()});
// Focus returns to the opener, or to the sidebar toggle or the page when the
// opener now sits in the closed phone slide-over.
const settings = settingsDialog($('settings-dialog'), {onSelect: tab => { if (tab === 'account') renderAccountSettings(); },
  fallbackFocus: () => [$('sidebar-toggle'), $('main')]});
const models = modelsPage({
  api,
  onOpenModel: model => openModel(model),
  onNewChat: model => startNewChat(model),
  onCreateTool: () => newTool(),
  onMonthlyReport: () => { if(!holdActiveBuild()){ trends.beginReport(); view('trends'); } },
  onDeleted: (result, name) => modelDeleted(result, name),
  onChanged: () => modelsChanged(),
});
$('models-view').append(models.element);
// GET /api/models: storage figures and the unsaved-models reminder. The model
// list itself arrives with every state poll (state.models).
let modelList = null, modelListLoad = null, modelSignature = '';
async function loadModelList() {
  if (!lifecycle()) { modelList = null; mac.setReminder(null); return null; }
  if (modelListLoad) return modelListLoad;
  const generation = epoch;
  modelListLoad = (async () => {
    try {
      const list = await api.get('/api/models');
      if (generation !== epoch) return null;
      modelList = list;
      const reminder = list.unsavedReminder;
      mac.setReminder(reminder?.count ? { count: reminder.count, bytes: formatBytes(reminder.bytes) } : null);
      renderModels();
      return list;
    } catch { return null; } finally { modelListLoad = null; }
  })();
  return modelListLoad;
}
function renderModels() {
  // Create a tool is offered wherever More › Create a tool is (older companions
  // open it as one-time tasks).
  const createTool = document.querySelector('#more-menu [data-view="workspace"]');
  models.update(sidebar.models(), {canCreateTool: Boolean(createTool && !createTool.hidden), canMonthlyReport: !api.connected || supports('csvTrends'),
    lifecycle: lifecycle(), storage: lifecycle() ? modelList?.storage : null});
  markCurrent();
}
function reviewUnsaved() {
  if (holdActiveBuild()) return;
  view('models'); models.setFilter('unsaved');
}
async function modelsChanged() {
  try { const state = await refreshSavedCount(); conversation.observe(state); } catch { /* the next poll catches up */ }
  await loadModelList();
}
function modelDeleted(result, name) {
  const freed = result?.freedBytes > 0 ? ' Freed ' + formatBytes(result.freedBytes) + ' on this Mac.' : ' No space was freed: what it used is shared.';
  toast('Deleted ' + name + '.' + freed);
  if (currentView !== 'models') view('models');
  void modelsChanged();
}
const toastBox = el('div', {id:'toast', class:'toast', role:'status', 'aria-live':'polite', hidden:true});
document.body.append(toastBox);
let toastTimer = null;
function toast(message) {
  toastBox.textContent = message; toastBox.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastBox.hidden = true; }, 8000);
}
const modelView = modelPage(api, {
  onOpenChat: id => openChat(id),
  onNewChat: model => startNewChat(model),
  onOpenTool: model => openModel({open: model.open, chats: model.chats}, {page: false}),
  onBack: () => view('models'),
  onDeleted: (result, name) => modelDeleted(result, name),
  onChanged: () => modelsChanged(),
});
$('model-view').append(modelView.element);
let shownModelId = null;
function showModelPage(id) {
  if (holdActiveBuild()) return;
  shownModelId = id;
  view('model', {focus: false});
  void modelView.show(id);
}
function openSettings(tab, from = document.activeElement) {
  if (api.connected && api.needsSignIn) { view('account'); return; }
  layout.closeOverlay(); mac.close();
  settings.open(tab, {from});
}
// The account workspace has one home: the sign-in page when sign-in is
// required, otherwise the Account tab of Settings.
function renderAccountSettings() {
  const note = $('settings-account-note');
  const available = api.connected && health?.accounts && !api.needsSignIn;
  note.hidden = Boolean(available);
  note.textContent = !api.connected ? 'Connect your Mac to manage your local account.'
    : api.needsSignIn ? 'Sign in to manage your local account.'
    : 'This companion does not use local accounts. Chats and models are saved on this Mac.';
  if (available && settings.current() === 'account') mountAccounts($('settings-account'));
}
function startNewChat(model = null) {
  if (holdActiveBuild()) return;
  if (!api.connected) { view('connection'); return; }
  view('conversation'); conversation.newChat(model?.id ? {model} : undefined);
}
function openChat(id) {
  if (holdActiveBuild()) return;
  view('conversation'); conversation.selectChat(id);
}
function openModel(model, {page = true} = {}) {
  if (holdActiveBuild()) return;
  // With model records every model has its own page.
  const id = model.record?.id || (model.chatIds ? model.id : null);
  if (page && lifecycle() && id) { showModelPage(id); return; }
  if (model.open?.type === 'task') { void run(() => openSavedTask(model.open.id)); return; }
  if (model.open?.type === 'trend') {
    const tool = latestState?.trendTools?.find(item => item.id === model.open.id);
    if (tool) { useTrendTool(tool); return; }
  }
  if (model.chats?.length) { openChat(model.chats[0].id); return; }
  view('models');
}
const conversation=conversationWorkspace(api,{
  onChatSelected: id => {
    displayedChat = id; currentTask = id; taskLoad++; selectActivityTask(id);
    if (health?.accounts?.account) void api.post('/api/accounts/last-chat', { chatId: id }).catch(error => notify(error.message, true));
  },
  chatSetupOffer:()=>api.connected && !api.needsSignIn ? health?.chatSetup : null,
  personalChats:()=>Boolean(health?.accounts),
  openCsvTrends:()=>{if(!holdActiveBuild()){trends.beginReport();view('trends');}},
  canChat:()=>supports('generalConversations'), canPlanTasks:()=>supports('taskPlanning'), canUseSalesCsv:()=>supports('salesConversations'),
  canReviewCsv:()=>supports('csvTrends'), canPlanTrip:()=>supports('tripConversations'),
  canResearch:()=>supports('researchConversations'), canFactCheck:()=>supports('chatFactChecks'), canMakeImage:()=>supports('imageConversations'),
  canDraftEmail:()=>supports('emailConversations'), canGiveFeedback:()=>supports('turnFeedback'),
  onModelsChanged:()=>modelsChanged(), onOpenModel:model=>showModelPage(model.id), onHistory:history=>{sidebar.update(history);renderModels();}, onMonthlyReport:(source,request,files)=>{
  trends.startMonthly(source,request,files);
  view('trends');
}});
$('conversation-view').append(conversation.element);
const trends=trendWorkspace(api,{onTask:id=>{currentTask=id;selectActivityTask(id);},onSaved:refreshSavedCount});$('trends-view').append(trends.element);
const toolJob=async created=>{currentTask=created.taskId;taskLoad++;selectActivityTask(currentTask);await watchJob(created.jobId,currentTask);};
const toolBuilder=toolBuilderView(api,{getDataset:()=>dataset,getCapabilities:()=>health?.features??{},onKindChange:kind=>{document.querySelector('.file-zone').hidden=kind==='email';document.querySelector('.quick-task').hidden=kind==='email';},onJob:toolJob,onError:message=>notify(message,true),onReview:reviewed=>{$('workspace-heading').hidden=reviewed;$('setup-workbench').dataset.reviewed=String(reviewed);},onBuild:async(body,context)=>{showBuild();await toolBuild.start(body,context);}});
$('tool-builder-slot').append(toolBuilder);
const toolBuild=toolBuildView(api,{
  onBusy:value=>{busy=value;updateConnection();},
  onCreated:created=>{currentTask=created.taskId;taskLoad++;selectActivityTask(currentTask);},
  onOpen:async id=>{toolBuild.dispose();$('workspace-view').removeAttribute('data-building');await run(async()=>{await loadTask(id);view('workspace');$('dashboard').querySelector('input')?.focus();$('dashboard').scrollIntoView({block:'start'});});},
  onSaved:refreshSavedCount,
  onEdit:()=>{hideBuild();toolBuilder.resetReview();$('setup-workbench').hidden=false;$('workspace-heading').hidden=false;},
  onShowSaved:()=>{view('saved');void run(renderSaved);}
});
$('setup-workbench').before(toolBuild.element);
function showBuild(){
  $('workspace-view').dataset.building='true';$('setup-workbench').hidden=true;$('workspace-heading').hidden=true;$('dashboard').hidden=true;$('job-panel').hidden=true;$('edit-setup').hidden=true;$('notice').hidden=true;
}
function hideBuild(){toolBuild.dispose();$('workspace-view').removeAttribute('data-building');}
const accounts = accountWorkspace(api, {
  authenticated: async status => {
    const adoptedChat = health?.accounts && !health.accounts.hasAccounts ? displayedChat : null;
    health.accounts = status;
    document.getElementById('protect-chats')?.remove();
    // Creating an account or signing in from Settings finishes there.
    settings.close({returnFocus:false});
    accounts.render(status); renderCompanionCompatibility(); updateConnection();
    view(hasConversations() ? 'conversation' : 'workspace');
    try {
      if (adoptedChat) await api.post('/api/accounts/last-chat', { chatId: adoptedChat });
      const saved = await api.get('/api/accounts/last-chat');
      if (saved.chatId) await openSavedTask(saved.chatId);
    } catch(error) { notify(error.message,true); }
  },
  signedOut: () => { disconnect(true); window.location.reload(); },
});
function mountAccounts(target) {
  accounts.setPlacement(target === $('settings-account') ? 'settings' : 'page');
  if (accounts.element.parentElement !== target) target.append(accounts.element);
}
mountAccounts($('account-view'));
const views=['workspace','saved','activity','connection','trends','conversation','account','models','model'];
const pageNames={workspace:'Create a tool',saved:'Your tools & tasks',activity:'Activity',trends:'CSV trends',conversation:'Conversation',account:'Account & storage',models:'Models',model:'Model'};
function notify(message, error=false) { $('notice').textContent=message; $('notice').className=error?'error':''; $('notice').hidden=false; }
function view(name, {focus = true} = {}) {
  if (api.needsSignIn && name !== 'connection') name = 'account';
  if (name === 'account') { settings.close({returnFocus:false}); mountAccounts($('account-view')); }
  currentView = name;
  views.forEach(v=>$(v+'-view').hidden=v!==name);
  const showingTool = name === 'workspace' && !$('dashboard').hidden && $('dashboard').querySelector('.saved-tool');
  markCurrent();
  layout.closeOverlay(); mac.close();
  if (focus) $('main').focus({preventScroll:true});
  $('page-name').textContent=showingTool?'Saved tool':name==='connection'?$('connection-heading').textContent:pageNames[name];
  if (name === 'models') { models.setFilter(null); renderModels(); void loadModelList(); }
}
// aria-current marks the open view; the sidebar marks the open chat or model.
function markCurrent() {
  const showingTool = currentView === 'workspace' && !$('dashboard').hidden && $('dashboard').querySelector('.saved-tool');
  const toolKey = showingTool && currentTask ? 'tool:' + currentTask : null;
  const active = toolKey && sidebar.models().some(model => model.key === toolKey) ? null : showingTool ? 'saved' : currentView === 'model' ? 'models' : currentView;
  document.querySelectorAll('[data-view]').forEach(b=>{const on=b.dataset.view===active;b.classList.toggle('active',on);if(on)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});
  sidebar.setCurrentModel(currentView === 'model' && shownModelId ? 'model:' + shownModelId : toolKey);
}
function updateConnection() {
  const accountName = api.connected ? health?.accounts?.account?.name : null;
  const accountLabel = accountName || (api.connected && api.needsSignIn ? 'Sign in' : 'Settings');
  if ($('account-link').textContent !== accountLabel) $('account-link').textContent = accountLabel;
  $('account-link').dataset.initial = accountName ? [...accountName.trim()][0]?.toLocaleUpperCase() || '' : '';
  $('account-link').setAttribute('aria-label', accountName ? accountName + ' · Settings' : accountLabel === 'Sign in' ? 'Sign in to your local account' : 'Settings');
  mac.update({connected:api.connected, machine:health?.machine?.chip || ''});
  $('settings-mac-connection').textContent = api.connected ? (api.sameOrigin ? 'Connected on this Mac' : 'Paired with your Mac') : 'Not connected';
  $('settings-mac-machine').textContent = api.connected ? [health?.machine?.chip, Number.isFinite(health?.machine?.memoryGB) ? number(health.machine.memoryGB) + ' GB memory' : null].filter(Boolean).join(' · ') || 'Not reported' : 'Not connected';
  $('settings-connect').hidden = api.connected;
  $('connection-detail').hidden = !api.connected || !$('connection-detail').textContent;
  sidebar.newChatButton.hidden = api.connected && !hasConversations();
  renderAccountSettings();
  $('csv').disabled=!api.connected || busy;
  $('create-button').textContent=api.connected?(selection&&selectionKey===requestKey()?'Run task →':'Review setup →'):'Connect your Mac ↗';
  $('create-button').disabled=busy;
  $('disconnect').disabled=!api.connected;
  $('retry-connection').disabled=!api.connected;
  const offerDownload=!api.connected && !api.sameOrigin;
  $('mac-download').hidden=!offerDownload;
  $('connection-heading').textContent=offerDownload?'Get Local Lab for Mac':'Connection to your Mac';
  $('pair-options').hidden=api.connected;
  if(!api.connected)$('pair-options').open=api.sameOrigin;
  $('connection-actions').hidden=!api.connected;
  $('pair-form').hidden=api.connected;
  $('readiness').hidden=true;
}
function renderCompanionCompatibility(){
  conversation.refreshCapabilities();
  sidebar.newChatButton.hidden = api.connected && !hasConversations();
  $('trends-nav').hidden=!api.connected||health?.features?.csvTrends!==true;trends.setConnected(api.connected&&health?.features?.csvTrends===true);
  const legacy=api.connected&&health?.features?.reusableTools!==true;
  $('tool-builder-slot').hidden=legacy;toolBuilder.refreshCapabilities();
  const quick=document.querySelector('.quick-task');if(legacy)quick.open=true;
  $('workspace-heading').querySelector('h1').textContent=legacy?'One-time tasks':'Create a tool';
  const note = $('workspace-heading').querySelector('.heading-note');
  note.hidden = !legacy; note.textContent = legacy ? 'This companion supports one-time tasks.' : '';
  document.querySelector('.file-zone label').textContent=legacy?'Source file':'Sales CSV';
  document.querySelector('.file-zone p').textContent=legacy?'CSV or document · On this Mac':'Local file · Used for reporting';
}
async function pair(token) {
  if(pairing)return;
  pairing=true;
  const submit=$('pair-form').querySelector('button');submit.disabled=true;
  try {
  const generation=++epoch;
  health=await api.pair(token);
  const restored=await restoreAccount(api);
  if(restored)health.accounts={hasAccounts:true,account:restored.account};
  if(generation!==epoch)return;
  $('pair-token').value='';
  accounts.render(health.accounts);
  renderCompanionCompatibility();updateConnection(); renderRuntime();
  $('connection-detail').textContent='Connected directly to your Mac. Your files are processed by the local companion.';$('connection-detail').hidden=false;
  $('notice').hidden=true;view(hasConversations()?'conversation':'workspace');
  if(health.accounts?.account){const saved=await api.get('/api/accounts/last-chat');if(saved.chatId)await openSavedTask(saved.chatId);}
  } finally {pairing=false;submit.disabled=false;}
}
function disconnect(force = false) {
  if(force !== true && holdActiveBuild())return;
  settings.close({returnFocus:false});
  accounts.render(null);
  hideBuild();toolBuilder.resetReview();
  selection=null;selectionKey='';
  epoch++;displayedChat=null;conversation.reset();api.disconnect();clearTimeout(timer);health=null;dataset=null;currentTask=null;activeJob=null;busy=false;
  $('csv').value='';$('pair-token').value='';$('task').value='';$('saved-count').textContent='0';
  for(const id of ['profile','runtime-panel','job-panel','dashboard']) {$(id).hidden=true;$(id).replaceChildren();}
  $('setup-workbench').hidden=false;$('workspace-heading').hidden=false;$('edit-setup').hidden=true;
  $('saved-list').replaceChildren();$('activity-list')?.replaceChildren();latestState=null;modelList=null;modelSignature='';shownModelId=null;mac.update({connected:false,state:{}});mac.setReminder(null);renderCompanionCompatibility();updateConnection();renderModels();
  $('connection-detail').textContent='Disconnected. Token and private results cleared from this page.';
  view('connection');
  notify('Disconnected. Running local jobs continue; reconnect to inspect or cancel them.');
}
async function run(action) {
  try {await action();}catch(error){notify(error.message,true);}
}
function renderRuntime() {
  const panel=$('runtime-panel');panel.hidden=!selection;
  if(!selection){panel.replaceChildren();return;}
  const rec=selection.selected;
  const installed=rec&&health?.models?.some(m=>m.id===rec.id&&m.digest?.replace(/^sha256:/,'')===rec.digest);
  panel.replaceChildren(el('div',{class:'runtime-row'},el('h2',{},rec?.id||'No compatible model'),rec?el('button',{type:'button',class:'secondary',disabled:busy||installed||!selection.runtime.ready||!selection.approval,onClick:()=>run(install)},installed?'Ready':selection.runtime.ready?`Download · ${number(rec.downloadRequiredGB)} GB`:'Runtime setup required'):null));
  if(rec && !installed)panel.append(el('p',{},selection.approval
    ? 'Approve up to '+selection.approval.byteLimit.toLocaleString()+' model bytes across attempts. SHA-256 '+selection.approval.digest
    : 'Update your local companion to approve this download.'));
  if(selection.runtimeSetup)panel.append(el('p',{},selection.runtimeSetup));
  const details=el('details',{},el('summary',{},'Setup details'),el('dl',{},el('dt',{},'Task'),el('dd',{},selection.requirements.kind),el('dt',{},'Memory'),el('dd',{},`${number(selection.machine.memoryGB)} GB`),el('dt',{},'Free disk'),el('dd',{},`${number(selection.machine.freeDiskGB)} GB`)));
  for(const candidate of selection.candidates)details.append(el('h3',{},candidate.id),el('p',{},candidate.reasons.join('. ')),el('p',{},`${candidate.runtime} · ${candidate.memoryBudgetGB} GB memory budget · ${candidate.diskBudgetGB} GB disk budget`),el('p',{},candidate.tuning));
  const source=selection.catalogSource;
  details.append(el('p',{},source?.kind==='supabase'&&source.status==='synced'&&Number.isFinite(source.checkedAt)?'Shared catalog · successful read':'Built-in catalog'),el('p',{},selection.selectionBasis));panel.append(details,modelInventoryView(api));
}
async function recommend() {
  const key=requestKey(),generation=epoch;busy=true;updateConnection();notify('Checking your Mac and compatible models…');
  try {const result=await api.post('/api/models/recommend',{request:$('task').value.trim(),...(dataset?{inputKind:dataset.kind==='document'?'document':'csv'}:{}),preferences:preferences()});if(generation!==epoch||key!==requestKey())return;selection=result;selectionKey=key;renderRuntime();$('notice').hidden=true;}
  finally{if(generation===epoch){busy=false;updateConnection();renderRuntime();}}
}
async function install() {
  if(busy)throw new Error('Wait for the current local job to finish.');
  if(!selection?.selected||selectionKey!==requestKey())throw new Error('Review setup for this task first.');
  busy=true;renderRuntime();
  try {
    const result=await api.post('/api/models/install',selection.approval);
    await watchJob(result.jobId,null);
  } catch(error){busy=false;renderRuntime();throw error;}
}
function selectField(id,label,options,placeholder) {
  const select=el('select',{id,required:!placeholder},placeholder?el('option',{value:''},placeholder):el('option',{value:''},'Choose a column'),options.map(o=>el('option',{value:o.value??o},o.label??o)));
  return el('label',{},label,select);
}
function renderProfile() {
  const cols=dataset.columns.map(c=>c.name);
  const numeric=measureColumns(dataset.columns);
  const panel=$('profile');panel.hidden=false;
  panel.replaceChildren(el('div',{class:'clarifications'},el('h3',{},dataset.name),el('span',{class:'dataset-count'},`${number(dataset.rows)} rows`),el('div',{class:'fields'},selectField('operation','Measure',[{value:'sum',label:'Sum of a column'},{value:'mean',label:'Average of a column'},{value:'count',label:'Count rows'},{value:'product_sum',label:'Sum of two multiplied columns'}]),selectField('measure-column','Value',numeric),selectField('measure-column2','Multiply by',numeric),selectField('date-column','Date column',cols,'No date column'),selectField('group-column','Compare groups by',cols),selectField('filter-column','Filter dashboard by',cols,'No filter'),selectField('negative-policy','Negative values',[{value:'include',label:'Include all values'},{value:'exclude',label:'Exclude negative measures'}]))));
  const options=el('details',{class:'field-options'},el('summary',{},'Options'),el('div',{class:'fields'},['date-column','filter-column','negative-policy'].map(id=>$(id).parentElement)));
  const includeText=el('input',{type:'checkbox',id:'include-text-columns'});
  includeText.addEventListener('change',()=>{
    for(const id of ['measure-column','measure-column2']) {
      const select=$(id), previous=select.value;
      const names=measureColumns(dataset.columns,includeText.checked);
      select.replaceChildren(el('option',{value:''},'Choose a column'),...names.map(name=>el('option',{value:name},name)));
      select.value=names.includes(previous)?previous:'';
    }
  });
  options.append(el('label',{class:'checkbox-field'},includeText,'Include text columns'));
  panel.querySelector('.clarifications').append(options);
  // Defaults only for the operation, never infer a user's measure from column names.
  $('operation').value='sum';$('negative-policy').value='include';
  const measureFields=()=>{const op=$('operation').value;$('measure-column').required=op!=='count';$('measure-column').parentElement.hidden=op==='count';$('measure-column2').required=op==='product_sum';$('measure-column2').parentElement.hidden=op!=='product_sum';};
  $('operation').addEventListener('change',measureFields);measureFields();
}
async function importCSV() {
  const file=$('csv').files[0];selection=null;selectionKey='';if(!file){dataset=null;toolBuilder.refreshDataset();$('profile').replaceChildren();$('profile').hidden=true;renderRuntime();updateConnection();return;}
  dataset=null;$('profile').hidden=true;$('profile').replaceChildren();
  toolBuilder.refreshDataset();renderRuntime();updateConnection();
  if(file.size===0){$('csv').value='';throw new Error('The selected file is empty.');}
  const generation=epoch;busy=true;updateConnection();notify(`Importing ${file.name}…`);
  try {if(/\.(jpe?g|png)$/i.test(file.name))throw Error('Choose a CSV or document for this task.');const result=await api.upload(file);if(generation!==epoch)return;dataset=result;toolBuilder.refreshDataset();if(dataset.kind==='document'){$('profile').hidden=false;$('profile').replaceChildren(el('h3',{},dataset.name));}else renderProfile();$('notice').hidden=true;}
  finally{if(generation===epoch){busy=false;updateConnection();}}
}
async function createTask(event) {
  event.preventDefault();if(busy)throw new Error('Wait for the current local operation to finish.');if(!api.connected){view('connection');return;}
  if(!$('task').value.trim())throw new Error('Describe what you want to understand.');
  if(!selection||selectionKey!==requestKey()){await recommend();return;}
  if(!selection.selected)throw new Error('No compatible model for this task and machine. Review setup details.');
  if(!health.models?.some(m=>m.id===selection.selected.id))throw new Error('Download the selected model first.');
  const modelId=selection.selected.id;
  if(!dataset){const result=await api.post('/api/tasks',{request:$('task').value.trim(),modelId,preferences:preferences()});currentTask=result.taskId;taskLoad++;selectActivityTask(currentTask);await watchJob(result.jobId);return;}
  if(dataset.kind==='document'){const result=await api.post('/api/tasks',{documentId:dataset.id,request:$('task').value.trim(),modelId,preferences:preferences()});currentTask=result.taskId;taskLoad++;selectActivityTask(currentTask);await watchJob(result.jobId);return;}
  const operation=$('operation').value;
  if(!$('group-column').value || (operation!=='count'&&!$('measure-column').value) || (operation==='product_sum'&&!$('measure-column2').value))throw new Error('Choose the measure and group columns before continuing.');
  const result=await api.post('/api/tasks',{request:$('task').value.trim(),datasetId:dataset.id,modelId,preferences:preferences(),measure:{operation,column:$('measure-column').value||undefined,column2:operation==='product_sum'?$('measure-column2').value:undefined},dateColumn:$('date-column').value||null,groupColumn:$('group-column').value,filterColumn:$('filter-column').value||null,negativePolicy:$('negative-policy').value,reuseRecipe:false});
  currentTask=result.taskId;taskLoad++;selectActivityTask(currentTask);await watchJob(result.jobId);
}
async function watchJob(id,taskId=currentTask) {
  clearTimeout(timer);activeJob=id;busy=true;updateConnection();renderRuntime();
  const generation=epoch;const panel=$('job-panel');panel.hidden=false;
  const title = el('h2',{},'Local job');
  const status = el('p',{});
  const progress = el('progress',{hidden:true,'aria-label':'Job progress'});
  let stopping = false;
  const cancel = el('button',{type:'button',class:'secondary',onClick:()=>run(async()=>{
    if (stopping) return;
    stopping=true; cancel.disabled=true;
    try {
      await api.post(`/api/jobs/${encodeURIComponent(id)}/cancel`);
      if (generation === epoch) notify('Cancellation requested.');
    } catch (error) {
      stopping=false; cancel.disabled=false; throw error;
    }
  })},'Stop');
  panel.replaceChildren(el('div',{class:'runtime-row'},el('div',{},title,status),cancel),progress);
  const poll=async()=>{
    if(generation!==epoch)return;
    try {
      const job=await api.get(`/api/jobs/${encodeURIComponent(id)}`);if(generation!==epoch)return;
      const stage = job.stage || 'Local job';
      if (title.textContent !== stage) title.textContent = stage;
      if (status.textContent !== job.status) status.textContent = job.status;
      cancel.disabled=stopping || !['queued','running'].includes(job.status);
      progress.hidden=!(job.progress?.total>0);
      if (!progress.hidden) {progress.max=job.progress.total;progress.value=job.progress.completed;}
      if(['ready','failed','cancelled','interrupted'].includes(job.status)){
        busy=false;activeJob=null;updateConnection();
        if(job.error)panel.append(el('p',{},job.error));
        if(job.status==='ready') {
          if(job.taskId || taskId)await loadTask(job.taskId||taskId);
          if (job.kind === 'install') {
            const refreshed = await api.get('/api/health');
            if (generation !== epoch) return;
            health = refreshed; renderRuntime(); updateConnection();
          }
          if(generation!==epoch)return;
          $('notice').hidden=true;panel.hidden=true;
          if(job.kind==='tool-run'&&!$('workspace-view').hidden) {
            const target=$('dashboard').querySelector('.reply-result h2');
            if(target){target.setAttribute('tabindex','-1');target.focus();}
          }
        }else if(job.kind==='install'){renderRuntime();panel.append(el('button',{type:'button',class:'secondary',onClick:()=>run(recommend)},'Review setup again'));notify(job.error || 'Download stopped. Retry with the same approval, or review setup again for a new allowance.',job.status!=='cancelled');}else {if(job.kind==='tool-run')$('dashboard').querySelector('.saved-tool')?.recoverRun?.();notify(job.error || `Job ${job.status}. You can retry from your saved task.`,job.status!=='cancelled');}
      }else timer=setTimeout(poll,1000);
    }catch(error){if(generation!==epoch)return;busy=false;updateConnection();panel.append(el('p',{},'Connection interrupted. The local job may still be running. Reconnect and check Activity before starting another.'));notify(error.message,true);}
  };
  await poll();
}
async function loadTask(id, openWorkspace=false) {
  if(holdActiveBuild())return;
  const generation=epoch, load=++taskLoad;const task=await api.get(`/api/tasks/${encodeURIComponent(id)}`);if(generation!==epoch||load!==taskLoad)return;
  if(task.kind==='conversation'){currentTask=task.id;selectActivityTask(task.id);conversation.open(task);view('conversation');return;}
  if(task.kind==='trend'){await trends.open(task);if(generation===epoch&&load===taskLoad)view('trends');return;}
  if(openWorkspace)view('workspace');
  hideBuild();$('dashboard').replaceChildren();$('dashboard').hidden=true;
  currentTask=task.id;selectActivityTask(currentTask);

  if(task.toolResult){$('dashboard').hidden=false;$('setup-workbench').hidden=true;$('workspace-heading').hidden=true;$('edit-setup').hidden=false;$('dashboard').replaceChildren(savedToolView(task.toolResult,task.toolRun,api,{onJob:toolJob,onError:message=>notify(message,true),preview:task.toolPreview,onRecreate:()=>{if(!busy){newTool();toolBuilder.chooseKind('email');}}}));return;}
  if(task.kind==='tool'){const state=await api.get('/api/state');if(generation!==epoch||load!==taskLoad)return;const job=(state.jobs||[]).filter(j=>j.taskId===task.id&&j.kind==='tool-build').at(-1);if(job){showBuild();const setup=savedBuildSetup(task);toolBuild.resume(job,setup.context,setup.body);}else notify('No saved creation job was found. Your existing tools are unchanged.',true);return;}
  const storedResult = task.visionResult ?? task.pileResult ?? task.pileEstimate;
  if (storedResult) {
    const panel = $('dashboard');
    panel.hidden = false;
    panel.replaceChildren(el('h2', {id:'dashboard-title'}, 'Saved result'),
      el('p', {}, task.request), el('pre', {}, JSON.stringify(storedResult, null, 2)));
    return;
  }
  if(task.textResult){renderDocument({...task,documentResult:{...task.textResult,name:'Answer',parts:[],model:task.model}});return;}
  if(task.documentResult){renderDocument(task);return;}
  if(task.dashboard)renderDashboard(task.dashboard,'',task.fineTune,task.liveReport);else notify(task.error||`Saved task is ${task.status}.`);
}
function renderDocument(task) {
  const panel=$('dashboard');panel.hidden=false;$('setup-workbench').hidden=true;$('workspace-heading').hidden=true;$('edit-setup').hidden=false;
  const result=task.documentResult;
  panel.replaceChildren(el('h2',{id:'dashboard-title'},result.name),el('h3',{},task.request));
  if(result.answer)panel.append(el('section',{class:'document-answer'},el('p',{},result.answer)));
  else panel.append(el('p',{role:'status'},'Whole-document answer unavailable. Excerpt answers are below.'));
  if(result.parts?.length)panel.append(el('details',{},el('summary',{},'Source excerpts'),...result.parts.map(part=>el('section',{class:'document-answer'},el('h3',{},`Excerpt ${part.part}`),el('p',{},part.answer)))));
  const form=el('form',{class:'followup'},el('input',{required:true,maxlength:2000,'aria-label':'Document question',placeholder:'Ask a follow-up'}),el('button',{type:'submit',class:'primary',disabled:busy},'Ask'));
  form.addEventListener('submit',event=>{event.preventDefault();run(async()=>{const result=await api.post(`/api/tasks/${encodeURIComponent(task.id)}/followup`,{request:form.querySelector('input').value.trim()});currentTask=result.taskId;taskLoad++;selectActivityTask(currentTask);await watchJob(result.jobId);});});
  panel.append(form,el('details',{class:'source-note'},el('summary',{},'Source'),el('p',{},`${result.model?.id||result.model||task.model?.id} · ${result.synthesis?.status==='complete'?'Document synthesis complete':task.textResult?'Local answer':'Excerpt evidence'}${result.characters?' · '+result.characters+' characters':''}`)));
}
function renderDashboard(data,filterValue='',fineTune=null,liveReport=null) {
  const focusResult=$('setup-workbench').contains(document.activeElement);
  $('setup-workbench').hidden=true;$('workspace-heading').hidden=true;$('edit-setup').hidden=false;
  const panel=$('dashboard');
  panel.hidden=false;panel.replaceChildren();
  const tools=el('div',{class:'dashboard-tools'});
  const filter=data.filters?.[0];
  if(filter){const select=el('select',{id:'dashboard-filter','aria-label':`Filter by ${filter.column}`},el('option',{value:''},'All groups'),filter.values.map(v=>el('option',{value:v},v)));select.value=filterValue;
    select.addEventListener('change',()=>run(async()=>{const value=select.value;const generation=epoch,load=taskLoad,id=currentTask;select.disabled=true;try {const updated=await api.post(`/api/tasks/${encodeURIComponent(id)}/dashboard`,{filter:value?{column:filter.column,value}:null});if(generation!==epoch||load!==taskLoad||id!==currentTask)return;renderDashboard(updated,value,fineTune,liveReport);}finally{if(generation===epoch&&load===taskLoad&&id===currentTask)select.disabled=false;}}));tools.append(el('label',{for:'dashboard-filter'},filter.column),select);}
  const source=data.source||{};
  const measure=typeof source.measure==='string'?source.measure:source.measure?`${{sum:'Sum of',mean:'Average of',count:'Count of rows',product_sum:'Sum of'}[source.measure.operation]||source.measure.operation} ${source.measure.operation==='count'?'':source.measure.column||''}${source.measure.column2?' × '+source.measure.column2:''}`:'Measure not reported';
  const rowsUsed=source.filteredRows??source.rows;
  panel.append(el('div',{class:'dashboard-heading'},el('div',{},el('h2',{id:'dashboard-title',tabindex:'-1'},'Understand your data'),el('p',{class:'dashboard-summary'},[measure.trim(),Number.isFinite(rowsUsed)?`${number(rowsUsed)}${Number.isFinite(source.rows)&&source.rows!==rowsUsed?' of '+number(source.rows):''} entries`:null,filterValue?`${filter.column}: ${filterValue}`:null].filter(Boolean).join(' · '))),tools));
  if(focusResult)$('dashboard-title').focus({preventScroll:true});
  panel.append(el('div',{class:'kpis'},(data.kpis||[]).map((k,i)=>el('div',{class:i===0?'kpi kpi--lead':'kpi'},el('small',{},k.label==='Included rows'?'Entries analyzed':k.label),el('strong',{},number(k.value))))));
  panel.append(statisticalInsightsView(data));
  panel.append(el('div',{class:'charts'},(data.charts||[]).map(chartView)));
  if(fineTune)panel.append(el('details',{class:'workflow-disclosure','data-workflow':'training-results'},el('summary',{},'Reporting model · measured tuning'),tuningResultView(fineTune)));
  panel.append(el('details',{class:'source-note'},el('summary',{},'Source and measure'),el('p',{},`${number(source.filteredRows??source.rows)} of ${number(source.rows)} rows · ${measure} · Negative values: ${source.negativePolicy||'as supplied'}. Model: ${data.model?.id||'not reported'} · Configuration: ${data.configuration||'not reported'}.`)));
  const followup=el('form',{class:'followup'},el('label',{class:'sr-only',for:'followup'},'Ask a follow-up'),el('input',{id:'followup',required:true,maxlength:2000,placeholder:'What else would you like to understand?'}),el('button',{class:'primary',type:'submit',disabled:busy},'Ask'));
  followup.addEventListener('submit',event=>{event.preventDefault();run(async()=>{const result=await api.post(`/api/tasks/${encodeURIComponent(currentTask)}/followup`,{request:$('followup').value.trim()});currentTask=result.taskId;taskLoad++;selectActivityTask(currentTask);await watchJob(result.jobId);});});panel.append(followup);
  if (liveReport) panel.append(el('details', {class:'source-note'},
    el('summary', {}, 'Saved reporting result'), el('pre', {}, JSON.stringify(liveReport, null, 2))));
}
function updateSaved(state) {
  $('saved-count').textContent=String((state.tasks?.length||0)+(state.trendTools?.length||0));
  latestState = state; mac.update({connected:api.connected, machine:health?.machine?.chip || '', state});
  // Sizes and the unsaved reminder come from GET /api/models; reload it when the models change.
  const signature = Array.isArray(state.models) ? JSON.stringify(state.models.map(model => [model.id, model.status, model.chatIds?.length, model.idle])) : '';
  if (signature !== modelSignature) { modelSignature = signature; if (signature) void loadModelList(); }
  $('settings-mac-queue').textContent = api.connected ? (mac.summary().label || 'Nothing running') : 'Not connected';
}
const PROTECT_DISMISSED='local-lab-protect-dismissed';
let protectDismissedInMemory=false;
function protectDismissed(){try{return globalThis.sessionStorage?.getItem(PROTECT_DISMISSED)==='1'||protectDismissedInMemory;}catch{return protectDismissedInMemory;}}
function rememberProtectDismissed(){protectDismissedInMemory=true;try{globalThis.sessionStorage?.setItem(PROTECT_DISMISSED,'1');}catch{/* memory only */}}
observeLocalActivity(event => {
  if (event.type === 'account-locked') { disconnect(true); window.location.reload(); return; }
  if (event.type === 'state') {
    conversation.observe(event.state);updateSaved(event.state);
    const hasReply = event.state.tasks?.some(task => task.kind === 'conversation' && task.turns?.some(turn => turn.answer));
    if(health?.accounts && !health.accounts.hasAccounts && hasReply && !document.getElementById('protect-chats') && !protectDismissed()) {
      // A slim, dismissible banner on the new-chat landing (the conversation
      // hides its banners once a chat is open). Dismissal lasts for this session.
      const prompt=el('div',{id:'protect-chats',class:'chat-banner',role:'region','aria-label':'Protect your chats'},el('p',{},'Protect your saved chats with a local account.'));
      prompt.append(el('button',{type:'button',class:'text-button',onClick:()=>openSettings('account')},'Protect my chats'),
        el('button',{type:'button',class:'icon-button','aria-label':'Dismiss',title:'Not now',onClick:()=>{rememberProtectDismissed();prompt.remove();conversation.element.querySelector('[aria-label="Your question"]')?.focus();}},
          el('span',{'aria-hidden':'true'},'×')));
      conversation.banners.append(prompt);
    }
  }
  if (event.type === 'disconnected') { displayedChat = null; updateSaved({}); }
});
async function refreshSavedCount(){const generation=epoch;const state=await api.get('/api/state');if(generation===epoch)updateSaved(state);return state;}
function useTrendTool(tool) {
  if (holdActiveBuild()) return;
  trends.openTool(tool);
  view('trends');
}
async function openSavedTask(id) {
  const generation=epoch, load=taskLoad+1;
  await loadTask(id,true);
  markCurrent();
  if (load!==taskLoad || currentTask!==id || generation!==epoch || $('workspace-view').hidden) return;
  if (toolBuild.active) { toolBuild.focus(); return; }
  const heading=$('dashboard-title');
  heading?.setAttribute('tabindex','-1');
  heading?.focus({preventScroll:true});
  $('dashboard').scrollIntoView({block:'start'});
}
async function renderSaved() {
  const panel=$('saved-list');panel.replaceChildren(el('p',{class:'empty'},api.connected?'Loading saved tasks…':'Connect your Mac'));
  if(!api.connected){panel.append(el('button',{class:'secondary',onClick:()=>view('connection')},'Connect'));return;}const generation=epoch, state=await refreshSavedCount();if(generation!==epoch||!api.connected)return;panel.replaceChildren();
  const tools = el('section', {class:'saved-group'}, el('h2', {}, 'Reusable tools'));
  const tasks = el('section', {class:'saved-group'}, el('h2', {}, 'Tasks'));
  const activeConversations = new Map((state.jobs || [])
    .filter(j => j.kind === 'conversation-turn' && ['queued','running'].includes(j.status))
    .map(j => [j.taskId, j.status]));
  function row(title, detail, action, open, icon, primary=false) {
    return el('div', {class:'task-row'},
      el('span', {class:'task-icon', 'data-kind':icon, 'aria-hidden':'true'}),
      el('div', {}, el('h3', {}, title), el('p', {}, detail)),
      el('button', {type:'button', class:primary?'primary':'secondary', onClick:()=>run(open)}, action));
  }
  const statusLabel = status => ({ready:'Ready',running:'Running',queued:'Waiting',failed:'Failed',cancelled:'Stopped',interrupted:'Interrupted'})[status] || status;
  for (const tool of state.trendTools || []) {
    const range = tool.rangeMode === 'file' ? 'Dates from each CSV' : 'Saved date range';
    tools.append(row(tool.title, 'CSV trends · ' + range, 'Use tool', () => useTrendTool(tool), 'trend', true));
  }
  for (const task of state.tasks || []) {
    const tool = task.toolResult;
    const kind = tool ? (tool.recipeKind === 'email' ? 'Email replies' : 'Sales reporting') :
      (task.kind === 'trend' ? 'CSV trend' : task.kind === 'conversation' ? conversationTitle(task.recipeKind) :
        task.dashboard ? 'Dashboard' : task.documentResult ? 'Document' : task.textResult ? 'Local answer' : 'Saved task');
    const icon = tool ? (tool.recipeKind === 'email' ? 'email' : 'tool') : task.kind === 'trend' ? 'trend' :
      task.kind === 'conversation' ? 'chat' : task.dashboard ? 'dashboard' : 'document';
    const group = tool ? tools : tasks;
    group.append(row(task.request || (task.kind === 'conversation' ? 'New ' + kind.toLowerCase() : task.id), kind + ' · ' + statusLabel(activeConversations.get(task.id) || task.status),
      tool ? 'Use tool' : 'Open', () => openSavedTask(task.id), icon, Boolean(tool)));
  }
  if (tools.childElementCount > 1) panel.append(tools);
  if (tasks.childElementCount > 1) panel.append(tasks);
  if (!panel.childElementCount) panel.append(el('p', {class:'empty'}, 'No saved tools or tasks'));
}
document.querySelectorAll('[data-view]').forEach(button=>button.addEventListener('click',()=>{
  $('more-menu').open=false;
  if(button.dataset.view==='workspace'){newTool();return;}
  view(button.dataset.view);run(async()=>{if(button.dataset.view==='saved')await renderSaved();});
}));
function holdActiveBuild(){
  if(!toolBuild.active||!busy)return false;
  view('workspace');toolBuild.focus();notify('Wait for creation to finish, or choose Stop and wait for confirmation before opening another task.');return true;
}
document.querySelector('.brand').addEventListener('click',event=>{if(holdActiveBuild())event.preventDefault();});
function newTool() {
  if(holdActiveBuild())return;
  if(busy){notify('Wait for the current task, or stop it in Activity.');return;}
  hideBuild();toolBuilder.resetReview();taskLoad++;currentTask=null;selectActivityTask(null);
  $('dashboard').replaceChildren();$('dashboard').hidden=true;$('setup-workbench').hidden=false;$('workspace-heading').hidden=false;$('edit-setup').hidden=true;
  view('workspace');
  ($('tool-builder-slot').hidden?$('task'):$('tool-builder-slot').querySelector('input')).focus();
}
$('edit-setup').addEventListener('click',newTool);
$('account-link').addEventListener('click',()=>openSettings(api.connected && health?.accounts ? 'account' : 'general'));
$('settings-connect').addEventListener('click',()=>{settings.close({returnFocus:false});view('connection');});
$('settings-open-chat-settings').addEventListener('click',()=>{
  settings.close({returnFocus:false});
  if(!api.connected){view('connection');return;}
  view('conversation');
  if(!conversation.openChatSettings())notify('Open a saved chat to change its writing style and model memory.');
});
for(const input of document.querySelectorAll('input[name=appearance]')){
  input.checked=input.value===readAppearance();
  input.addEventListener('change',()=>{if(input.checked)applyAppearance(saveAppearance(input.value));});
}
for(const id of ['task','model-priority','allow-download','download-budget'])$(id).addEventListener('input',()=>{selection=null;selectionKey='';renderRuntime();updateConnection();});
$('task-form').addEventListener('submit',event=>run(()=>createTask(event)));
$('csv').addEventListener('change',()=>run(importCSV));
$('pair-form').addEventListener('submit',event=>{event.preventDefault();run(()=>pair($('pair-token').value));});
// Inside Settings the page notice sits behind the modal: answer in This Mac.
function connectionMessage(message, error = false) {
  if (!settings.isOpen()) { notify(message, error); return; }
  const detail = $('connection-detail');
  detail.textContent = message; detail.classList.toggle('error', error); detail.hidden = false;
}
$('retry-connection').addEventListener('click',async()=>{
  try { health=await api.get('/api/health');updateConnection();renderRuntime();connectionMessage('Your local companion is reachable.'); }
  catch(error){ connectionMessage(error.message,true); }
});
$('disconnect').addEventListener('click',disconnect);
window.addEventListener('pagehide',()=>{trends.dispose();disconnect();});
updateConnection();
if(!api.sameOrigin)view('connection');
// Both hosted and same-origin pages require explicit token pairing.

// Native hosts wait for this event before submitting the in-memory pairing token.
// It fires only after the form's preventDefault handler is installed.
window.dispatchEvent(new window.Event('local-lab-web-ready'));
