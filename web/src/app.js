import {failedJobRecovery,savedToolBuildJob} from './activity-state.js';
import {restoreAccount} from './account-return.js';
import {conversationTitle,conversationWorkspace} from './conversation.js';
import {trendWorkspace,trendResultView} from './trends.js';
import {trendResultCard} from './result-card.js';
import {toolBuilderView,savedToolView,savedBuildSetup} from './tools.js';
import {toolBuildView} from './tool-build.js';
import {accountWorkspace} from './accounts.js';
import {modelInventoryView} from './model-inventory.js';
import { LocalAPI, selectActivityTask, observeLocalActivity } from './api.js';
import { element as el, chartView, dashboardNumber, number, measureColumns, tuningResultView, statisticalInsightsView } from './dashboard.js';
import { chatSidebar, sidebarLayout } from './sidebar.js';
import { macStatus } from './mac-status.js';
import { settingsDialog, applyAppearance, readAppearance, saveAppearance } from './settings.js';
import { modelsPage } from './models-page.js';
import { modelPage, formatBytes } from './model-page.js';
import { personalisationPanel, olderChatsPanel, modelSuggestion, suggestionCard, personalStarters, landingBanner } from './memory.js';
import { improvementNotice, improvementOfferCard, improvementSettingsPanel } from './improvement.js';
import { welcomePanel, shouldShowWelcome, welcomeDismissed, dismissWelcome, WELCOME_GREETING } from './welcome.js';
import { offlineBanner, reachabilityTracker } from './states.js';
import { dataPanel } from './data-panel.js';
import { usagePanel } from './usage-panel.js';
import { setupDetails, setupStatus } from './setup-details.js';
const $ = id => document.getElementById(id);
// Non-secret: only whether this tab was paired (the token itself is never stored).
const WAS_PAIRED='local-lab-was-paired';
function wasPaired(){try{return globalThis.sessionStorage?.getItem(WAS_PAIRED)==='1';}catch{return false;}}
function rememberPaired(on){try{if(on)globalThis.sessionStorage?.setItem(WAS_PAIRED,'1');else globalThis.sessionStorage?.removeItem(WAS_PAIRED);}catch{/* the explanation is optional */}}
const api = new LocalAPI();
applyAppearance(readAppearance());
let latestState = null, currentView = null;
// The sidebar owns the only chat list. Its callbacks resolve lazily because
// the conversation workspace feeds it.
const sidebar = chatSidebar({
  onNewChat: () => startNewChat(),
  onOpenChat: id => openChat(id),
  onOpenModel: model => openModel(model),
  onNewModel: () => { layout.closeOverlay(); startNewChat(); },
});
$('sidebar-slot').append(sidebar.element);
const layout = sidebarLayout({shell:document.querySelector('.shell'), sidebar:$('sidebar'), toggle:$('sidebar-toggle'), backdrop:$('sidebar-backdrop'), content:$('main'),
  media: typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 800px)') : null});
let selection=null,selectionKey='',reviewVersion=0;
let setupRead=0,selectedAt=0,pendingHealth=0,setupHealth=null,selectedInstalled,setupWork=null;
const preferences=()=>({priority:$('model-priority').value,allowDownload:$('allow-download').checked,...($('download-budget').value!==''?{maxDownloadGB:Number($('download-budget').value)}:{})});
const requestKey=()=>JSON.stringify([$ ('task').value.trim(),dataset?.id,preferences()]);
let health=null, dataset=null, currentTask=null, activeJob=null, timer=null, busy=false, pairing=false, epoch=0, taskLoad=0;
let displayedChat = null;
let welcomeShown = false;
const supports = feature => health?.features?.[feature] === true;
const hasConversations = () => ['generalConversations','emailConversations','imageConversations','tripConversations','researchConversations','salesConversations'].some(supports);
const lifecycle = () => api.connected && supports('modelLifecycle');
const mac = macStatus({chip:$('mac-status'), badge:$('connection-badge'), jobs:$('mac-jobs'), popover:$('mac-popover'),
  onConnect:()=>view('connection'), onActivity:()=>{if(!holdActiveBuild())view('activity');}, onSettings:()=>openSettings('mac', $('mac-status')),
  onOpen:()=>{ void loadModelList(); }, onReview:()=>reviewUnsaved(),
  // A background improvement run is low priority and can always be stopped here.
  onStop:id=>api.post('/api/jobs/'+id+'/cancel')});
// Focus returns to the opener, or to the sidebar toggle or the page when the
// opener now sits in the closed phone slide-over.
const memoryPanel = personalisationPanel(api, {available: () => api.connected && !api.needsSignIn && supports('memory')});
$('settings-memory').append(memoryPanel.element);
// Older chats kept in memory (features.olderChats).
const olderChats = olderChatsPanel(api, {available: () => api.connected && !api.needsSignIn && supports('olderChats')});
$('settings-memory').append(olderChats.element);
// Settings › Improvement (features.modelImprovement).
const improving = () => api.connected && !api.needsSignIn && supports('modelImprovement');
const improvementSettings = improvementSettingsPanel(api, {available: improving});
$('settings-improvement').append(improvementSettings.element);
// Settings › General › Your data: routes to the existing export, delete and storage controls.
const dataSettings = dataPanel({
  onOpenAccount: from => openSettings('account', from),
  onOpenMemory: from => openSettings('personalisation', from),
  onOpenModels: () => { settings.close({returnFocus:false}); view('models'); },
});
$('settings-data').append(dataSettings.element);
// Settings › Cloud API cost displays local token counts at published standard rates.
const cloudCostAvailable = () => api.connected && !api.needsSignIn && supports('cloudCostMeter');
const usageSettings = usagePanel(api, {available: cloudCostAvailable});
$('settings-usage').append(usageSettings.element);
const settings = settingsDialog($('settings-dialog'), {onSelect: tab => { if (tab === 'savings') void usageSettings.load(); if (tab === 'account') renderAccountSettings(); if (tab === 'personalisation') { void memoryPanel.load(); void olderChats.load(); } if (tab === 'improvement') void improvementSettings.load(); },
  fallbackFocus: () => [$('sidebar-toggle'), $('main')]});
const models = modelsPage({
  api,
  onOpenModel: model => openModel(model),
  onNewChat: model => startNewChat(model),
  onOpenWork: item => { void run(() => openSavedTask(item.id)); },
  onDeleted: (result, name) => modelDeleted(result, name),
  onChanged: () => modelsChanged(),
  onRetryStorage: () => loadModelList(),
});
$('models-view').append(models.element);
// GET /api/models: storage figures and the unsaved-models reminder. The model
// list itself arrives with every state poll (state.models).
let modelList = null, modelListLoad = null, modelSignature = '', modelListError = '';
async function loadModelList() {
  if (!lifecycle()) { modelList = null; mac.setReminder(null); return null; }
  if (modelListLoad) return modelListLoad;
  const generation = epoch;
  modelListLoad = (async () => {
    try {
      const list = await api.get('/api/models');
      if (generation !== epoch) return null;
      modelList = list; modelListError = '';
      const reminder = list.unsavedReminder;
      mac.setReminder(reminder?.count ? { count: reminder.count, bytes: formatBytes(reminder.bytes) } : null);
      renderModels();
      return list;
    } catch (error) {
      if (generation === epoch) { modelListError = error.message; renderModels(); }
      return null;
    } finally { modelListLoad = null; }
  })();
  return modelListLoad;
}
function renderModels() {
  models.update(sidebar.models(), {lifecycle: lifecycle(), storage: lifecycle() ? modelList?.storage : null,
    storageError: lifecycle() && !modelList ? modelListError : '', loading: api.connected && !latestState,
    canChat: !api.connected || hasConversations(), work: otherWork(), catalogFit: api.connected ? health?.catalogFit : null});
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
// The toast is a live region, so it stays rendered: only its text and the
// is-visible class change (a region toggled hidden is often not announced).
const toastBox = el('div', {id:'toast', class:'toast', role:'status', 'aria-live':'polite'});
document.body.append(toastBox);
let toastTimer = null;
function toast(message) {
  toastBox.textContent = message; toastBox.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastBox.classList.remove('is-visible'); toastBox.textContent = ''; }, 8000);
}
const modelView = modelPage(api, {
  onOpenChat: id => openChat(id),
  onNewChat: model => startNewChat(model),
  onOpenTool: model => openModel({open: model.open, chats: model.chats}, {page: false}),
  onBack: () => view('models'),
  onDeleted: (result, name) => modelDeleted(result, name),
  onChanged: () => modelsChanged(),
  memorySettings: () => supports('memory') ? latestState?.memory?.settings ?? {} : null,
  // The newest chat holds the model's writing style: open it with its settings.
  onWritingStyle: model => { openChat(model.chats[0].id); if (!conversation.openChatSettings()) notify('Open one of this model’s chats to change its writing style.'); },
  improvementAvailable: () => lifecycle() && supports('modelImprovement'),
  onImprovementChanged: () => { void refreshSavedCount(); },
  onReviewImprovement: from => openSettings('improvement', from),
});
$('model-view').append(modelView.element);
let shownModelId = null;
function showModelPage(id) {
  if (holdActiveBuild()) return;
  shownModelId = id;
  view('model', {focus: false});
  void modelView.show(id);
}
// "Memory updated" › View: Settings › Personalisation, focused on the item.
async function openMemory(id) {
  openSettings('personalisation');
  await memoryPanel.load();
  if (!memoryPanel.focusItem(id)) memoryPanel.heading.focus();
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
  // Older companions without conversations run one-time tasks instead.
  if (!hasConversations()) { newTool(); return; }
  view('conversation'); conversation.newChat(model?.id ? {model} : undefined);
}
function openChat(id) {
  if (holdActiveBuild()) return;
  view('conversation'); conversation.selectChat(id);
  syncImprovementNotice();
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
    if (id && health?.accounts?.account) void api.post('/api/accounts/last-chat', { chatId: id }).catch(error => notify(error.message, true));
  },
  // While the welcome shows, it explains and offers the first download itself.
  chatSetupOffer:()=>api.connected && !api.needsSignIn && !welcomeShown ? (health?.chatSetup?.revision ? health.chatSetup : null) : null,
  personalChats:()=>Boolean(health?.accounts),
  canChat:()=>supports('generalConversations'), canPlanTasks:()=>supports('taskPlanning'), canUseSalesCsv:()=>supports('salesConversations'),
  canReviewCsv:()=>supports('csvTrends'), canPlanTrip:()=>supports('tripConversations'),
  canResearch:()=>supports('researchConversations'), canFactCheck:()=>supports('chatFactChecks'), canMakeImage:()=>supports('imageConversations'),
  canAttachDocuments:()=>supports('chatAttachments') && supports('generalConversations'),
  chatDocumentReaders:()=>health?.chatDocumentReaders || {},
  canDraftEmail:()=>supports('emailConversations'), canGiveFeedback:()=>supports('turnFeedback'), canEditReplies:()=>supports('editedReplies'),
  onModelsChanged:()=>modelsChanged(), onOpenModel:model=>showModelPage(model.id), onHistory:history=>{sidebar.update(history);renderModels();},
  // Files in chat: a monthly question reviews the report in a chat card; a
  // repeatable one offers Make this a reusable model. Both return the card.
  onMonthlyReport:(source,request,files)=>{ trends.startMonthly(source,request,files); return trends.element; },
  onReusableModel:(source,request)=>toolCardFor(source,request),
  canBuildTools:()=>supports('reusableTools'),
  // A running monthly review (or one still planning) and a running tool build
  // keep their chat card; navigating away parks the monthly one.
  flowLocked:kind=>kind==='monthly'?trends.active():toolBuild.active&&busy,
  onFlowShown:kind=>{if(kind==='monthly')trends.resume();},
  // Context and memory (features.chatPins, features.memory).
  canPin:()=>supports('chatPins'),
  onViewMemory:id=>{ void openMemory(id); },
  onMemoryChanged:()=>{ void memoryPanel.load(); },
  personalStarters:()=>supports('memory')&&supports('modelLifecycle')?personalStarters(latestState):[],
});
$('conversation-view').append(conversation.element);
// ── First run (redesign phase 7) ─────────────────────────────────────────
// A welcome on the new-chat landing until it is skipped or there is any chat
// or model. The first download starts only from its Download button.
const welcome = welcomePanel({
  onDownload: async (offer, job) => {
    const approval = offer?.runtime === 'ollama'
      ? { runtime: offer.runtime, modelId: offer.modelId, digest: offer.digest, byteLimit: offer.byteLimit,
        ...(['failed','cancelled','interrupted','ready'].includes(job?.status) ? { retryJobId:job.id } : {}) }
      : offer?.revision ? { revision: offer.revision } : null;
    if (!approval) throw Error('The text model is already on this Mac.');
    const receipt = await api.post('/api/chat-model/prepare', approval);
    await refreshSavedCount();
    if (['failed','cancelled','interrupted'].includes(receipt?.status))
      throw Error('The previous download stopped. Choose Try download again to approve another attempt.');
  },
  // A larger reviewed starter uses the same approval as Setup details: the
  // server's saved approval for this recommendation, never more than the size on the button.
  onSetupStarter: async starter => {
    const report = await api.post('/api/models/recommend', {request: 'General conversation', preferences: {priority: 'balanced', allowDownload: true}});
    if (!report.runtime?.ready) throw Error(report.runtimeSetup || 'Start the local engine first.');
    if (report.selected?.id !== starter?.modelId || !report.approval) throw Error('This Mac changed since the suggestion. Check again before downloading.');
    if (report.approval.byteLimit > Math.ceil((starter.downloadGB || 0) * 100) * 1e7) throw Error('The download is larger than shown. Check again before downloading.');
    await api.post('/api/models/install', report.approval);
    await refreshSavedCount();
  },
  onStop: async job => { if (job?.id) await api.post('/api/jobs/' + encodeURIComponent(job.id) + '/cancel'); await refreshSavedCount(); },
  onSkip: () => { dismissWelcome(); syncWelcome(); conversation.element.querySelector('[aria-label="Your question"]')?.focus(); },
});
// The job that sets up the suggested starter: the chat download, or the approved catalog install.
function starterJob(job) {
  const starter = health?.starter, offer = health?.chatSetup;
  if (offer?.runtime === 'ollama') return job?.kind === 'install' &&
    job.payload?.approval?.model === offer.modelId && job.payload.approval.digest === offer.digest &&
    ['queued', 'running', 'failed', 'cancelled', 'interrupted', 'ready'].includes(job.status);
  if (starter?.setup === 'catalog') return job?.kind === 'install' && job.payload?.approval?.model === starter.modelId;
  return job?.kind === 'chat-setup';
}
function syncWelcome() {
  const show = shouldShowWelcome({connected: api.connected && !api.needsSignIn && hasConversations(), state: latestState, dismissed: welcomeDismissed()});
  if (show) {
    const matches = (latestState?.jobs || []).filter(starterJob);
    // The actor uses the same ledger order across Welcome and Models installs.
    const setupJob = health?.chatSetup?.runtime === 'ollama'
      ? matches.findLast(job => ['queued', 'running'].includes(job.status)) ?? matches.at(-1)
      : matches.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0];
    welcome.update({health, offer: health?.chatSetup || null, setupJob: setupJob ?? null});
  }
  if (show === welcomeShown) return;
  welcomeShown = show;
  conversation.setWelcome(show ? welcome.element : null, WELCOME_GREETING);
}
// The chat model finished downloading: read the setup offer again once.
let healthReload = null;
function reloadHealthAfterSetup(state) {
  const offer = health?.chatSetup, starter = health?.starter;
  const chatDone = offer && (state?.jobs || []).some(job => job.status === 'ready' && (offer.runtime === 'ollama'
    ? starterJob(job)
    : job.kind === 'chat-setup' && job.payload?.revision === offer.revision));
  const starterDone = starter?.setup === 'catalog' && !starter.installed && (state?.jobs || []).some(job => starterJob(job) && job.status === 'ready');
  if (healthReload || !(chatDone || starterDone)) return;
  const reload = refreshHealth(next => {
    if (!health) return;
    health.chatSetup = next.chatSetup ?? null; health.machine = next.machine ?? health.machine; health.runtimes = next.runtimes ?? health.runtimes;
    health.chatReady = next.chatReady; health.chatReadyModel = next.chatReadyModel; health.chatSetupError = next.chatSetupError; health.starter = next.starter ?? null;
    health.catalogFit = next.catalogFit ?? health.catalogFit; health.models = next.models ?? health.models;
    conversation.refreshCapabilities(); syncWelcome();
  });
  healthReload = reload;
  void reload.catch(() => {}).finally(() => { if (healthReload === reload) healthReload = null; });
}
// ── Offline: the paired companion stopped answering ─────────────────────
// A banner with the real error and Retry, the Mac chip says so, and the
// composer keeps the draft but does not send. Polling keeps trying.
let reachable = true;
const polls = reachabilityTracker({ threshold: 2 });
// The companion answered a poll with an error: say so once (the poll repeats
// it every few seconds) and clear it when a poll succeeds.
let pollError = '';
function showPollError(message) {
  const text = message ? 'Local Lab on your Mac reported an error: ' + message : '';
  if (text === pollError) return;
  if (!text && $('notice').textContent === pollError) hideNotice();
  pollError = text;
  if (text) notify(text, true);
}
const offline = offlineBanner({ onRetry: async () => { await api.get('/api/state'); setReachable(true); } });
$('notice').after(offline.element);
function setReachable(ok, error = '') {
  if (!api.connected) ok = true;
  if (!ok) offline.show(error);
  mac.update({reachable: ok});
  if (ok === reachable) return;
  reachable = ok;
  if (ok) offline.hide();
  conversation.setOffline(ok ? '' : 'Your Mac isn’t responding, so this can’t be sent yet. Your message stays here.');
}
// The monthly CSV report engine runs inside a chat card (or a model page for
// Run on a new file); Open full report shows the read-only report view.
const trends=trendWorkspace(api,{card:true,renderResult:(task,{actions})=>trendResultCard(task,{actions}),onOpenReport:task=>openReport(task),
  onTask:id=>{currentTask=id;selectActivityTask(id);},onSaved:refreshSavedCount});
function openReport(task) {
  if (!task?.trendResult) return;
  reportReturn = currentView === 'model' ? 'model' : 'conversation';
  const back = el('button', {type:'button', class:'text-button report-back', onClick:()=>view(reportReturn)}, reportReturn === 'model' ? '← Back to model' : '← Back to chat');
  $('report-view').replaceChildren(back, trendResultView(task));
  view('report');
}
let reportReturn = 'conversation';
const toolJob=async created=>{currentTask=created.taskId;taskLoad++;selectActivityTask(currentTask);await watchJob(created.jobId,currentTask);};
// Make this a reusable model: the reusable tool build (review, approvals,
// progress and Stop) in a chat card, fed by the chat's attached CSV.
let toolDataset=null;
const toolBuilder=toolBuilderView(api,{getDataset:()=>toolDataset,getCapabilities:()=>health?.features??{},onKindChange:kind=>{toolFileRow.hidden=kind==='email'||Boolean(toolDataset);},onJob:toolJob,onError:message=>notify(message,true),
  onReview:reviewed=>{toolCard.dataset.reviewed=String(reviewed);},onBuild:async(body,context)=>{showBuild();await toolBuild.start(body,context);}});
const toolBuild=toolBuildView(api,{
  onBusy:value=>{busy=value;updateConnection();},
  onCreated:created=>{currentTask=created.taskId;taskLoad++;selectActivityTask(currentTask);},
  onOpen:async id=>{await run(()=>openBuiltTool(id));},
  onSaved:refreshSavedCount,
  onEdit:()=>{hideBuild();toolBuilder.resetReview();toolBuilder.hidden=false;toolFileRow.hidden=Boolean(toolDataset);},
  onShowSaved:()=>{if(!holdActiveBuild())view('models');}
});
// A sales model needs typed columns; a chat's text-only import (or a file no
// longer at hand) asks for the CSV once more, read on this Mac.
const toolFile=el('input',{type:'file',accept:'.csv,text/csv','aria-label':'Sales CSV for this model'});
const toolFileStatus=el('span',{role:'status'});
const toolFileRow=el('div',{class:'chat-tool-file',hidden:true},
  el('label',{class:'file-choice'},'Choose the sales CSV',toolFile),toolFileStatus);
toolFile.addEventListener('change',()=>void run(async()=>{
  const picked=toolFile.files?.[0];if(!picked)return;
  if(!/\.csv$/i.test(picked.name)){toolFileStatus.textContent='Choose a .csv file.';return;}
  toolFileStatus.textContent='Reading the CSV on this Mac…';toolFile.disabled=true;
  try{toolDataset=await api.upload(picked);toolBuilder.refreshDataset();toolFileStatus.textContent=toolDataset.name+' · ready';}
  catch(error){toolFileStatus.textContent=error.message;}
  finally{toolFile.disabled=false;}
}));
const toolCard=el('section',{class:'chat-tool-card','aria-labelledby':'tool-card-title'},
  el('h2',{id:'tool-card-title'},'Make this a reusable model'),
  el('p',{class:'chat-tool-note'},'Builds a model you can run on every new export. Review the setup before anything is downloaded or trained.'),
  toolBuild.element,toolFileRow,toolBuilder);
const typedColumns=source=>Array.isArray(source?.columns)&&!source.columns.every(column=>column.type==='VARCHAR');
function toolCardFor(source,request){
  if(toolBuild.active&&busy){toolBuild.focus();return null;}
  hideBuild();toolBuilder.hidden=false;toolBuilder.resetReview();
  toolDataset=typedColumns(source)?source:null;
  toolFile.value='';toolFileStatus.textContent='';toolFileRow.hidden=Boolean(toolDataset)||request==='Work email replies';
  toolBuilder.refreshDataset();toolBuilder.refreshCapabilities();toolBuilder.prefill({request});
  return toolCard;
}
function showBuild(){toolBuilder.hidden=true;toolFileRow.hidden=true;hideNotice();}
function hideBuild(){toolBuild.dispose();}
// A finished build opens the new model's page (or the saved tool when this
// companion has no model records).
async function openBuiltTool(id){
  const state=await refreshSavedCount();
  const model=(state.models||[]).find(item=>item?.open?.id===id||item?.sources?.includes?.('task:'+id));
  if(lifecycle()&&model?.id){hideBuild();showModelPage(model.id);return;}
  hideBuild();
  await loadTask(id,true);
  $('dashboard').querySelector('input')?.focus();$('dashboard').scrollIntoView({block:'start'});
}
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
const views=['workspace','activity','connection','report','conversation','account','models','saved-work','model'];
const pageNames={workspace:'One-time tasks',activity:'Activity',report:'Report',conversation:'Conversation',account:'Account & storage',models:'Models','saved-work':'Saved work',model:'Model'};
// #notice is a live region: it stays rendered and is-idle hides it visually.
function notify(message, error=false) { $('notice').textContent=message; $('notice').className=error?'error':''; }
function hideNotice() { $('notice').textContent=''; $('notice').className='is-idle'; }
// Retired pages: CSV trends and Create a tool start a chat with a file;
// Tools & tasks is now Other saved work on Models.
const retired = {trends:'file', 'csv-trends':'file', workspace:'tool', 'create-tool':'tool', saved:'models', tools:'models'};
function redirectRetired(name) {
  const target = retired[name];
  if (!target) return false;
  if (target === 'models') { view('models'); return true; }
  if (!api.connected) { view('connection'); return true; }
  if (!hasConversations()) { newTool(); return true; }
  startNewChat();
  // No user gesture here: the composer shows "Attach a file with +" instead
  // of opening the file picker.
  if (target === 'file') conversation.startWithFile('Ask about your file, such as “monthly totals of hours”.', {pick:false});
  else conversation.startWithFile('Describe the report you run every time, such as “weekly sales by product”.', {pick:false});
  return true;
}
function view(name, {focus = true} = {}) {
  if (name !== 'workspace' && redirectRetired(name)) return;
  if (name === 'saved-work' && !api.connected) name = 'connection';
  if (api.needsSignIn && name !== 'connection') name = 'account';
  if (name === 'account') { settings.close({returnFocus:false}); mountAccounts($('account-view')); }
  if (name === 'saved-work') models.setFilter(null);
  models.setWorkView(name === 'saved-work' ? $('saved-work-view') : null);
  currentView = name;
  views.forEach(v=>$(v+'-view').hidden=v!==name);
  const showingTool = name === 'workspace' && !$('dashboard').hidden && $('dashboard').querySelector('.saved-tool');
  markCurrent();
  layout.closeOverlay(); mac.close();
  if (name === 'saved-work') {
    const heading=$('saved-work-heading');
    heading.scrollIntoView({block:'start'});
    if(focus)heading.focus({preventScroll:true});
  } else if (focus) $('main').focus({preventScroll:true});
  $('page-name').textContent=showingTool?'Saved tool':name==='connection'?$('connection-heading').textContent:pageNames[name];
  if (name === 'models') { models.setFilter(null); renderModels(); void loadModelList(); }
}
// aria-current marks the open view; the sidebar marks the open chat or model.
function markCurrent() {
  const showingTool = currentView === 'workspace' && !$('dashboard').hidden && $('dashboard').querySelector('.saved-tool');
  const toolKey = showingTool && currentTask ? 'tool:' + currentTask : null;
  const active = showingTool ? null : currentView === 'model' ? 'models' : currentView;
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
  $('settings-tab-improvement').hidden = !improving();
  $('settings-tab-savings').hidden = !cloudCostAvailable();
  $('settings-mac-connection').textContent = api.connected ? (api.sameOrigin ? 'Connected on this Mac' : 'Paired with your Mac') : 'Not connected';
  $('settings-mac-machine').textContent = api.connected ? [health?.machine?.chip, Number.isFinite(health?.machine?.memoryGB) ? number(health.machine.memoryGB) + ' GB memory' : null].filter(Boolean).join(' · ') || 'Not reported' : 'Not connected';
  $('settings-connect').hidden = api.connected;
  // Readiness as the companion reports it, with its own error when not ready.
  const runtimes = health?.runtimes || {};
  $('settings-mac-engine').textContent = !api.connected ? 'Not connected' : runtimes.terse?.ready ? 'Ready' : runtimes.terse?.error || 'Not reported';
  $('settings-mac-model').textContent = !api.connected ? 'Not connected' : health?.chatSetup
    ? 'Not downloaded yet · ' + (Number.isFinite(health.chatSetup.downloadGB) ? health.chatSetup.downloadGB.toFixed(2) + ' GB, asked before downloading' : 'asked before downloading')
    : 'Nothing to download now';
  dataSettings.update({connected: api.connected, sameOrigin: api.sameOrigin, signedIn: Boolean(health?.accounts?.account), accounts: Boolean(health?.accounts), relayEnabled: runtimes.relay?.enabled === true});
  $('connection-detail').classList.toggle('is-idle', !api.connected || !$('connection-detail').textContent);
  renderAccountSettings();
  $('csv').disabled=!api.connected || busy;
  $('create-button').textContent=api.connected?(selection&&selectionKey===requestKey()?'Run task →':'Review setup →'):'Connect your Mac ↗';
  $('create-button').disabled=busy;
  $('disconnect').disabled=!api.connected;
  $('retry-connection').disabled=!api.connected;
  // The pairing token is kept in memory only (never in storage), so a reload
  // disconnects. A non-secret session flag says this tab was paired, so the
  // connect page explains reconnecting instead of offering the download.
  const reconnecting=!api.connected && wasPaired();
  const offerDownload=!api.connected && !api.sameOrigin && !reconnecting;
  $('mac-download').hidden=!offerDownload;
  $('reconnect-note').hidden=!reconnecting;
  $('connect-local-note').hidden=api.connected || !api.sameOrigin || reconnecting;
  $('connection-heading').textContent=reconnecting?'Reconnect to your Mac':offerDownload?'Get Local Lab for Mac':api.connected?'Connected to your Mac':'Connect to Local Lab on this Mac';
  $('pair-options').hidden=api.connected;
  if(!api.connected){
    $('pair-options').open=api.sameOrigin||reconnecting;
    if(reconnecting)$('manual-pair').open=true;
  }
  $('connection-actions').hidden=!api.connected;
  $('pair-form').hidden=api.connected;
  $('readiness').hidden=true;
}
function renderCompanionCompatibility(){
  conversation.refreshCapabilities();
  trends.setConnected(api.connected&&health?.features?.csvTrends===true);
  toolBuilder.refreshCapabilities();
  // The workspace now holds one-time tasks (companions without chats) and
  // saved results; reusable models are made from a chat.
  const legacy=api.connected&&!hasConversations();
  document.querySelector('.quick-task').open=true;
  const note = $('workspace-heading').querySelector('.heading-note');
  note.hidden = !legacy; note.textContent = legacy ? 'This companion supports one-time tasks.' : '';
  $('edit-setup').textContent = legacy || !api.connected ? '← New task' : '← New chat';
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
  rememberPaired(true);
  $('pair-token').value='';
  accounts.render(health.accounts);
  renderCompanionCompatibility();updateConnection(); renderRuntime();
  $('connection-detail').textContent='Connected directly to your Mac. Your files are processed by the local companion.';$('connection-detail').classList.remove('is-idle');
  hideNotice();
  const deepLink=(globalThis.location?.hash||'').replace(/^#\/?/,'');
  if(!retired[deepLink]||!redirectRetired(deepLink))view(hasConversations()?'conversation':'workspace');
  if(health.accounts?.account){const saved=await api.get('/api/accounts/last-chat');if(saved.chatId)await openSavedTask(saved.chatId);}
  } finally {pairing=false;submit.disabled=false;}
}
function disconnect(force = false) {
  if(force !== true && holdActiveBuild())return;
  settings.close({returnFocus:false});
  accounts.render(null);
  hideBuild();toolBuilder.resetReview();toolBuilder.hidden=false;toolDataset=null;
  selection=null;selectionKey='';setupHealth=null;pendingHealth=0;selectedInstalled=undefined;
  epoch++;displayedChat=null;conversation.reset();api.disconnect();clearTimeout(timer);health=null;dataset=null;currentTask=null;activeJob=null;busy=false;
  $('csv').value='';$('pair-token').value='';$('task').value='';
  for(const id of ['profile','runtime-panel','job-panel','dashboard']) {$(id).hidden=true;$(id).replaceChildren();}
  $('setup-workbench').hidden=false;$('workspace-heading').hidden=false;$('edit-setup').hidden=true;
  $('report-view').replaceChildren();$('activity-list')?.replaceChildren();latestState=null;modelList=null;modelSignature='';modelListError='';shownModelId=null;mac.update({connected:false,state:{}});mac.setReminder(null);renderCompanionCompatibility();updateConnection();renderModels();
  $('connection-detail').textContent='Disconnected. Token and private results cleared from this page.';
  view('connection');
  notify('Disconnected. Running local jobs continue; reconnect to inspect or cancel them.');
}
async function run(action) {
  try {await action();}catch(error){notify(error.message,true);}
}
// Read order comes from when the companion checks start. An older response
// can finish later, but cannot replace a newer review's artifact or runtime.
function modelInInventory(models, model) {
  if (!Array.isArray(models) || !model?.digest) return undefined;
  return models.some(item => item.id === model.id && item.digest?.replace(/^sha256:/,'') === model.digest);
}
function reviewedInstallation(review, read) {
  const model = review.selected;
  const current = setupHealth?.read > read ? setupHealth.report.models : null;
  return modelInInventory(current, model) ?? model?.installed ?? modelInInventory(health?.models, model);
}
function contradictsReview(review, report, installed) {
  const runtime = report.runtimes?.ollama?.ready;
  return (typeof runtime === 'boolean' && runtime !== review.runtime?.ready)
    || (installed === true && modelInInventory(report.models, review.selected) === false);
}
function approvalFor(review) {
  const { selected: model, approval } = review;
  if (!model || selectedInstalled || review.runtime?.ready !== true) return null;
  return approval?.model === model.id && Boolean(model.digest) && approval.digest === model.digest
    && Number.isSafeInteger(approval.byteLimit) && approval.byteLimit > 0 ? approval : null;
}
function workspaceScope() {
  const pairing = epoch, workspace = api.workspaceGeneration;
  return () => pairing === epoch && workspace === api.workspaceGeneration;
}
async function refreshHealth(apply = next => { health = next; }) {
  const current = workspaceScope(), read = ++setupRead;
  pendingHealth = read;
  renderRuntime();
  try {
    const next = await api.get('/api/health');
    if (!current() || read !== pendingHealth) return false;
    if (selection && read > selectedAt) {
      if (contradictsReview(selection, next, selectedInstalled)) {
        selection = null;
        selectionKey = '';
        selectedInstalled = undefined;
      } else {
        selectedInstalled = modelInInventory(next.models, selection.selected) ?? selectedInstalled;
      }
    }
    setupHealth = { read, report: next };
    apply(next);
    return true;
  } catch (error) {
    if (!current() || read !== pendingHealth) return false;
    throw error;
  } finally {
    if (current() && read === pendingHealth) {
      pendingHealth = 0;
      updateConnection();
      renderRuntime();
    }
  }
}

let renderedReview = null;
function renderRuntime() {
  const panel = $('runtime-panel');
  const review = selection;
  panel.hidden = !review;
  if (!review) { renderedReview = null; panel.replaceChildren(); return; }

  const model = review.selected;
  const installed = selectedInstalled;
  const needsApproval = model && !installed && review.runtime?.ready === true;
  const approval = approvalFor(review);
  const download = approval
    ? el('button', { type:'button', class:'secondary', disabled:busy || pendingHealth > selectedAt, onClick:event=>{
      if (event.currentTarget.isConnected && !event.currentTarget.disabled) run(()=>install(review));
    } }, Number.isFinite(model.downloadRequiredGB) ? `Download · ${number(model.downloadRequiredGB)} GB` : 'Download')
    : null;
  const open = renderedReview === review
    ? panel.querySelector('.setup-details')?.hasAttribute('open') === true : !model;
  renderedReview = review;
  panel.replaceChildren(el('div', { class:'runtime-row' },
    el('div', {}, el('h2', {}, model?.name || model?.id || 'No compatible model'),
      model ? el('p', {}, setupStatus(model, review.machine ?? {}, review.runtime, installed)) : null),
    download));
  if (needsApproval) panel.append(el('p', {}, approval
    ? 'Approve up to ' + approval.byteLimit.toLocaleString() + ' model bytes across attempts. SHA-256 ' + approval.digest
    : 'Update your local companion to approve this download.'));
  if (review.runtimeSetup) panel.append(el('p', {}, review.runtimeSetup));
  panel.append(setupDetails(review, { open, selectedInstalled:installed }), modelInventoryView(api));
}
async function recommend() {
  if (busy) throw new Error('Wait for the current local job to finish.');
  const key=requestKey(),current=workspaceScope(),version=reviewVersion,read=++setupRead;
  setupWork=current;busy=true;updateConnection();notify('Checking your Mac and compatible models…');
  try {
    const result=await api.post('/api/models/recommend',{request:$('task').value.trim(),...(dataset?{inputKind:dataset.kind==='document'?'document':'csv'}:{}),preferences:preferences()});
    if(!current() || version!==reviewVersion || key!==requestKey())return;
    if (setupHealth?.read > read && contradictsReview(result, setupHealth.report, result.selected?.installed)) {
      selection=null;selectionKey='';
      notify('Mac setup changed during review. Review setup again.');
      return;
    }
    selection=result;selectionKey=key;selectedAt=read;selectedInstalled=reviewedInstallation(result, read);hideNotice();
  } catch(error) {
    if(current() && version===reviewVersion && key===requestKey())throw error;
  } finally {
    if(current() && setupWork===current){setupWork=null;busy=false;updateConnection();renderRuntime();}
  }
}
async function install(review) {
  if(busy)throw new Error('Wait for the current local job to finish.');
  if(selection!==review || selectionKey!==requestKey() || pendingHealth>selectedAt)throw new Error('Review setup for this task first.');
  const approval=approvalFor(review);
  if(!approval)throw new Error('Review setup for this task first.');
  const current=workspaceScope();
  setupWork=current;busy=true;renderRuntime();
  try {
    const result=await api.post('/api/models/install',approval);
    if(current())await watchJob(result.jobId,null,{ review, approval, current });
  } catch(error){if(current()){setupWork=null;busy=false;renderRuntime();throw error;}}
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
  const file=$('csv').files[0];reviewVersion++;selection=null;selectionKey='';if(!file){dataset=null;toolBuilder.refreshDataset();$('profile').replaceChildren();$('profile').hidden=true;renderRuntime();updateConnection();return;}
  dataset=null;$('profile').hidden=true;$('profile').replaceChildren();
  toolBuilder.refreshDataset();renderRuntime();updateConnection();
  if(file.size===0){$('csv').value='';throw new Error('The selected file is empty.');}
  const generation=epoch;busy=true;updateConnection();notify(`Importing ${file.name}…`);
  try {if(/\.(jpe?g|png)$/i.test(file.name))throw Error('Choose a CSV or document for this task.');const result=await api.upload(file);if(generation!==epoch)return;dataset=result;toolBuilder.refreshDataset();if(dataset.kind==='document'){$('profile').hidden=false;$('profile').replaceChildren(el('h3',{},dataset.name));}else renderProfile();hideNotice();}
  finally{if(generation===epoch){busy=false;updateConnection();}}
}
async function createTask(event) {
  event.preventDefault();if(busy)throw new Error('Wait for the current local operation to finish.');if(!api.connected){view('connection');return;}
  if(!$('task').value.trim())throw new Error('Describe what you want to understand.');
  if(!selection||selectionKey!==requestKey()){await recommend();return;}
  if(!selection.selected)throw new Error('No compatible model for this task and machine. Review setup details.');
  if(!selectedInstalled)throw new Error('Download the selected model first.');
  const modelId=selection.selected.id;
  if(!dataset){const result=await api.post('/api/tasks',{request:$('task').value.trim(),modelId,preferences:preferences()});currentTask=result.taskId;taskLoad++;selectActivityTask(currentTask);await watchJob(result.jobId);return;}
  if(dataset.kind==='document'){const result=await api.post('/api/tasks',{documentId:dataset.id,request:$('task').value.trim(),modelId,preferences:preferences()});currentTask=result.taskId;taskLoad++;selectActivityTask(currentTask);await watchJob(result.jobId);return;}
  const operation=$('operation').value;
  if(!$('group-column').value || (operation!=='count'&&!$('measure-column').value) || (operation==='product_sum'&&!$('measure-column2').value))throw new Error('Choose the measure and group columns before continuing.');
  const result=await api.post('/api/tasks',{request:$('task').value.trim(),datasetId:dataset.id,modelId,preferences:preferences(),measure:{operation,column:$('measure-column').value||undefined,column2:operation==='product_sum'?$('measure-column2').value:undefined},dateColumn:$('date-column').value||null,groupColumn:$('group-column').value,filterColumn:$('filter-column').value||null,negativePolicy:$('negative-policy').value,reuseRecipe:false});
  currentTask=result.taskId;taskLoad++;selectActivityTask(currentTask);await watchJob(result.jobId);
}
async function watchJob(id,taskId=currentTask,installAttempt=null) {
  clearTimeout(timer);activeJob=id;busy=true;updateConnection();renderRuntime();
  const generation=epoch;
  const current=installAttempt?.current ?? (()=>generation===epoch);
  const panel=$('job-panel');panel.hidden=false;
  const title = el('h2',{},'Local job');
  const status = el('p',{});
  const progress = el('progress',{hidden:true,'aria-label':'Job progress'});
  let stopping = false;
  const cancel = el('button',{type:'button',class:'secondary',onClick:()=>run(async()=>{
    if (!current() || stopping) return;
    stopping=true; cancel.disabled=true;
    try {
      await api.post(`/api/jobs/${encodeURIComponent(id)}/cancel`);
      if (current()) notify('Cancellation requested.');
    } catch (error) {
      if (current()) { stopping=false; cancel.disabled=false; throw error; }
    }
  })},'Stop');
  panel.replaceChildren(el('div',{class:'runtime-row'},el('div',{},title,status),cancel),progress);
  const poll=async()=>{
    if(!current())return;
    try {
      const job=await api.get(`/api/jobs/${encodeURIComponent(id)}`);if(!current())return;
      const stage = job.stage || 'Local job';
      if (title.textContent !== stage) title.textContent = stage;
      if (status.textContent !== job.status) status.textContent = job.status;
      cancel.disabled=stopping || !['queued','running'].includes(job.status);
      progress.hidden=!(job.progress?.total>0);
      if (!progress.hidden) {progress.max=job.progress.total;progress.value=job.progress.completed;}
      if(['ready','failed','cancelled','interrupted'].includes(job.status)){
        if(installAttempt && setupWork===current)setupWork=null;
        busy=false;activeJob=null;updateConnection();
        if(job.error)panel.append(el('p',{},job.error));
        if(job.status==='ready') {
          if (job.kind === 'install') {
            const receipt = job.payload?.approval;
            const expected = installAttempt?.approval;
            if (job.id === id && expected && selection === installAttempt.review &&
                ['recommendationId','model','digest','byteLimit'].every(key => receipt?.[key] === expected[key])) {
              // The worker has verified this artifact. Retire this exact
              // approval before a separate health request can fail.
              selectedInstalled = true;
            }
            panel.hidden = true;
            try {
              if (await refreshHealth() && current()) hideNotice();
            } catch {
              if (current()) notify('Download finished. The latest Mac readings could not be refreshed.');
            }
            return;
          }
          if(job.taskId || taskId)await loadTask(job.taskId||taskId);
          if(!current())return;
          hideNotice();panel.hidden=true;
          if(job.kind==='tool-run'&&!$('workspace-view').hidden) {
            const target=$('dashboard').querySelector('.reply-result h2');
            if(target){target.setAttribute('tabindex','-1');target.focus();}
          }
        }else if(job.kind==='install'){renderRuntime();panel.append(el('button',{type:'button',class:'secondary',onClick:()=>run(recommend)},'Review setup again'));notify(job.error || 'Download stopped. Retry with the same approval, or review setup again for a new allowance.',job.status!=='cancelled');}else {if(job.kind==='tool-run')$('dashboard').querySelector('.saved-tool')?.recoverRun?.();notify(job.error || `Job ${job.status}. You can retry from your saved task.`,job.status!=='cancelled');}
      }else timer=setTimeout(poll,1000);
    }catch(error){if(!current())return;if(installAttempt && setupWork===current)setupWork=null;busy=false;updateConnection();panel.append(el('p',{},'Connection interrupted. The local job may still be running. Reconnect and check Activity before starting another.'));notify(error.message,true);}
  };
  await poll();
}
async function loadTask(id, openWorkspace=false) {
  if(holdActiveBuild())return;
  const generation=epoch, load=++taskLoad;const task=await api.get(`/api/tasks/${encodeURIComponent(id)}`);if(generation!==epoch||load!==taskLoad)return;
  if(task.kind==='conversation'){currentTask=task.id;selectActivityTask(task.id);conversation.open(task);view('conversation');return;}
  if(task.kind==='trend'){
    await trends.open(task);if(generation!==epoch||load!==taskLoad)return;
    view('conversation');conversation.showFlow({request:task.request||'',title:task.trendResult?.definition?.metricLabel||task.request||'Monthly report',
      attachment:task.trendResult?.datasetName?{name:task.trendResult.datasetName}:null,card:trends.element,kind:'monthly'});
    currentTask=task.id;selectActivityTask(task.id);
    return;
  }
  if(task.kind==='tool'&&!task.toolResult){
    const state=await api.get('/api/state');if(generation!==epoch||load!==taskLoad)return;
    const job=savedToolBuildJob(task,state);
    if(!job){notify('No saved creation job was found. Your existing tools are unchanged.',true);return;}
    const card=toolCardFor(null,task.request||'');if(!card)return;
    view('conversation');conversation.showFlow({request:task.request||'',title:task.request||'Reusable model',card,kind:'tool'});
    currentTask=task.id;selectActivityTask(currentTask);
    showBuild();const setup=savedBuildSetup(task);toolBuild.resume(job,setup.context,setup.body);
    return;
  }
  if(openWorkspace)view('workspace');
  $('dashboard').replaceChildren();$('dashboard').hidden=true;
  currentTask=task.id;selectActivityTask(currentTask);

  if(task.toolResult){$('dashboard').hidden=false;$('setup-workbench').hidden=true;$('workspace-heading').hidden=true;$('edit-setup').hidden=false;$('dashboard').replaceChildren(savedToolView(task.toolResult,task.toolRun,api,{onJob:toolJob,onError:message=>notify(message,true),preview:task.toolPreview,onRecreate:()=>{if(!busy)recreateEmailTool();}}));return;}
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
  if(task.dashboard)renderDashboard(task.dashboard,task.fineTune,task.liveReport);else notify(task.error||`Saved task is ${task.status}.`);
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
function renderDashboard(data,fineTune=null,liveReport=null) {
  const focusResult=$('setup-workbench').contains(document.activeElement);
  $('setup-workbench').hidden=true;$('workspace-heading').hidden=true;$('edit-setup').hidden=false;
  const panel=$('dashboard');
  const tools=el('div',{class:'dashboard-tools'});
  const summary=el('p',{class:'dashboard-summary'});
  const status=el('p',{class:'sr-only','role':'status','aria-live':'polite','aria-atomic':'true'});
  const title=el('h2',{id:'dashboard-title',tabindex:'-1'},'Understand your data');
  const results=el('div',{class:'dashboard-results'});
  const heading=el('div',{class:'dashboard-heading'},el('div',{},title,summary),tools);
  panel.hidden=false;
  const followup=el('form',{class:'followup'},el('label',{class:'sr-only',for:'followup'},'Ask a follow-up'),el('input',{id:'followup',required:true,maxlength:2000,placeholder:'What else would you like to understand?'}),el('button',{class:'primary',type:'submit',disabled:busy},'Ask'));
  followup.addEventListener('submit',event=>{event.preventDefault();run(async()=>{const result=await api.post('/api/tasks/'+encodeURIComponent(currentTask)+'/followup',{request:followup.querySelector('input').value.trim()});currentTask=result.taskId;taskLoad++;selectActivityTask(currentTask);await watchJob(result.jobId);});});
  panel.replaceChildren(heading,status,results,followup);
  if (liveReport) panel.append(el('details', {class:'source-note'},
    el('summary', {}, 'Saved reporting result'), el('pre', {}, JSON.stringify(liveReport, null, 2))));
  const filter=data.filters?.[0];
  let applied='', sequence=0;
  if (filter) {
    const select=el('select',{id:'dashboard-filter','aria-label':`Filter by ${filter.column}`},
      el('option',{value:''},'All groups'),filter.values.map(value=>el('option',{value},value)));
    tools.append(el('label',{for:select.id},filter.column),select);
    select.addEventListener('change',async()=>{
      const value=select.value, generation=epoch, load=taskLoad, id=currentTask, request=++sequence;
      const current=()=>request===sequence && generation===epoch && load===taskLoad && id===currentTask &&
        currentView==='workspace' && panel.contains(select);
      try {
        const updated=await api.post(`/api/tasks/${encodeURIComponent(id)}/dashboard`,{filter:value?{column:filter.column,value}:null});
        if(!current())return;
        applied=value;
        const {lead, rowsUsed}=renderResults(updated);
        const leadLabel=lead?.label==='Included rows'?'Entries analyzed':lead?.label;
        status.textContent=[`Dashboard updated for ${value || 'all groups'}.`,
          lead ? `${leadLabel}: ${dashboardNumber(lead.value)}.` : Number.isFinite(rowsUsed) ? `${number(rowsUsed)} entries.` : ''].filter(Boolean).join(' ');
      } catch(error) {
        if(!current())return;
        select.value=applied;
        notify(error.message,true);
      }
    });
  }
  renderResults(data);
  if(focusResult)title.focus({preventScroll:true});
  function renderResults(data) {
    const source=data.source||{};
    const measure=typeof source.measure==='string'?source.measure:source.measure?`${{sum:'Sum of',mean:'Average of',count:'Count of rows',product_sum:'Sum of'}[source.measure.operation]||source.measure.operation} ${source.measure.operation==='count'?'':source.measure.column||''}${source.measure.column2?' × '+source.measure.column2:''}`:'Measure not reported';
    const rowsUsed=source.filteredRows??source.rows;
    summary.textContent=[measure.trim(),Number.isFinite(rowsUsed)?`${number(rowsUsed)}${Number.isFinite(source.rows)&&source.rows!==rowsUsed?' of '+number(source.rows):''} entries`:null,applied?`${filter.column}: ${applied}`:null].filter(Boolean).join(' · ');
    results.replaceChildren();
    results.append(el('div',{class:'kpis'},(data.kpis||[]).map((k,i)=>el('div',{class:i===0?'kpi kpi--lead':'kpi'},el('small',{},k.label==='Included rows'?'Entries analyzed':k.label),el('strong',{},dashboardNumber(k.value))))));
    results.append(statisticalInsightsView(data));
    results.append(el('div',{class:'charts'},(data.charts||[]).map(chartView)));
    if(fineTune)results.append(el('details',{class:'workflow-disclosure','data-workflow':'training-results'},el('summary',{},'Reporting model · measured tuning'),tuningResultView(fineTune)));
    results.append(el('details',{class:'source-note'},el('summary',{},'Source and measure'),el('p',{},`${number(source.filteredRows??source.rows)} of ${number(source.rows)} rows · ${measure} · Negative values: ${source.negativePolicy||'as supplied'}. Model: ${data.model?.id||'not reported'} · Configuration: ${data.configuration||'not reported'}.`)));
    return {lead:data.kpis?.[0],rowsUsed};
  }
}
function updateSaved(state) {
  const workChanged = !latestState || workSignature(latestState) !== workSignature(state);
  latestState = state; if (workChanged) renderModels(); mac.update({connected:api.connected, machine:health?.machine?.chip || '', state});
  // Sizes and the unsaved reminder come from GET /api/models; reload it when the models change.
  const signature = Array.isArray(state.models) ? JSON.stringify(state.models.map(model => [model.id, model.status, model.chatIds?.length, model.idle])) : '';
  if (signature !== modelSignature) { modelSignature = signature; if (signature) void loadModelList(); }
  $('settings-mac-queue').textContent = api.connected ? (mac.summary().label || 'Nothing running') : 'Not connected';
  syncImprovementNotice();
  reloadHealthAfterSetup(state); syncWelcome();
}
// "This model improved · v3 · What changed" in the open chat of a model whose
// newer version took over (state.models[].improvement.notice).
// Otherwise, once per model until answered, the offer to keep improving it
// (state.models[].improvement.offer === 'ask'); an answer stays shown in that chat.
let noticeKey = '', offerAnsweredIn = '';
function syncImprovementNotice() {
  const chatId = conversation.current();
  const models = supports('modelImprovement') && chatId ? (latestState?.models || []).filter(item => item?.chatIds?.includes(chatId)) : [];
  const model = models.find(item => item.improvement?.notice) || null;
  const asking = model ? null : models.find(item => item.improvement?.offer === 'ask') || null;
  const key = model ? model.id + ':' + model.improvement.notice.number + ':' + chatId : asking ? 'offer:' + asking.id + ':' + chatId : '';
  if (key === noticeKey) return;
  if (!key && offerAnsweredIn && offerAnsweredIn === chatId) return;
  noticeKey = key; offerAnsweredIn = '';
  conversation.setImprovementNotice(model ? improvementNotice(api, model, {onOpenModel: item => showModelPage(item.id), onDone: () => { void refreshSavedCount(); }})
    : asking ? improvementOfferCard(api, asking, {onReviewSettings: from => openSettings('improvement', from), onAnswered: () => { offerAnsweredIn = chatId; void refreshSavedCount(); }}) : null);
}
// "You've asked for email replies 4 times. Make a model for this?" on the landing.
const answeredSuggestions = new Set();
function showSuggestion(state) {
  const found = supports('memory') && supports('modelLifecycle') ? modelSuggestion(state) : null;
  const waiting = found && !answeredSuggestions.has(found.key) ? found : null;
  // One banner at a time: Protect your chats wins while there is no account.
  const banner = landingBanner({ hasAccount: Boolean(health?.accounts?.hasAccounts), protect: Boolean(document.getElementById('protect-chats')), suggestion: waiting });
  const suggestion = banner === 'suggestion' ? waiting : null;
  const shown = conversation.banners.querySelector('.model-suggestion');
  if (shown && shown.dataset.key === suggestion?.key) return;
  shown?.remove();
  const card = suggestionCard(api, suggestion, {
    onMade: made => { answeredSuggestions.add(suggestion.key); notify(made.name + ' is now a model. It is in Models, ready for new chats.' +
      (made.improvement?.offer === 'ask' ? ' Open it to turn on improvement.' : made.improvement?.offer === 'on' ? ' Improvement is on.' : '')); modelsChanged(); },
    onDismissed: () => answeredSuggestions.add(suggestion.key)});
  if (card) conversation.banners.append(card);
}
const PROTECT_DISMISSED='local-lab-protect-dismissed';
let protectDismissedInMemory=false;
function protectDismissed(){try{return globalThis.sessionStorage?.getItem(PROTECT_DISMISSED)==='1'||protectDismissedInMemory;}catch{return protectDismissedInMemory;}}
function rememberProtectDismissed(){protectDismissedInMemory=true;try{globalThis.sessionStorage?.setItem(PROTECT_DISMISSED,'1');}catch{/* memory only */}}
observeLocalActivity(event => {
  if (event.type === 'account-locked') { disconnect(true); window.location.reload(); return; }
  if (event.type === 'state') {
    polls.succeeded(); setReachable(true); showPollError('');
    conversation.observe(event.state);updateSaved(event.state);
    const hasReply = event.state.tasks?.some(task => task.kind === 'conversation' && task.turns?.some(turn => turn.answer));
    if(health?.accounts && !health.accounts.hasAccounts && hasReply && !document.getElementById('protect-chats') && !protectDismissed()) {
      // A slim, dismissible banner on the new-chat landing (the conversation
      // hides its banners once a chat is open). Dismissal lasts for this session.
      const prompt=el('div',{id:'protect-chats',class:'chat-banner',role:'region','aria-label':'Protect your chats'},el('p',{},'Protect your chats with a local account.'));
      prompt.append(el('button',{type:'button',class:'text-button',onClick:()=>openSettings('account')},'Protect my chats'),
        el('button',{type:'button',class:'icon-button','aria-label':'Dismiss',title:'Not now',onClick:()=>{rememberProtectDismissed();prompt.remove();showSuggestion(latestState||{});conversation.element.querySelector('[aria-label="Your question"]')?.focus();}},
          el('span',{'aria-hidden':'true'},'×')));
      conversation.banners.append(prompt);
    }
    showSuggestion(event.state);
  }
  if (event.type === 'error') {
    // Offline only after two polls in a row got no answer; an HTTP error from
    // the companion is shown as an error and Send stays available.
    const verdict = polls.failed(event);
    if (verdict.offline) { showPollError(''); setReachable(false, event.error); }
    else if (!event.network) { setReachable(true); showPollError(verdict.error); }
  }
  if (event.type === 'disconnected') { displayedChat = null; polls.succeeded(); setReachable(true); showPollError(''); updateSaved({}); }
});
async function refreshSavedCount(){const generation=epoch;const state=await api.get('/api/state');if(generation===epoch)updateSaved(state);return state;}
// Run on a new file: on the model page when it is open, otherwise as a chat card.
function useTrendTool(tool) {
  if (holdActiveBuild()) return;
  trends.openTool(tool);
  if (currentView === 'model') { modelView.showRun(trends.element); return; }
  view('conversation');
  conversation.showFlow({request:'Run ' + tool.title + ' on a new file', title:tool.title, card:trends.element, kind:'monthly'});
}
function recreateEmailTool() {
  if (holdActiveBuild()) return;
  const card = toolCardFor(null, 'Work email replies');
  if (!card) return;
  toolBuilder.chooseKind('email');
  view('conversation'); conversation.showFlow({request:'Make a reusable email reply model', title:'Email replies', card, kind:'tool'});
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
// Other saved work on Models: one-off reports, dashboards, documents and
// unfinished builds (what Tools & tasks used to list besides chats and models).
const workSignature = state => JSON.stringify((state?.tasks || []).map(task => [task.id, task.status, task.kind, Boolean(task.toolResult)]));
function otherWork() {
  if (!api.connected) return [];
  const statusLabel = status => ({ready:'Ready',running:'Running',queued:'Waiting',failed:'Failed',cancelled:'Stopped',interrupted:'Interrupted'})[status] || status || 'Saved';
  return (latestState?.tasks || []).filter(task => task && task.kind !== 'conversation' && !task.toolResult).map(task => {
    const kind = task.kind === 'trend' ? 'Monthly report' : task.kind === 'tool' ? 'Unfinished model' : task.dashboard ? 'Dashboard' :
      task.documentResult ? 'Document' : task.textResult ? 'Local answer' : 'Saved task';
    const icon = task.kind === 'trend' ? 'trend' : task.kind === 'tool' ? 'tool' : task.dashboard ? 'dashboard' : 'document';
    const detail = task.status === 'ready' ? kind : kind + ' · ' + statusLabel(task.status);
    return {id: task.id, title: task.request || task.trendResult?.definition?.metricLabel || kind, detail, kind, icon};
  });
}
$('monitor-panel').addEventListener('review-failed-job',event=>{
  if(!api.connected || api.needsSignIn || currentView!=='activity' || holdActiveBuild())return;
  const job=latestState?.jobs?.find(job=>job.id===event.detail);
  const recovery=failedJobRecovery(job,latestState);
  if(!recovery)return;
  if(recovery.taskId)void run(()=>openSavedTask(recovery.taskId));
  else openSettings('mac',document.activeElement);
});
document.querySelectorAll('[data-view]').forEach(button=>button.addEventListener('click',()=>{
  $('more-menu').open=false;
  // One-time task: the CSV dashboard, text and document tasks that are not chats.
  if(button.dataset.view==='workspace'){newTool();return;}
  if(button.dataset.view==='saved-work' && holdActiveBuild())return;
  view(button.dataset.view);
}));
// While a model is being made, its chat card stays open until it finishes or stops.
function holdActiveBuild(){
  if(!toolBuild.active||!busy)return false;
  if(currentView!=='conversation')view('conversation');
  toolBuild.focus();notify('Wait for creation to finish, or choose Stop and wait for confirmation before opening another task.');return true;
}
document.querySelector('.brand').addEventListener('click',event=>{if(holdActiveBuild())event.preventDefault();});
function newTool() {
  if(holdActiveBuild())return;
  if(busy){notify('Wait for the current task, or stop it in Activity.');return;}
  taskLoad++;currentTask=null;selectActivityTask(null);
  $('dashboard').replaceChildren();$('dashboard').hidden=true;$('setup-workbench').hidden=false;$('workspace-heading').hidden=false;$('edit-setup').hidden=true;
  view('workspace');
  $('task').focus();
}
$('edit-setup').addEventListener('click',()=>startNewChat());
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
for(const id of ['task','model-priority','allow-download','download-budget'])$(id).addEventListener('input',()=>{reviewVersion++;selection=null;selectionKey='';renderRuntime();updateConnection();});
$('task-form').addEventListener('submit',event=>run(()=>createTask(event)));
$('csv').addEventListener('change',()=>run(importCSV));
$('pair-form').addEventListener('submit',event=>{event.preventDefault();run(()=>pair($('pair-token').value));});
// Inside Settings the page notice sits behind the modal: answer in This Mac.
function connectionMessage(message, error = false) {
  if (!settings.isOpen()) { notify(message, error); return; }
  const detail = $('connection-detail');
  detail.textContent = message; detail.classList.toggle('error', error); detail.classList.remove('is-idle');
}
$('retry-connection').addEventListener('click',async()=>{
  const current = workspaceScope();
  try { if(await refreshHealth() && current())connectionMessage('Your local companion is reachable.'); }
  catch(error){ if(current())connectionMessage(error.message,true); }
});
api.onWorkspaceChange(()=>{
  if (setupWork) {
    setupWork = null;
    busy = false;
    if (activeJob) {
      clearTimeout(timer);
      activeJob = null;
      $('job-panel').hidden = true;
    }
  }
  selection=null;selectionKey='';setupHealth=null;pendingHealth=0;selectedInstalled=undefined;healthReload=null;
  renderRuntime();
});
// Disconnect on purpose: the connect page no longer offers to reconnect. A
// reload (pagehide) keeps the flag, so the page explains pasting the token again.
$('disconnect').addEventListener('click',event=>{disconnect(event);if(!api.connected){rememberPaired(false);updateConnection();}});
window.addEventListener('pagehide',()=>{trends.dispose();disconnect();});
updateConnection();
view('connection');
// Both hosted and same-origin pages require explicit token pairing.

// Native hosts wait for this event before submitting the in-memory pairing token.
// It fires only after the form's preventDefault handler is installed.
window.dispatchEvent(new window.Event('local-lab-web-ready'));
