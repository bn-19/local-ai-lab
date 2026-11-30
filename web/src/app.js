import {visionView,pileResultView,pileEstimateView} from './vision.js';
import {toolBuilderView,savedToolView} from './tools.js';
import {toolBuildView} from './tool-build.js';
import {modelInventoryView} from './model-inventory.js';
import {showAgentLoop,hideAgentLoop} from './agent-loop.js';
import { LocalAPI, selectActivityTask } from './api.js';
import { element as el, chartView, number, sampleDashboard, measureColumns, tuningResultView, statisticalInsightsView } from './dashboard.js';
const $ = id => document.getElementById(id);
const api = new LocalAPI();
const experiments=new URLSearchParams(globalThis.location?.search||'').get('experimental');
const reportingExperiments=experiments==='reporting';
const visionPanel=experiments==='vision'?visionView(api):null;if(visionPanel)$('workspace-view').append(visionPanel);
let selection=null,selectionKey='';
const preferences=()=>({priority:$('model-priority').value,allowDownload:$('allow-download').checked,...($('download-budget').value!==''?{maxDownloadGB:Number($('download-budget').value)}:{})});
const requestKey=()=>JSON.stringify([$ ('task').value.trim(),dataset?.id,preferences()]);
let health=null, dataset=null, currentTask=null, activeJob=null, timer=null, sample=false, busy=false, pairing=false, epoch=0, taskLoad=0;
const toolJob=async created=>{currentTask=created.taskId;taskLoad++;selectActivityTask(currentTask);sample=false;await watchJob(created.jobId,currentTask);};
const toolBuilder=toolBuilderView(api,{getDataset:()=>dataset,onJob:toolJob,onError:message=>notify(message,true),onReview:reviewed=>{$('workspace-heading').hidden=reviewed;$('setup-workbench').dataset.reviewed=String(reviewed);},onBuild:async(body,context)=>{showBuild();await toolBuild.start(body,context);}});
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
const views=['workspace','saved','activity','connection'];
function notify(message, error=false) { $('notice').textContent=message; $('notice').className=error?'error':''; $('notice').hidden=false; }
function view(name) {
  views.forEach(v=>$(v+'-view').hidden=v!==name);
  document.querySelectorAll('[data-view]').forEach(b=>{const active=b.dataset.view===name;b.classList.toggle('active',active);if(active)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});
  $('main').focus({preventScroll:true});
  $('page-name').textContent={workspace:'Create a tool',saved:'Your tools & tasks',activity:'Activity',connection:$('connection-heading').textContent}[name];
}
function updateConnection() {
  $('connection-badge').textContent=api.connected?'● On this Mac':'○ Not connected';
  $('connection-badge').className='badge'+(api.connected?' connected':'');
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
  $('rail-device').hidden=!api.connected;
  $('rail-device').textContent=health?.machine?.chip || '';
  $('connection-link').textContent=api.connected?'Connection ↗':'Connect your Mac ↗';
  $('readiness').hidden=true;
}
function renderCompanionCompatibility(){
  const legacy=api.connected&&health?.features?.reusableTools!==true;
  $('tool-builder-slot').hidden=legacy;
  const quick=document.querySelector('.quick-task');if(legacy)quick.open=true;
  $('workspace-heading').querySelector('h1').textContent=legacy?'Work with a local model':'Make a tool for your work';
  $('workspace-heading').querySelector('.heading-note').textContent=legacy?'Your companion supports one-time tasks. Reusable tools need a newer Mac runtime.':'Create a sales-reporting tool you can use again.';
  document.querySelector('.file-zone label').textContent=legacy?'Choose your file':'Start with your sales CSV';
  document.querySelector('.file-zone p').textContent=legacy?'Your file stays on this Mac. Choose a CSV or a supported document.':'Sales reporting is the first supported learning task. Your file stays on this Mac.';
}
async function pair(token) {
  if(pairing)return;
  pairing=true;
  const submit=$('pair-form').querySelector('button');submit.disabled=true;
  try {
  const generation=++epoch;
  health=await api.pair(token);
  if(generation!==epoch)return;
  $('pair-token').value='';
  renderCompanionCompatibility();updateConnection(); renderRuntime();
  $('connection-detail').textContent='Connected directly to your Mac. Your files are processed by the local companion.';
  $('notice').hidden=true;view('workspace');
  await refreshSavedCount();
  } finally {pairing=false;submit.disabled=false;}
}
function disconnect() {
  if(holdActiveBuild())return;
  hideAgentLoop();hideBuild();toolBuilder.resetReview();
  selection=null;selectionKey='';
  epoch++;api.disconnect();clearTimeout(timer);health=null;dataset=null;currentTask=null;activeJob=null;sample=false;busy=false;
  $('csv').value='';$('pair-token').value='';$('task').value='';$('saved-count').textContent='0';
  for(const id of ['profile','runtime-panel','job-panel','dashboard']) {$(id).hidden=true;$(id).replaceChildren();}
  $('setup-workbench').hidden=false;$('workspace-heading').hidden=false;$('edit-setup').hidden=true;
  $('saved-list').replaceChildren();$('activity-list')?.replaceChildren();renderCompanionCompatibility();updateConnection();
  $('connection-detail').textContent='Disconnected. Token and private results cleared from this page.';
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
      select.replaceChildren(el('option',{value:''},'Choose a column'),names.map(name=>el('option',{value:name},name)));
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
  const file=$('csv').files[0];selection=null;selectionKey='';if(!file){dataset=null;$('profile').replaceChildren();$('profile').hidden=true;renderRuntime();updateConnection();return;}
  if(file.size===0)throw new Error('This file is empty. Choose another file.');
  dataset=null;$('profile').hidden=true;$('profile').replaceChildren();
  const generation=epoch;busy=true;updateConnection();notify(`Importing ${file.name}…`);
  try {if(/\.(jpe?g|png)$/i.test(file.name)){if(!visionPanel)throw Error('Photo recognition is experimental. Choose a CSV or document for this workspace.');await visionPanel.uploadPhoto(file);if(generation!==epoch)return;dataset=null;$('profile').hidden=true;$('notice').hidden=true;$('setup-workbench').hidden=true;$('workspace-heading').hidden=true;$('edit-setup').hidden=false;return;}const result=await api.upload(file);if(generation!==epoch)return;dataset=result;toolBuilder.refreshDataset();if(dataset.kind==='document'){$('profile').hidden=false;$('profile').replaceChildren(el('h3',{},dataset.name));}else renderProfile();$('notice').hidden=true;}
  finally{if(generation===epoch){busy=false;updateConnection();}}
}
async function createTask(event) {
  event.preventDefault();if(busy)throw new Error('Wait for the current local operation to finish.');if(!api.connected){view('connection');return;}
  if(!$('task').value.trim())throw new Error('Describe what you want to understand.');
  if(!selection||selectionKey!==requestKey()){await recommend();return;}
  if(!selection.selected)throw new Error('No compatible model for this task and machine. Review setup details.');
  if(!health.models?.some(m=>m.id===selection.selected.id))throw new Error('Download the selected model first.');
  const modelId=selection.selected.id;
  if(!dataset){const result=await api.post('/api/tasks',{request:$('task').value.trim(),modelId,preferences:preferences()});currentTask=result.taskId;taskLoad++;selectActivityTask(currentTask);sample=false;await watchJob(result.jobId);return;}
  if(dataset.kind==='document'){const result=await api.post('/api/tasks',{documentId:dataset.id,request:$('task').value.trim(),modelId,preferences:preferences()});currentTask=result.taskId;taskLoad++;selectActivityTask(currentTask);sample=false;await watchJob(result.jobId);return;}
  const operation=$('operation').value;
  if(!$('group-column').value || (operation!=='count'&&!$('measure-column').value) || (operation==='product_sum'&&!$('measure-column2').value))throw new Error('Choose the measure and group columns before continuing.');
  const result=await api.post('/api/tasks',{request:$('task').value.trim(),datasetId:dataset.id,modelId,preferences:preferences(),measure:{operation,column:$('measure-column').value||undefined,column2:operation==='product_sum'?$('measure-column2').value:undefined},dateColumn:$('date-column').value||null,groupColumn:$('group-column').value,filterColumn:$('filter-column').value||null,negativePolicy:$('negative-policy').value,reuseRecipe:false});
  sample=false;currentTask=result.taskId;taskLoad++;selectActivityTask(currentTask);await watchJob(result.jobId);
}
async function watchJob(id,taskId=currentTask) {
  clearTimeout(timer);activeJob=id;busy=true;updateConnection();renderRuntime();
  const generation=epoch;const panel=$('job-panel');panel.hidden=false;
  const poll=async()=>{
    if(generation!==epoch)return;
    try {
      const job=await api.get(`/api/jobs/${encodeURIComponent(id)}`);if(generation!==epoch)return;
      panel.replaceChildren(el('div',{class:'runtime-row'},el('div',{},el('h2',{},job.stage||'Local job'),el('p',{},`${job.status} · Job ${job.id}`)),el('button',{class:'secondary',disabled:!['queued','running'].includes(job.status),onClick:()=>run(async()=>{await api.post(`/api/jobs/${encodeURIComponent(id)}/cancel`);notify('Cancellation requested. Waiting for the companion to stop safely.');})},'Cancel job')));
      if(job.progress?.total>0)panel.append(el('progress',{max:job.progress.total,value:job.progress.completed,'aria-label':'Job progress'}));
      if(['ready','failed','cancelled','interrupted'].includes(job.status)){
        busy=false;activeJob=null;updateConnection();
        if(job.error)panel.append(el('p',{},job.error));
        if(job.status==='ready') {
          if(job.taskId || taskId)await loadTask(job.taskId||taskId);
          health=await api.get('/api/health');renderRuntime();await refreshSavedCount();
          $('notice').hidden=true;panel.hidden=true;
        }else if(job.kind==='install'){
          renderRuntime();
          panel.append(el('button',{type:'button',class:'secondary',onClick:()=>run(recommend)},'Review setup again'));
          notify(job.error || 'Download stopped. Retry with the same approval, or review setup again for a new allowance.',job.status!=='cancelled');
        }else notify(job.error || `Job ${job.status}. You can retry from your saved task.`,job.status!=='cancelled');
      }else timer=setTimeout(poll,1000);
    }catch(error){busy=false;updateConnection();panel.append(el('p',{},'Connection interrupted. The local job may still be running. Reconnect and check Activity before starting another.'));notify(error.message,true);}
  };
  await poll();
}
async function watchEvaluation(taskId,initialJobId) {
  clearTimeout(timer);busy=true;updateConnection();renderRuntime();
  const generation=epoch;let polling=false;
  const poll=async()=>{
    if(generation!==epoch || polling)return;polling=true;
    try {
      const task=await api.get(`/api/tasks/${encodeURIComponent(taskId)}`);
      const state=await api.get('/api/state');if(generation!==epoch)return;
      const evaluation=task.evaluation;
      const active=state.jobs?.filter(j=>j.taskId===taskId&&['queued','running'].includes(j.status)).at(-1);
      const jobId=active?.id||initialJobId;activeJob=jobId;
      const panel=$('job-panel');panel.hidden=false;
      panel.replaceChildren(el('div',{class:'runtime-row'},el('div',{},el('h2',{},'Evaluating your setup'),el('p',{},`${evaluation?.stage||'Starting'} · ${active?.stage||'Checking measured results'}`)),el('button',{class:'secondary',disabled:!active,onClick:()=>run(async()=>{await api.post(`/api/jobs/${encodeURIComponent(jobId)}/cancel`);notify('Evaluation cancellation requested.');})},'Cancel evaluation')));
      if(evaluation&&['complete','failed','cancelled'].includes(evaluation.stage)){
        busy=false;activeJob=null;updateConnection();renderRuntime();await loadTask(taskId);
        notify(evaluation.stage==='complete'?'Evaluation finished. The measured comparison is below.':evaluation.error||`Evaluation ${evaluation.stage}.`,evaluation.stage!=='complete');
      }else timer=setTimeout(poll,1000);
    }catch(error){busy=false;updateConnection();notify(error.message,true);}finally{polling=false;}
  };
  await poll();
}
async function loadTask(id) {
  if(holdActiveBuild())return;
  const generation=epoch, load=++taskLoad;const task=await api.get(`/api/tasks/${encodeURIComponent(id)}`);if(generation!==epoch||load!==taskLoad)return;
  hideBuild();$('dashboard').replaceChildren();$('dashboard').hidden=true;
  currentTask=task.id;selectActivityTask(currentTask);sample=false;
  hideAgentLoop();
  if(task.toolResult){$('dashboard').hidden=false;$('setup-workbench').hidden=true;$('workspace-heading').hidden=true;$('edit-setup').hidden=false;$('dashboard').replaceChildren(savedToolView(task.toolResult,task.toolRun,api,{onJob:toolJob,onError:message=>notify(message,true),preview:task.toolPreview}));return;}
  if(task.kind==='tool'){const state=await api.get('/api/state');if(generation!==epoch||load!==taskLoad)return;const job=(state.jobs||[]).filter(j=>j.taskId===task.id&&j.kind==='tool-build').at(-1);if(job){showBuild();toolBuild.resume(job,{request:task.request,file:'Previously selected CSV'},{request:task.request,datasetId:task.datasetId,mapping:task.mapping});}else notify('No saved creation job was found. Your existing tools are unchanged.',true);return;}
  if(task.pileResult||task.pileEstimate){const r=task.pileResult??task.pileEstimate,render=r.kind==='pile-estimate'?pileEstimateView:pileResultView;$('dashboard').hidden=false;$('dashboard').replaceChildren(render(r));api.get('/api/photos/'+r.photoId).then(photo=>{if(generation===epoch&&load===taskLoad&&currentTask===task.id)$('dashboard').replaceChildren(render(r,photo.preview));}).catch(()=>{if(generation===epoch&&load===taskLoad&&currentTask===task.id)$('dashboard').append(el('p',{role:'status'},'Image unavailable — boxes not shown. Reopen this saved task to retry; counts above remain saved.'));});return;}
  if(task.visionResult){const r=task.visionResult;$('dashboard').hidden=false;$('dashboard').replaceChildren(el('h2',{id:'dashboard-title'},r.label),el('p',{},r.scope),el('p',{},r.scoreMeaning),el('p',{},'Saved local vision result · '+r.model.selected+' · '+r.model.revision));return;}
  if(task.textResult){renderDocument({...task,documentResult:{...task.textResult,name:'Answer',parts:[],model:task.model}});return;}
  if(task.documentResult){renderDocument(task);return;}
  if(task.dashboard)renderDashboard(task.dashboard,task.evaluation,'',task.fineTune,task.liveReport);else notify(task.error||`Saved task is ${task.status}.`);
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
function renderDashboard(data,evaluation=null,filterValue='',fineTune=null,liveReport=null) {
  const candy=data.source?.measure?.column==='winpercent'&&data.source?.groupColumn==='competitorname';
  if(reportingExperiments&&candy&&!sample)showAgentLoop(currentTask,api,watchJob);else hideAgentLoop();
  const focusResult=$('setup-workbench').contains(document.activeElement);
  $('setup-workbench').hidden=true;$('workspace-heading').hidden=true;$('edit-setup').hidden=false;
  const panel=$('dashboard');
  const reportOpen=Boolean(liveReport)||Boolean(panel.querySelector('[data-workflow=report]')?.open);
  const improveOpen=Boolean(panel.querySelector('[data-workflow=improve]')?.open);
  panel.hidden=false;panel.replaceChildren();
  const tools=el('div',{class:'dashboard-tools'});
  const filter=data.filters?.[0];
  if(filter){const select=el('select',{id:'dashboard-filter','aria-label':`Filter by ${filter.column}`},el('option',{value:''},'All groups'),filter.values.map(v=>el('option',{value:v},v)));select.value=filterValue;
    select.addEventListener('change',()=>run(async()=>{const value=select.value;if(sample){renderDashboard(sampleDashboard(value),null,value);return;}const generation=epoch,load=taskLoad,id=currentTask;select.disabled=true;try {const updated=await api.post(`/api/tasks/${encodeURIComponent(id)}/dashboard`,{filter:value?{column:filter.column,value}:null});if(generation!==epoch||load!==taskLoad||id!==currentTask)return;renderDashboard(updated,evaluation,value,fineTune,liveReport);}finally{if(generation===epoch&&load===taskLoad&&id===currentTask)select.disabled=false;}}));tools.append(el('label',{for:'dashboard-filter'},filter.column),select);}
  panel.append(el('div',{class:'dashboard-heading'},el('div',{},sample?el('span',{class:'badge'},'Fictional data'):null,el('h2',{id:'dashboard-title',tabindex:'-1'},sample?'Sample dashboard':'Understand your data')),tools));
  if(focusResult)$('dashboard-title').focus({preventScroll:true});
  panel.append(el('div',{class:'kpis'},(data.kpis||[]).map(k=>el('div',{class:'kpi'},el('small',{},k.label==='Included rows'?'Entries analyzed':k.label),el('strong',{},number(k.value))))));
  panel.append(statisticalInsightsView(data));
  panel.append(el('div',{class:'charts'},(data.charts||[]).map(chartView)));
  if(!sample&&fineTune)panel.append(el('details',{class:'workflow-disclosure','data-workflow':'training-results'},el('summary',{},'Reporting model · measured tuning'),tuningResultView(fineTune)));
  const source=data.source||{};
  const measure=typeof source.measure==='string'?source.measure:source.measure?`${{sum:'Sum of',mean:'Average of',count:'Count of rows',product_sum:'Sum of'}[source.measure.operation]||source.measure.operation} ${source.measure.operation==='count'?'':source.measure.column||''}${source.measure.column2?' × '+source.measure.column2:''}`:'Measure not reported';
  panel.append(el('details',{class:'source-note'},el('summary',{},'Source and measure'),el('p',{},`${number(source.filteredRows??source.rows)} of ${number(source.rows)} rows · ${measure} · Negative values: ${source.negativePolicy||'as supplied'}. ${sample?'Fictional data included with this preview. No model was run.':`Model: ${data.model?.id||'not reported'} · Configuration: ${data.configuration||'not reported'}.`}`)));
  if(sample)return;
  const followup=el('form',{class:'followup'},el('label',{class:'sr-only',for:'followup'},'Ask a follow-up'),el('input',{id:'followup',required:true,maxlength:2000,placeholder:'What else would you like to understand?'}),el('button',{class:'primary',type:'submit',disabled:busy},'Ask a follow-up →'));
  followup.addEventListener('submit',event=>{event.preventDefault();run(async()=>{const result=await api.post(`/api/tasks/${encodeURIComponent(currentTask)}/followup`,{request:$('followup').value.trim()});currentTask=result.taskId;taskLoad++;selectActivityTask(currentTask);await watchJob(result.jobId);});});panel.append(followup);
  // Historical adapter experiments are opt-in; ordinary CSVs share one workflow.
  if(!reportingExperiments)return;
  const evalPanel=el('section',{class:'evaluation'},el('h3',{},'Reporting evaluation'),el('button',{class:'secondary',disabled:busy,onClick:()=>run(async()=>{const result=await api.post(`/api/tasks/${encodeURIComponent(currentTask)}/evaluate`);await watchEvaluation(currentTask,result.jobId);})},evaluation?'Run evaluation again':'Run reporting experiment'));
  evalPanel.append(el('dl',{},el('dt',{},'Data'),el('dd',{},'Synthetic benchmark'),el('dt',{},'Changes'),el('dd',{},'Prompt only')));
  evalPanel.append(el('details',{},el('summary',{},'Business rules used in this experiment'),el('p',{},'Revenue includes returns and excludes POST/ADJUST entries. Average order value divides net merchandise revenue by distinct order IDs, including return orders. Product rankings use net revenue. Profit needs cost data. Explicit question overrides take precedence. These are authored demo rules.')));
  if(evaluation){
    if(!evaluation.benchmark)evalPanel.append(el('p',{class:'muted'},'Saved results below are from the previous operation-selection check. Run the reporting experiment to measure the new business-rule benchmark.'));
    const score=rows=>{const final=(rows||[]).filter(r=>r.split==='final');return final.length?`${final.filter(r=>r.passed).length} / ${final.length} held-out checks passed`:'Not measured yet';};
    evalPanel.append(el('p',{class:'muted'},`Baseline: ${score(evaluation.baseline)}. Candidate: ${score(evaluation.tuned)}. Selected configuration: ${evaluation.selected||'comparison in progress'}.`),el('details',{},el('summary',{},'View measured evaluation results'),el('pre',{},JSON.stringify(evaluation,null,2))));
    if(evaluation.benchmark){
      const examples=el('details',{},el('summary',{},'Compare answers on unseen questions'));
      for(const row of (evaluation.baseline||[]).filter(r=>r.split==='final')){
        const candidate=(evaluation.tuned||[]).find(r=>r.id===row.id);
        examples.append(el('div',{class:'source-note'},el('h4',{},row.request),el('p',{},`Baseline: ${row.passed?'passed':row.failure}. Candidate: ${candidate?(candidate.passed?'passed':candidate.failure):'pending'}.`),el('p',{},`Expected answer: ${JSON.stringify(row.expectedAnswer)} · Baseline answer: ${JSON.stringify(row.answer)} · Candidate answer: ${candidate?JSON.stringify(candidate.answer):'pending'}`)));
      }
      evalPanel.append(examples);
    }
  }

  const trainingPanel=el('section',{class:'evaluation'},el('h3',{},candy?'Train candy-reporting adapter':'Train reporting adapter'),el('dl',{},el('dt',{},'Data'),el('dd',{},'Synthetic benchmark'),el('dt',{},'Time limit'),el('dd',{},'16 minutes'),el('dt',{},'Requires'),el('dd',{},'MLX model setup')),el('button',{class:'secondary',disabled:busy,onClick:()=>run(async()=>{const result=await api.post(`/api/tasks/${encodeURIComponent(currentTask)}/finetune`,{});await watchJob(result.jobId);})},'Run weight fine-tuning'));
  if(fineTune)trainingPanel.append(el('p',{},`${fineTune.baselineAdapter?'Previous adapter':'Untuned'}: ${fineTune.baseline.score}/${fineTune.total}. Adapter: ${fineTune.adapted.score}/${fineTune.total}. Selected: ${fineTune.selected}. Training and evaluation: ${Math.round(fineTune.elapsedSeconds)} seconds.`),el('p',{class:'muted'},'Experimental reporting adapter; not applied to the CSV dashboard planner.'),el('details',{},el('summary',{},'Weights and measured results'),el('pre',{},JSON.stringify(fineTune,null,2))));
  const reportPanel=el('section',{class:'evaluation'},el('h3',{},candy?'Ask your candy-reporting model':'Ask your reporting model'),el('details',{},el('summary',{},'Supported data and rules'),el('p',{},candy?'FiveThirtyEight · 85 entries including coin comparison items · CC BY 4.0. Win rate measures head-to-head preferences. Sugar and price are relative percentiles, not grams or dollars. Questions can select chocolate or fruity entries; the dashboard filter above does not change this report.':'Whole-file retail reports: revenue, average order value, order count, or top products. No date or country filters. Default columns: InvoiceNo, StockCode, Quantity, UnitPrice. Rows missing these fields are excluded. Retail policy excludes POST, ADJUST, DOT, D, M, C2, BANK CHARGES, AMAZONFEE, B and CRUK. Samples and unrecognized codes remain included.')));
  const reportForm=el('form',{class:'followup'},el('input',{id:'adapter-question',required:true,maxlength:2000,placeholder:candy?'Which chocolate candies are most popular?':'What is our average order value?','aria-label':'Fine-tuned reporting question'}),el('button',{class:'primary',type:'submit',disabled:busy},'Ask model'));
  reportForm.addEventListener('submit',event=>{event.preventDefault();run(async()=>{const result=await api.post(`/api/tasks/${encodeURIComponent(currentTask)}/report`,{request:$('adapter-question').value.trim(),...(candy?{subset:$('candy-subset').value}:{})});await watchJob(result.jobId);});});
  if(candy){const subset=el('select',{id:'candy-subset','aria-label':'Confirmed candy filter'},...['all','chocolate','fruity'].map(value=>el('option',{value},value==='all'?'All entries':value==='chocolate'?'Chocolate only':'Fruity only')));subset.value=liveReport?.confirmedSubset||'all';reportPanel.append(el('label',{for:'candy-subset'},'Include'),subset,el('details',{},el('summary',{},'Selection rules'),el('p',{},'This selector controls the report filter. Natural-language filter recognition is experimental.')));}
  reportPanel.append(reportForm);
  if(candy){
    const prompts=['Which chocolate candies are most popular?','Compare chocolate and non-chocolate average popularity.','Rank the cheapest fruity candies.','How many grams of sugar are in each candy?'];
    reportPanel.append(el('div',{class:'dashboard-tools'},...prompts.map(request=>el('button',{class:'secondary',disabled:busy,onClick:()=>{$('adapter-question').value=request;$('candy-subset').value=request.startsWith('Which chocolate')?'chocolate':request.includes('fruity')?'fruity':'all';reportForm.requestSubmit();}},request))));
    reportPanel.append(el('a',{href:'https://github.com/fivethirtyeight/data/tree/master/candy-power-ranking',target:'_blank',rel:'noopener'},'Dataset source and definitions'));
  }
  if(liveReport)reportPanel.append(el('h4',{},liveReport.request),el('p',{},liveReport.clarification||`${liveReport.plan.metric||liveReport.plan.operation}: ${typeof liveReport.answer==='number'?number(liveReport.answer):liveReport.answer===null?'No matching data':'Top products listed below'}`),el('p',{class:'muted'},candy?`Measure: ${liveReport.plan.measure}. Selection: ${liveReport.plan.subset}. ${liveReport.unit||'Clarification required'}. Source: ${liveReport.sourceRows??data.source.rows} entries. Calculated from the real CSV using the candy model plan.`:`Returns: ${liveReport.plan.returns}. Scope: ${liveReport.plan.scope}. ${liveReport.clarification?'No calculation run.':`${liveReport.includedRows} included rows of ${liveReport.sourceRows}.`} Uses the trained adapter; calculations run locally.`),el('details',{},el('summary',{},'Source, policy and model evidence'),el('pre',{},JSON.stringify(liveReport,null,2))));
  if(candy&&liveReport?.confirmedSubset&&liveReport.modelPlan?.subset!==liveReport.plan.subset)reportPanel.append(el('p',{class:'muted'},`Confirmed filter applied: ${liveReport.plan.subset}. The model originally selected ${liveReport.modelPlan.subset}.`));
  if(Array.isArray(liveReport?.answer)){if(candy)reportPanel.append(chartView({title:liveReport.unit,kind:'bar',points:liveReport.answer}));else reportPanel.append(el('ol',{},...liveReport.answer.map(row=>el('li',{},`${row.product}: ${number(row.revenue)}`))));}
  panel.append(el('details',{class:'workflow-disclosure','data-workflow':'report',open:reportOpen},el('summary',{},candy?'Ask your candy-reporting model':'Ask your reporting model'),reportPanel),el('details',{class:'workflow-disclosure','data-workflow':'improve',open:improveOpen},el('summary',{},'Improve model'),...(candy?[]:[evalPanel]),trainingPanel));
}
async function refreshSavedCount(){const generation=epoch;const state=await api.get('/api/state');if(generation===epoch)$('saved-count').textContent=String(state.tasks?.length||0);return state;}
async function renderSaved() {
  const panel=$('saved-list');panel.replaceChildren(el('p',{class:'empty'},api.connected?'Loading saved tasks…':'Connect your Mac'));
  if(!api.connected)return;const state=await refreshSavedCount();panel.replaceChildren();
  if(!state.tasks?.length)panel.append(el('p',{class:'empty'},'No saved tasks'));
  for(const task of state.tasks||[])panel.append(el('div',{class:'task-row'},el('div',{},el('h3',{},task.request||task.id),el('p',{},`${task.toolResult?'Reusable sales tool':'Saved task'} · ${task.status}`)),el('button',{class:'secondary',onClick:()=>run(async()=>{await loadTask(task.id);view('workspace');if(toolBuild.active)toolBuild.focus();else $('dashboard').scrollIntoView({block:'start'});})},task.toolResult?'Ask this tool':'Open task')));
}
async function renderActivity() { /* Live monitor is owned by the activity observer. */ }
document.querySelectorAll('[data-view]').forEach(button=>button.addEventListener('click',()=>{if(button.dataset.view==='workspace'){newTool();return;}view(button.dataset.view);run(async()=>{if(button.dataset.view==='saved')await renderSaved();if(button.dataset.view==='activity')await renderActivity();});}));
$('connection-link').addEventListener('click',()=>view('connection'));
function holdActiveBuild(){
  if(!toolBuild.active||!busy)return false;
  view('workspace');toolBuild.focus();notify('Wait for creation to finish, or choose Stop and wait for confirmation before opening another task.');return true;
}
document.querySelector('.brand').addEventListener('click',event=>{if(holdActiveBuild())event.preventDefault();});
function newTool() {
  if(holdActiveBuild())return;
  if(busy){notify('Wait for the current task, or stop it in Activity.');return;}
  hideBuild();toolBuilder.resetReview();taskLoad++;currentTask=null;selectActivityTask(null);view('workspace');
  $('dashboard').replaceChildren();$('dashboard').hidden=true;$('setup-workbench').hidden=false;$('workspace-heading').hidden=false;$('edit-setup').hidden=true;
  ($('tool-builder-slot').hidden?$('task'):$('tool-builder-slot').querySelector('input')).focus();
}
$('edit-setup').addEventListener('click',newTool);
for(const id of ['task','model-priority','allow-download','download-budget'])$(id).addEventListener('input',()=>{selection=null;selectionKey='';renderRuntime();updateConnection();});
$('task-form').addEventListener('submit',event=>run(()=>createTask(event)));
$('csv').addEventListener('change',()=>run(importCSV));
$('sample-button').addEventListener('click',()=>{taskLoad++;sample=true;selectActivityTask(null);renderDashboard(sampleDashboard());$('dashboard').scrollIntoView({block:'start',behavior:'smooth'});});
$('pair-form').addEventListener('submit',event=>{event.preventDefault();run(()=>pair($('pair-token').value));});
$('retry-connection').addEventListener('click',()=>run(async()=>{health=await api.get('/api/health');updateConnection();renderRuntime();notify('Your local companion is reachable.');}));
$('disconnect').addEventListener('click',disconnect);
window.addEventListener('pagehide',disconnect);
updateConnection();
if(!api.sameOrigin)view('connection');
// Both hosted and same-origin pages require explicit token pairing.

// Retire only the old appearance preference, preserving all other local state.
try { localStorage.removeItem('local-lab-halloween'); } catch { /* Storage may be unavailable. */ }
delete document.documentElement.dataset.theme;
// Native hosts wait for this event before submitting the in-memory pairing token.
// It fires only after the form's preventDefault handler is installed.
window.dispatchEvent(new window.Event('local-lab-web-ready'));
