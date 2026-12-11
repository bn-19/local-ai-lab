import {element as el,number} from './dashboard.js';
const formats={iso:'YYYY-MM-DD',mdy:'MM/DD/YYYY',dmy:'DD/MM/YYYY',timestamp:'ISO timestamps: use the written date, without timezone conversion'};
const readableColumn=value=>String(value??'').replace(/([a-z0-9])([A-Z])/g,'$1 $2').replace(/[_-]+/g,' ').trim();
export function suggestedTrendLabel({valueMode,amountColumn,quantityColumn,priceColumn},proposal=''){
 const columns=valueMode==='column'?[amountColumn]:valueMode==='product'?[quantityColumn,priceColumn]:[];
 if(!columns.length||columns.some(c=>!readableColumn(c)))return '';
 const label=typeof proposal==='string'?proposal.trim():'';
 const phrase=label&&!columns.some(c=>c.trim().toLowerCase()===label.toLowerCase())?label:columns.map(readableColumn).join(' × ');
 return (phrase[0].toUpperCase()+phrase.slice(1)).slice(0,80);
}
const exactNumber = new Intl.NumberFormat('en-US', {maximumSignificantDigits:21});
export function trendMonthValue(month){
 if(month.value!==null)return exactNumber.format(month.value);
 if(month.datedRows===0)return 'No dated rows';
 if(month.datedRows>0)return 'No usable values';
 return 'Gap'; // Results saved by earlier previews lack datedRows.
}
function optionField(label,values,value='',none='Choose a column') {const input=el('select',{'aria-label':label},el('option',{value:''},none),...values.map(v=>el('option',{value:v.value??v,selected:(v.value??v)===value},v.label??v)));input.value=value||'';return {input,node:el('label',{},label,input)};}
function svg(tag,attrs={},text){const n=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const [k,v]of Object.entries(attrs))n.setAttribute(k,String(v));if(text!==undefined)n.textContent=text;return n;}
const axisNumber=new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:1});
// Round axis steps (1, 2, 2.5, 5 × 10ⁿ) so ticks read as numbers a person would write.
function niceStep(raw){const power=10**Math.floor(Math.log10(raw)),unit=raw/power;return power*(unit<=1?1:unit<=2?2:unit<=2.5?2.5:unit<=5?5:10);}
const maxAxisTicks=8;
function trendAxis(observed) {
 let low=0,high=0;
 for (const {value} of observed) {
  if(!Number.isFinite(value))return null;
  low=Math.min(low,value);high=Math.max(high,value);
 }
 const range=high-low;
 if(!Number.isFinite(range))return null;
 const step=niceStep((range||1)/3);
 if(!Number.isFinite(step)||step<=0)return null;
 const first=Math.floor(low/step),last=Math.max(first+1,Math.ceil(high/step)),intervals=last-first;
 if(!Number.isInteger(intervals)||intervals<1||intervals>=maxAxisTicks)return null;
 // Include the observed extrema even if a rounded bound drifts inward by an ulp.
 const min=Math.min(low,first*step),max=Math.max(high,last*step),span=max-min;
 if(!Number.isFinite(span)||span<=0)return null;
 return {min,max,span,ticks:Array.from({length:intervals+1},(_,i)=>(first+i)*step)};
}
let trendSeq=0;
export function trendChart(months){
 const observed=months.filter(p=>p.value!==null);
 const caption=observed.length!==months.length?'Monthly totals · Gaps indicate missing values':'Monthly totals';
 const figure=el('figure',{class:'trend-chart'},el('figcaption',{},caption));
 if(!observed.length)return figure;
 const axis=trendAxis(observed);
 if(!axis){figure.append(el('p',{},'Values exceed the chart range. Use the exact monthly table.'));return figure;}
 const {min,max,span,ticks}=axis;
 const width=680,height=250,left=56,right=70,top=22,bottom=40;
 const x=i=>left+(width-left-right)*(months.length===1?.5:i/(months.length-1)),y=v=>top+(max-v)/span*(height-top-bottom),base=y(Math.max(min,0));
 const image=svg('svg',{viewBox:`0 0 ${width} ${height}`,role:'img','aria-label':'Monthly total chart. Missing months break the line; exact values follow in the table.'});
 const id=`trend-fill-${++trendSeq}`,gradient=svg('linearGradient',{id,x1:0,y1:0,x2:0,y2:1}),defs=svg('defs');
 gradient.append(svg('stop',{offset:'0%',class:'chart-fill-top'}),svg('stop',{offset:'100%',class:'chart-fill-bottom'}));defs.append(gradient);image.append(defs);
 ticks.forEach((value,i)=>{const yy=y(value);image.append(svg('line',{x1:left,y1:yy,x2:width-right,y2:yy,class:value===0||i===0?'chart-grid chart-baseline':'chart-grid'}),svg('text',{x:left-12,y:yy+4,'text-anchor':'end',class:'chart-axis'},axisNumber.format(value)));});
 const half=(width-left-right)/Math.max(1,months.length-1)/2;
 let segment=[];const flush=()=>{if(segment.length>1){const d=segment.map(([a,b],i)=>(i?'L':'M')+a+','+b).join(' ');image.append(svg('path',{d:`${d} L${segment.at(-1)[0]},${base} L${segment[0][0]},${base} Z`,class:'trend-area',style:`fill:url(#${id})`}),svg('path',{d,class:'trend-line','data-segment':'observed'}));}segment=[];};
 const tickEvery=Math.max(1,Math.ceil((months.length-1)/5));
 const crossesYears=months[0].month.slice(0,4)!==months.at(-1).month.slice(0,4);
 const monthLabel=new Intl.DateTimeFormat('en-US',{month:'short',...(crossesYears&&{year:'2-digit'}),timeZone:'UTC'});
 const points=[];
 months.forEach((p,i)=>{if(p.value===null){flush();image.append(svg('rect',{x:x(i)-half*.8,y:top,width:half*1.6,height:base-top,class:'trend-gap-band'}),svg('text',{x:x(i),y:base-8,'text-anchor':'middle',class:'trend-gap'},'gap'));}else{segment.push([x(i),y(p.value)]);points.push([x(i),y(p.value),p.value]);}if(i===0 || i===months.length-1 || (i%tickEvery===0 && months.length-1-i>=Math.ceil(tickEvery/2))){
  const date=new Date(p.month+'-01T00:00:00Z');
  image.append(svg('text',{x:x(i),y:height-12,'text-anchor':'middle',class:'chart-axis'},Number.isNaN(date.valueOf())?p.month:monthLabel.format(date)));
 }});flush();
 // Every observed month keeps a dot so isolated months between gaps stay visible; the latest leads.
 points.forEach(([cx,cy],i)=>{const last=i===points.length-1;image.append(svg('circle',{cx,cy,r:last?4:2.5,class:last?'trend-point trend-point--last':'trend-point'}));});
 const [lx,ly,lv]=points.at(-1);image.append(svg('text',{x:lx+12,y:ly+4,class:'chart-value'},axisNumber.format(lv)));
 figure.append(image);return figure;
}
function rowAccounting(result) {
  const {definition, counts} = result;
  const details = el('details', {}, el('summary', {}, 'Definition and excluded rows'));
  if (counts) {
    const labels = {
      blankDate:'Missing date', invalidDate:'Unreadable date', outsideRange:'Outside the date range',
      excludedCode:(definition.excludedCodes || []).join(', ') + ' in ' + definition.categoryColumn,
      invalidNumber:'Missing or invalid amount', negativeAmount:'Negative amount'
    };
    const reasons = Object.entries(labels).filter(([key]) => counts[key] > 0);
    details.append(el('p', {}, number(counts.included) + ' of ' + number(counts.sourceRows) + ' rows included.'));
    if (reasons.length) {
      details.append(el('table', {}, el('caption', {}, 'Excluded rows'),
        el('thead', {}, el('tr', {}, el('th', {scope:'col'}, 'Reason'), el('th', {scope:'col'}, 'Rows'))),
        el('tbody', {}, ...reasons.map(([key,label]) => el('tr', {},
          el('th', {scope:'row'}, label), el('td', {}, number(counts[key])))))));
    }
  }
  details.append(el('details', {}, el('summary', {}, 'Calculation rules'),
    el('pre', {}, JSON.stringify({definition,counts,datePolicy:result.datePolicy,numericMethod:result.numericMethod},null,2))));
  return details;
}
function reportPeriod({start,end}) {
 if (!start || !end) return '';
 const first=new Date(start+'T00:00:00Z');
 const last=new Date(Date.parse(end+'T00:00:00Z')-86400000);
 if (!Number.isFinite(first.valueOf()) || !Number.isFinite(last.valueOf()) || first>last) return '';
 return new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'}).formatRange(first,last);
}
const monthFormat=new Intl.DateTimeFormat('en-US',{month:'short',year:'numeric',timeZone:'UTC'});
const monthName=month=>{const date=new Date(month+'-01T00:00:00Z');return Number.isNaN(date.valueOf())?month:monthFormat.format(date);};
export function trendResultView(task,{onEdit}={}){
 const r=task.trendResult, period=reportPeriod(r.definition);
 const table=el('table',{},el('caption',{},'Exact monthly values'),
  el('thead',{},el('tr',{},...['Month','Total','Change from previous month'].map(t=>el('th',{scope:'col'},t)))),
  el('tbody',{},...r.months.map((m,i)=>{
   const c=r.comparisons[i-1];
   return el('tr',{},el('th',{scope:'row'},monthName(m.month)+(m.partial?' (partial)':'')),
    el('td',{},trendMonthValue(m)),el('td',{},!c?'First month':c.change===null?'No comparison across gap':
     `${c.change>=0?'+':''}${exactNumber.format(c.change)}${c.percent===null?' (percentage not defined)':` (${c.percent>=0?'+':''}${number(c.percent)}%)`}`));
  })));
 const metric=Number.isFinite(r.total)?el('div',{class:'report-total'},
  el('span',{},'Total for period'),el('strong',{},exactNumber.format(r.total)),
  Number.isFinite(r.counts?.included)?el('small',{},number(r.counts.included)+' rows included'):null):null;
 const source=el('div',{class:'report-source'},el('span',{},r.datasetName),period?el('span',{},period):null);
 return el('section',{class:'trend-result'},
  el('header',{class:'report-header'},el('div',{},el('h1',{},r.definition.metricLabel+' by month'),source)),
  task.error?el('p',{role:'status'},'The latest attempt failed. This is the previous saved result. '+task.error):null,
  r.reusedToolId?el('p',{class:'heading-note'},'Used your saved setup. No model was run.'):null,
  r.backgroundPlanJobId?el('p',{class:'heading-note'},'Calculated from the monthly sum you confirmed.'):null,
  el('div',{class:'report-overview'},metric,trendChart(r.months)),
  el('div',{class:'trend-table'},table),
  onEdit?el('button',{type:'button',class:'secondary',onClick:onEdit},'Edit definition'):null,
  rowAccounting(r),
  r.explanation?.length?el('details',{class:'trend-explanation'},el('summary',{},'Report notes'),
   ...r.explanation.map(text=>el('p',{},text))):null,
  el('details',{},el('summary',{},'Run details'),el('pre',{},JSON.stringify({definitionSource:r.definitionSource,
   model:r.model,modelMs:r.modelMs,calculationMs:r.calculationMs,sourceSHA256:r.sourceSHA256,jobId:r.jobId},null,2))));
}
export { recentWorkView as recentReportsView } from './recent-work.js';

// card: the engine runs inside a chat card or a model page (redesign phase 4)
// instead of a page of its own: headings drop a level, there is no import
// form, and results render through renderResult (a result card) with
// Save as a model, Download CSV and Open full report.
export function trendWorkspace(api,{onTask=()=>{},onSaved=()=>{},card=false,renderResult=null,onOpenReport=null}={}){
 const H=card?'h2':'h1';
 let planJobId=null, finishDraft=null, backgroundTimer=null, resumeBackground=null;
 let dataset=null,task=null,jobId=null,timer=null,generation=0,busy=false,stopRequested=false,connected=false,creationUnknown=false,lockedFields=null,approvalPanel=null,reuseTool=null;
 const panel=el('section',{class:'trend-workspace'}),surface=el('div'),feedback=el('p',{role:'status','aria-live':'polite'}),stop=el('button',{type:'button',class:'secondary',hidden:true},'Stop');
 const file=el('input',{type:'file',accept:'.csv,text/csv','aria-label':'Trend CSV'}),question=el('textarea',{'aria-label':'Trend question',rows:2,maxlength:2000,required:true,placeholder:'Example: How many support tickets did we resolve each month?'}),start=el('button',{type:'submit',class:'primary'},'Review monthly trend'),filename=el('p',{},'Processed on this Mac · Excluded from training');
 const statusBar=el('div',{class:'trend-status'},feedback,stop);
 const drop=el('div',{class:'trend-drop'},
  el('div',{},el('strong',{},'Source CSV'),filename),
  el('label',{class:'file-choice'},'Choose CSV',file));
 const form=el('form',{class:'trend-import'},drop,
  el('label',{},'What do you want to understand?',question),start);
 const another=el('button',{type:'button',class:'text-button',hidden:true},'Start another CSV trend');
 function restoreStatus(){panel.insertBefore(statusBar,another);}
 function initial(){
  restoreStatus();
  if(card){surface.replaceChildren(el('p',{class:'trend-card-intro'},'Checking this Mac for the monthly report…'));return;}
  surface.replaceChildren(el('header',{class:'trend-heading'},el('h1',{},'Monthly CSV report'),
   el('p',{},'Choose a CSV with dates and values to total.')),form);
 }
 panel.append(surface,statusBar,another);initial();
 function clearSource() {
  generation++; clearTimeout(timer); clearApproval();
  task=dataset=reuseTool=lockedFields=jobId=planJobId=finishDraft=null;
  creationUnknown=stopRequested=false;
  file.value=''; question.value=''; filename.textContent='Processed on this Mac · Excluded from training';
  initial(); feedback.textContent=''; lock(false);
 }
 another.addEventListener('click',()=>{if(!busy&&!planJobId)clearSource();});
 function beginReport() {
  if (!busy && !planJobId && (surface.querySelector('.trend-result') || (reuseTool && !dataset && !task))) clearSource();
 }
 function lock(value){busy=value;if(lockedFields)lockedFields.disabled=value;another.hidden=card||value||Boolean(planJobId)||(!task&&!creationUnknown&&!reuseTool);file.disabled=value||!connected;question.disabled=value;start.disabled=value||!connected||!dataset||question.value.trim().length<3||creationUnknown;stop.hidden=!value&&!planJobId;stop.disabled=false;}
 function clearApproval(){approvalPanel?.remove();approvalPanel=null;}
 question.addEventListener('input',()=>{clearApproval();if(!busy)lock(false);});
 async function upload(picked){if(busy)return;clearApproval();dataset=null;filename.textContent='No CSV loaded.';lock(false);if(!connected)throw Error('Connect your Mac first');if(!picked||!/\.csv$/i.test(picked.name))throw Error('Choose one CSV file');lock(true);feedback.textContent='Reading your CSV on this Mac…';try{dataset=await api.upload(picked,{trend:true});if(!dataset.columns)throw Error('This flow needs a CSV');filename.textContent=`${dataset.name} · ${number(dataset.rows)} rows`;feedback.textContent='';}finally{lock(false);}}
 function acceptDrop(zone, pick) {
  zone.addEventListener('dragover',event=>event.preventDefault());
  zone.addEventListener('drop',event=>{
   event.preventDefault();
   if(busy)return;
   if(event.dataTransfer.files.length!==1){feedback.textContent='Choose one CSV at a time.';return;}
   pick(event.dataTransfer.files[0]);
  });
 }
 const importFile=picked=>void upload(picked).catch(e=>feedback.textContent=e.message);
 file.addEventListener('change',()=>importFile(file.files?.[0]));
 acceptDrop(drop,importFile);
 async function create(allowSetup) {
  if (busy || !dataset || creationUnknown) return;
  clearApproval(); lock(true); stopRequested=false; jobId=null;
  feedback.textContent='Saving your request on this Mac…';
  try {
   const request=question.value.trim();
   const made=await api.post('/api/trends',{datasetId:dataset.id,request,allowSetup});
   jobId=made.jobId; task={id:made.taskId,request,trendDraft:made.draft}; onTask(task.id);
   if (stopRequested) await api.post(`/api/jobs/${jobId}/cancel`);
   else if (made.draft) openDraft(jobId);
   await poll(++generation);
  } catch (error) {
   creationUnknown=!jobId;
   feedback.textContent=creationUnknown?'Could not confirm creation. Check Other saved work in Models before starting another request. '+error.message:error.message;
   lock(false);
  }
 }
 function openDraft(planner,definition=null) {
  planJobId=planner;
  lock(false);
  review(definition,planJobId);
 }
 async function startReview() {
   if (busy || !dataset || creationUnknown || question.value.trim().length < 3) return;
   stopRequested = false;
   lock(true);
   try {
     const setup = await api.get('/api/trends/setup');
     if (stopRequested) {
       feedback.textContent = 'Setup stopped. No task was created.';
       return;
     }
     if (!setup.compatible || setup.error)
       throw Error(
         setup.error || 'This local recipe requires an Apple Silicon Mac with at least 16 GB memory',
       );
     if (setup.runtimeReady && setup.modelCached) {
       lock(false);
       await create(false);
       return;
     }
     clearApproval();
     const approvalKey = JSON.stringify([dataset.id, question.value.trim()]);
     const approve = el(
       'button',
       { type: 'button', class: 'primary' },
       'Approve downloads and continue',
     );
     approve.addEventListener('click', () => {
       if (busy || approvalKey !== JSON.stringify([dataset?.id, question.value.trim()])) return;
       approve.disabled = true;
       void create(true);
     });
     approvalPanel = el(
       'section',
       { class: 'tool-approval' },
       el(card ? 'h3' : 'h2', {}, 'Local setup needed'),
       el(
         'p',
         {},
         `${setup.modelCached ? 'Model already present.' : `Model: about ${number(setup.model.downloadGB)} GB.`} ${setup.runtimeReady ? 'Local engine already ready.' : `Local engine components: about ${Math.ceil(setup.setupDownloadBytes / 1e6)} MB.`} No training is performed.`,
       ),
       el('p', {}, 'You can calculate a monthly sum from your confirmed columns while the model downloads.'),
       approve,
     );
     surface.append(approvalPanel);
     feedback.textContent = 'Review the download requirements before continuing.';
   } catch (error) {
     feedback.textContent = error.message;
   } finally {
     if (!jobId) lock(false);
   }
 }
 form.addEventListener('submit', (e) => {
   e.preventDefault();
   void startReview();
 });
 function startMonthly(source, request, files) {
   if (!connected) throw Error('Connect your Mac first.');
   if (busy || planJobId) throw Error('Finish or stop the current monthly report first.');
   generation++;
   clearTimeout(timer);
   clearApproval();
   task = reuseTool = lockedFields = jobId = null;
   creationUnknown = false;
   dataset = source;
   question.value = request;
   file.files = files;
   filename.textContent = source.name + ' · ' + number(source.rows) + ' rows';
   initial();
   feedback.textContent = '';
   lock(false);
   void startReview();
 }
 stop.addEventListener('click',async()=>{
  if (!busy && !planJobId) return;
  stopRequested=true;lock(true);stop.disabled=true;
  feedback.textContent='Stopping safely. Waiting for the local worker…';
  const activeId=jobId??planJobId;
  if (activeId) try {await api.post(`/api/jobs/${activeId}/cancel`);}
  catch {feedback.textContent='Stop could not be confirmed. Check Activity before retrying.';stop.disabled=false;}
 });
 async function poll(g,firstCheck=true) {
  clearTimeout(timer);
  try {
   const job = await api.get(`/api/jobs/${jobId}`);
   if (g !== generation) return;
   let stage=job.status==='queued'?'Waiting for this Mac. Your request is saved.':job.stage||'Working on this Mac';
   if (job.kind==='trend-calculate' && job.status==='queued' && job.payload?.confirmedOperation) {
    stage='Columns confirmed. Calculating your monthly totals…';
   } else if (job.kind==='trend-calculate' && job.status==='queued' && job.payload?.fromCsv) {
    const planner=job.waitingFor;
    stage='Columns confirmed. '+(['queued','running'].includes(planner?.status)?planner.stage:'Preparing your report…');
   }
   feedback.textContent=stopRequested?'Stopping safely…':stage;
   if (!['ready','failed','cancelled','interrupted'].includes(job.status)) {
    timer=setTimeout(()=>void poll(g,false),firstCheck&&job.kind==='trend-calculate'?150:600);
    return;
   }
   const saved=await api.get(`/api/tasks/${task.id}`);
   if (g !== generation) return;
   task=saved; planJobId=null;
   lock(false);
   if (job.status==='ready') {
    if (job.kind==='trend-plan' && finishDraft) {
     finishDraft(task.trendReview);
     feedback.textContent='The local question check is complete.';
    } else if (job.kind==='trend-plan') {
     review(); feedback.textContent='Awaiting confirmation.';
    } else {
     showResult(); feedback.textContent='Saved result ready.';
    }
   } else {
    feedback.textContent=(job.error||`This run ${job.status}.`)+(task.trendResult?' Your previous result is preserved.':'');
    if (task.trendResult) showResult();
    else if (job.payload?.confirmedOperation==='monthly-sum' && task.trendDraft) {
     review(job.payload.definition,job.payload.reviewJobId);
     if (task.trendReview) finishDraft(task.trendReview);
    }
    else if (task.trendReview) review(job.payload?.definition);
    else if (finishDraft) finishDraft(null);
   }
   // A slow or unavailable sidebar count must not hide a completed report.
   void Promise.resolve().then(onSaved).catch(() => {});
  } catch (error) {
   if (g !== generation) return;
   planJobId=null; lock(false);
   feedback.textContent = 'Connection interrupted. The task may still be running. Open it from Other saved work in Models or check Activity before retrying. ' + error.message;
  }
 }
 function review(existing=task.trendResult?.definition,draftJobId=null){
 const r=draftJobId?task.trendDraft:task.trendReview,p=r.plan,names=r.dataset.columns.map(c=>c.name),d=existing||{},field=(label,value,none)=>optionField(label,names,value,none);
 const date=field('Date column',existing?d.dateColumn:p.dateColumn),format=optionField('Date format',Object.entries(formats).map(([value,label])=>({value,label})),d.dateFormat??r.dateHints?.dateFormat,'Confirm the date format'),mode=optionField('Calculation',[{value:'column',label:'Sum one column'},{value:'product',label:'Quantity × price'}],d.valueMode??p.valueMode,'Choose the calculation'),amount=field('Value column',existing?d.amountColumn:p.amountColumn),qty=field('Quantity column',existing?d.quantityColumn:p.quantityColumn),price=field('Unit price column',existing?d.priceColumn:p.priceColumn),category=field('Column containing exclusion codes',existing?d.categoryColumn:p.categoryColumn,'No code exclusions');
 const from=el('input',{type:'date',required:true,'aria-label':'Start date (included)',value:d.start??r.dateHints?.start??''}),to=el('input',{type:'date',required:true,'aria-label':'End date (not included)',value:d.end??r.dateHints?.end??''}),label=el('input',{required:true,maxlength:80,'aria-label':'Measure name',value:d.metricLabel??suggestedTrendLabel(p,p.metricLabel)}),codes=el('textarea',{'aria-label':'Exclude these codes',rows:2,placeholder:'Optional: one exact value per line'},(d.excludedCodes||[]).join('\n')),refunds=optionField('Negative values',[{value:'include',label:'Include them'},{value:'exclude',label:'Leave them out'}],d.refunds??'include'),confirm=el('input',{type:'checkbox',required:true,'aria-label':'I confirm this monthly definition'}),calculate=el('button',{type:'submit',class:'primary'},'Calculate monthly totals'),error=el('p',{role:'status'});
 const hint=el('p',{class:'field-help'},r.dateHints?.note??'');
 const direct=draftJobId && r.confirmedOperation==='monthly-sum';
 const H2=card?'h3':'h2';
 const dates=el('section',{class:'review-group'},el(H2,{},'Dates'),
  el('div',{class:'trend-fields'},date.node,format.node,el('label',{},'Start date (included)',from),el('label',{},'End date (not included)',to)),hint);
 const measure=el('section',{class:'review-group'},el(H2,{},'Measure'),
  el('div',{class:'trend-fields'},el('label',{},'Measure name',label),mode.node,amount.node,qty.node,price.node,refunds.node));
 const exclusions=el('details',{class:'review-exclusions'},el('summary',{},'Exclude rows by a code (optional)'),category.node,el('label',{},'Exclude these codes',codes));
 const fields=el('fieldset',{},el('div',{class:'review-groups'},dates,measure),exclusions,
  el('div',{class:'review-submit'},el('label',{class:'trend-confirm'},confirm,direct?'Calculate a monthly sum using these columns, dates, and row rules.':'I confirm this measure, date range, and which rows to include.'),calculate),
  error);
 const assistance=el('div',{class:'review-assistance'},direct?'Confirm the monthly sum below to see it now. The model reviews your original question separately.':draftJobId?'The local model will check whether your question can be answered with monthly totals.':'');
 const reviewed=el('form',{class:'trend-review'},
  el('header',{class:'trend-heading'},el(H,{},'Review columns'),el('p',{},task.request),el('p',{class:'review-file'},r.dataset.name)),
  assistance,statusBar,fields);
 measure.append(el('p',{class:'field-help'},'Blank or unreadable values are excluded.'));
 lockedFields=fields;
 finishDraft=draftJobId?modelReview=>{
  if (!modelReview || modelReview.plan.intent!=='monthly_total') {
   calculate.disabled=!direct;
   assistance.textContent=direct
    ? (modelReview?'The model needs clarification about your question. You can still choose to calculate the monthly sum shown here.':'The model check stopped. You can still calculate the monthly sum shown here.')
    : (modelReview?'This question needs clarification. Start a new monthly-total question.':'Setup stopped before the question could be checked. Start another CSV trend to retry.');
   return;
  }
  const use=el('button',{type:'button',class:'secondary',onClick:()=>review(null)},'Use model suggestions');
  assistance.replaceChildren(el('p',{},'Your selections are ready to confirm. You can also load the model’s suggestions.'),use);
 }:null;
 const measureSelection=()=>({valueMode:mode.input.value,amountColumn:amount.input.value,quantityColumn:qty.input.value,priceColumn:price.input.value});
 const originalMeasure=JSON.stringify(measureSelection());
 let labelEdited=false;
 label.addEventListener('input',()=>{labelEdited=true;});
 const refreshLabel=()=>{
  if(labelEdited)return;
  const current=measureSelection();
  label.value=suggestedTrendLabel(current,JSON.stringify(current)===originalMeasure?(d.metricLabel??p.metricLabel):null);
 };
 for(const field of [mode,amount,qty,price])field.input.addEventListener('change',refreshLabel);
 for(const field of [date,format,mode])field.input.required=true;
 const visibility=()=>{
  amount.input.required=!(amount.node.hidden=mode.input.value!=='column');
  qty.input.required=price.input.required=!(qty.node.hidden=price.node.hidden=mode.input.value!=='product');
 };
 mode.input.addEventListener('change',visibility); visibility();
 let dateChange=0;
 date.input.addEventListener('change',async()=>{
  const version=++dateChange, column=date.input.value;
  format.input.value=from.value=to.value=''; hint.textContent='';
  if (!column) return;
  try {
   const hints=column===p.dateColumn?r.dateHints:await api.post(`/api/trends/${task.id}/date-hints`,{column});
   if (!hints || version!==dateChange || fields.disabled || confirm.checked) return;
   if (!format.input.value) format.input.value=hints.dateFormat??'';
   if (!from.value) from.value=hints.start??'';
   if (!to.value) to.value=hints.end??'';
   hint.textContent=hints.note;
  } catch {
   if (version===dateChange) hint.textContent='Enter the date format and range for this column.';
  }
 });
 for (const input of [format.input,from,to]) input.addEventListener('input',()=>{dateChange++;});
 const invalidate=e=>{if(e.target!==confirm)confirm.checked=false;};
 reviewed.addEventListener('input',invalidate); reviewed.addEventListener('change',invalidate);
 if(p.intent==='monthly_total'&&(!p.dateColumn||!suggestedTrendLabel(p)))error.textContent=draftJobId?'Choose the columns for your monthly total.':'Choose any columns Local Lab could not identify from your question.';
 if(p.intent!=='monthly_total'){calculate.disabled=true;error.textContent='This request needs clarification. This flow supports monthly sums and their changes, not causes, averages or forecasts. Start a new monthly-total question.';}
 reviewed.addEventListener('submit',async e=>{
  e.preventDefault();
  if (busy || calculate.disabled || p.intent!=='monthly_total') return;
  if (!confirm.checked) {error.textContent='Confirm the definition before calculating.';return;}
  const product=mode.input.value==='product';
  const definition={dateColumn:date.input.value,dateFormat:format.input.value,start:from.value,end:to.value,
   valueMode:mode.input.value,amountColumn:product?null:amount.input.value,quantityColumn:product?qty.input.value:null,
   priceColumn:product?price.input.value:null,categoryColumn:category.input.value||null,
   excludedCodes:codes.value.split('\n').map(x=>x.trim()).filter(Boolean),refunds:refunds.input.value,metricLabel:label.value.trim()};
  const g=++generation; clearTimeout(timer);
  jobId=null; stopRequested=false; lock(true); error.textContent='';
  try {
   const made=await api.post(`/api/trends/${task.id}/calculate`,{reviewJobId:draftJobId??r.jobId,definition,confirm:true,...(draftJobId&&{fromCsv:true}),...(direct&&{confirmedOperation:'monthly-sum'})});
   if (g!==generation) return;
   jobId=made.jobId; planJobId=null;
   if (stopRequested) await api.post(`/api/jobs/${jobId}/cancel`);
   await poll(g);
  } catch (err) {
   if (g!==generation) return;
   error.textContent=err.message; lock(false);
   if (planJobId) {jobId=planJobId;void poll(g);}
  }
 });
 surface.replaceChildren(reviewed);
 }

 function showResult(savedTools=[]){
  restoreStatus();
  finishDraft=lockedFields=null;
  if(card&&renderResult)return showCard(savedTools);
  const background=task.trendResult.backgroundPlanJobId;
  const result=trendResultView(task,{onEdit:background?()=>review(task.trendResult.definition,background):task.trendReview?()=>review():undefined});
  surface.replaceChildren(result);
  if (background) showModelStatus(result,background);
  const header=result.querySelector('.report-header');
  const usedId=task.trendResult.reusedToolId || task.trendReuse?.toolId;
  if(usedId){
   const tool=savedTools.find(t=>t.id===usedId) || (reuseTool?.id===usedId ? reuseTool : null);
   if(tool)header.append(el('div',{class:'report-actions'},el('button',
    {type:'button',class:'primary',onClick:()=>openTool(tool)},'Use with a new CSV')));
   return;
  }
  if(!task.trendReview && !background)return;
  const matching=savedTools.filter(tool=>tool.sourceTaskId===task.id&&tool.sourceResultJobId===task.trendResult.jobId);
  const defaultRange=matching.length===1?matching[0].rangeMode:'file';
  const sourceTask=task,range=optionField('Dates when you run it again',[
    {value:'file',label:'Use the dates in the new CSV'},
    {value:'fixed',label:'Keep this result’s date range'}
  ],defaultRange);
  const status=el('p',{role:'status'}),saveButton=el('button',{type:'button',class:'primary'});
  const options=el('details',{class:'reuse-options'},el('summary',{},'Reuse settings'),range.node);
  const actions=el('div',{class:'report-actions'},saveButton,options,status);
  const selectedTool=()=>matching.find(tool=>tool.rangeMode===range.input.value);
  function updateAction(){saveButton.textContent=selectedTool()?'Use with a new CSV':'Save as reusable tool';}
  updateAction();
  range.input.addEventListener('change',()=>{status.textContent='';updateAction();});
  saveButton.addEventListener('click',async()=>{
    const existing=selectedTool();
    if(existing){openTool(existing);return;}
    saveButton.disabled=range.input.disabled=true;
    let tool;
    try{tool=await api.post(`/api/trends/${sourceTask.id}/save-tool`,{resultJobId:sourceTask.trendResult.jobId,rangeMode:range.input.value});}
    catch(error){status.textContent=error.message;saveButton.disabled=range.input.disabled=false;return;}
    matching.push(tool);
    options.open=false; status.textContent='Tool saved on this Mac.';
    saveButton.disabled=range.input.disabled=false;updateAction();
    try{await onSaved();}catch{/* the tool was saved; the sidebar can refresh later */}
  });
  header.append(actions);
 }
 // The result as a card: Save as a model (save-tool), Download CSV and Open full report.
 function showCard(savedTools){
  const background=task.trendResult.backgroundPlanJobId;
  const sourceTask=task;
  const usedId=task.trendResult.reusedToolId || task.trendReuse?.toolId;
  const usedTool=usedId?(savedTools.find(t=>t.id===usedId) || (reuseTool?.id===usedId ? reuseTool : null)):null;
  const canSave=!usedId && Boolean(task.trendReview || background);
  const matching=savedTools.filter(tool=>tool.sourceTaskId===task.id&&tool.sourceResultJobId===task.trendResult.jobId);
  const range=optionField('Dates when you run it again',[
    {value:'file',label:'Use the dates in the new CSV'},
    {value:'fixed',label:'Keep this result’s date range'}
  ],matching.length===1?matching[0].rangeMode:'file');
  const selectedTool=()=>matching.find(tool=>tool.rangeMode===range.input.value);
  const options=canSave?el('details',{class:'reuse-options'},el('summary',{},'Reuse settings'),range.node):null;
  const label=()=>selectedTool()?'Saved as a model':'Save as a model';
  const actions=[
    ...(canSave?[{id:'save-model',label:label(),primary:true,run:async(button,view)=>{
      if(selectedTool()){view.setStatus('Already saved. Find it in Models.');return;}
      button.disabled=range.input.disabled=true;view.setStatus('Saving on this Mac…');
      let tool;
      try{tool=await api.post(`/api/trends/${sourceTask.id}/save-tool`,{resultJobId:sourceTask.trendResult.jobId,rangeMode:range.input.value});}
      catch(error){view.setStatus(error.message);button.disabled=range.input.disabled=false;return;}
      matching.push(tool);if(options)options.open=false;
      button.textContent=label();range.input.disabled=false;
      view.setStatus('Saved as a model. It is in Models, ready for the next export.');
      try{await onSaved(tool);}catch{/* saved; the sidebar refreshes on the next poll */}
    }}]:[]),
    ...(usedTool?[{id:'run-again',label:'Run on a new file',primary:true,run:()=>{openTool(usedTool);focusHeading();}}]:[]),
    {id:'download-csv',label:'Download CSV',run:(button,view)=>{view.setStatus(view.download()?'Downloaded the monthly values as CSV.':'Downloading is not available here. Open the full report to copy the table.');}},
    ...(onOpenReport?[{id:'open-report',label:'Open full report',run:()=>onOpenReport(sourceTask)}]:[]),
    ...(task.trendReview&&!background&&!usedId?[{id:'edit-definition',label:'Edit definition',run:()=>{review();focusHeading();}}]:background?[{id:'edit-definition',label:'Edit definition',run:()=>{review(task.trendResult.definition,background);focusHeading();}}]:[]),
  ];
  if(options)range.input.addEventListener('change',()=>{const save=surface.querySelector('[data-action=save-model]');if(save)save.textContent=label();});
  const view=renderResult(task,{actions});
  if(options)view.element.querySelector('.result-card-actions')?.after(options);
  if(task.error)view.element.prepend(el('p',{role:'status'},'The latest attempt failed. This is the previous saved result. '+task.error));
  surface.replaceChildren(view.element);
  if(background)showModelStatus(view.element,background);
 }
 // The result card is replaced by a form: keyboard focus moves to its heading.
 function focusHeading(){
  const heading=surface.querySelector('.trend-heading h1, .trend-heading h2, .trend-heading h3');
  if(!heading)return;
  heading.setAttribute('tabindex','-1');heading.focus?.({preventScroll:false});
 }
 function showModelStatus(result,plannerId) {
  clearTimeout(backgroundTimer);
  const version=generation;
  const message=el('span',{},'Checking background model setup…');
  const stopSetup=el('button',{type:'button',class:'text-button',hidden:true},'Stop model setup');
  const status=el('div',{class:'review-assistance'},message,stopSetup);
  const anchor=result.querySelector('.heading-note')||result.querySelector('.result-card-summary');
  if(anchor)anchor.after(status);else result.append(status);
  // Detached (the chat moved on): stop polling; resume() restarts it when
  // the card is shown again.
  const visible=()=>version===generation && result.parentNode===surface && panel.isConnected;
  let stoppingSetup=false;
  stopSetup.addEventListener('click',async()=>{
   stoppingSetup=true;stopSetup.disabled=true;message.textContent='Stopping background model setup…';
   try { await api.post(`/api/jobs/${plannerId}/cancel`); }
   catch { stoppingSetup=false;stopSetup.disabled=false;message.textContent='The stop request could not be confirmed. Check Activity.'; }
  });
  const parked=()=>version===generation && result.parentNode===surface && !panel.isConnected;
  async function refresh(){
   if(!visible()){if(parked())resumeBackground=refresh;return;}
   try{
    const job=await api.get(`/api/jobs/${plannerId}`);
    if(!visible()){if(parked())resumeBackground=refresh;return;}
    const active=['queued','running'].includes(job.status);
    stopSetup.hidden=!active;
    if(active){
     if(!stoppingSetup)message.textContent='Background model setup · '+(job.stage||job.status);
     backgroundTimer=setTimeout(()=>void refresh(),1000);
     resumeBackground=null;
    }else if(job.status==='ready'){
     message.textContent=job.result?.plan?.intent==='clarify'?'The model needs clarification about the original question. Your confirmed monthly totals are saved.':'Background model setup is complete.';
    }else{
     message.textContent=`Background model check ${job.status}. Your report is saved.`+(job.error?' '+job.error:'');
    }
   }catch{
    if(visible()){stopSetup.hidden=true;message.textContent='Background model status is unavailable. Your report is saved.';}
   }
  }
  void refresh();
 }
 function openTool(tool){
  if(busy||planJobId)throw Error('Finish or stop the current trend first.');
  if(!connected)throw Error('Connect your Mac first.');
  restoreStatus();
  generation++;clearTimeout(timer);clearApproval();task=dataset=null;jobId=null;creationUnknown=false;reuseTool=tool;
  const picked=el('input',{type:'file',accept:'.csv,text/csv','aria-label':'New CSV'});
  const run=el('button',{type:'submit',class:'primary',disabled:true},'Run saved tool');
  const fileStatus=el('p',{role:'status'},'Drop a CSV here or choose a file.');
  const picker=el('div',{class:'trend-drop'},el('div',{},el('strong',{},'New CSV'),fileStatus),
   el('label',{class:'file-choice'},'Choose CSV',picked));
  const form=el('form',{class:'trend-reuse'},
   el('header',{class:'trend-heading'},el(H,{},card?'Run on a new file':tool.title),el('p',{},'Apply this saved calculation to another CSV on this Mac.')),
   el('div',{class:'reuse-definition'},el('p',{},'Required columns: '+tool.requiredColumns.join(', ')),
    el('p',{},tool.rangeMode==='file'?'Uses the dates in the new CSV.':'Uses the saved period · '+reportPeriod(tool.definition))),
   el('fieldset',{},picker,run));
  lockedFields=form.querySelector('fieldset');surface.replaceChildren(form);
  feedback.textContent='';lock(false);
  async function checkFile(file){
    if(busy)return;
    dataset=null;run.disabled=true;
    if(!file){fileStatus.textContent='Choose a CSV file.';return;}
    if(!/\.csv$/i.test(file.name)){fileStatus.textContent='Choose a .csv file.';return;}
    const g=generation;lock(true);stop.hidden=true;fileStatus.textContent='Checking the columns…';
    try{
      const uploaded=await api.upload(file,{trend:true});
      if(g!==generation)return;
      const missing=tool.requiredColumns.filter(c=>!uploaded.columns?.some(column=>column.name===c));
      if(missing.length){fileStatus.textContent='Missing required columns: '+missing.join(', ');return;}
      dataset=uploaded;run.disabled=false;fileStatus.textContent=`${uploaded.name} · Required columns match`;
    }catch(error){if(g===generation)fileStatus.textContent=error.message;}
    finally{if(g===generation)lock(false);}
  }
  picked.addEventListener('change',()=>void checkFile(picked.files?.[0]));
  acceptDrop(picker,file=>void checkFile(file));
  form.addEventListener('submit',async event=>{
    event.preventDefault();if(!dataset||busy)return;
    jobId=null;stopRequested=false;lock(true);
    feedback.textContent='Applying the saved setup…';
    try{
      const made=await api.post(`/api/trend-tools/${tool.id}/run`,{datasetId:dataset.id,confirm:true});
      jobId=made.jobId;task={id:made.taskId};onTask(task.id);
      if(stopRequested)await api.post(`/api/jobs/${jobId}/cancel`);
      await poll(++generation);
    }catch(error){feedback.textContent=error.message;lock(false);}
  });
 }
 // active(): a report is running or still planning (its chat card is locked).
 // resume(): the card is shown again; restart a poll that stopped while detached.
 return {element:panel,startMonthly,beginReport,active:()=>busy||Boolean(planJobId),
  resume(){const again=resumeBackground;resumeBackground=null;clearTimeout(backgroundTimer);if(again)void again();},setConnected(value){if(value===connected)return;connected=value;if(!value)clearSource();else lock(false);},openTool,async open(saved){
  if ((busy||planJobId) && saved.id!==task?.id) throw Error('Finish or stop the current trend first.');
  if (planJobId && saved.id===task?.id && finishDraft) return;
  const g=++generation; clearTimeout(timer); finishDraft=lockedFields=planJobId=null; stopRequested=false;
  task=saved; dataset=null; onTask(saved.id);
  const state=await api.get('/api/state');
  if (g!==generation) return;
  reuseTool=(state.trendTools||[]).find(tool=>tool.id===saved.trendReuse?.toolId) || null;
  const jobs=state.jobs.filter(j=>j.taskId===saved.id && j.kind.startsWith('trend-'));
  const active=jobs.filter(j=>['queued','running'].includes(j.status));
  const job=active.find(j=>j.kind==='trend-calculate')||active.at(-1);
  if (saved.trendResult && job?.kind!=='trend-calculate') {
   jobId=null;lock(false);showResult(state.trendTools);
   feedback.textContent=saved.error?'Latest attempt failed; showing the saved result.':'Saved result reopened, without running a model.';return;
  }
  if (job) {
   jobId=job.id;
   if (job.kind==='trend-plan' && saved.trendDraft) openDraft(job.id,jobs.filter(j=>j.kind==='trend-calculate').at(-1)?.payload?.definition);
   else {
    if (job.payload?.fromCsv && saved.trendDraft) review(job.payload.definition,job.payload.reviewJobId);
    lock(true);
   }
   await poll(g); return;
  }
  lock(false);
  if (saved.trendReuse && !saved.trendResult && ['failed','cancelled','interrupted'].includes(saved.status)) {
   const tool=(state.trendTools||[]).find(t=>t.id===saved.trendReuse.toolId);
   if (tool) {openTool(tool);feedback.textContent=saved.error||'The run did not complete. Choose a CSV to try again.';return;}
  }
  const planner=jobs.find(j=>j.kind==='trend-plan');
  if (saved.trendDraft?.confirmedOperation==='monthly-sum' && planner) {
   review(jobs.filter(j=>j.kind==='trend-calculate').at(-1)?.payload?.definition,planner.id);
   finishDraft(saved.trendReview);feedback.textContent=saved.error||'Review the definition before calculating.';
  }
  else if (saved.trendReview) {review(jobs.filter(j=>j.kind==='trend-calculate').at(-1)?.payload?.definition);feedback.textContent=saved.error||'Review the definition before calculating.';}
  else {
   const last=jobs.at(-1); if (!last) throw Error('No saved trend job found');
   if (saved.trendDraft) review(null,last.payload?.reviewJobId??last.id);
   jobId=last.id;lock(true);await poll(g);
  }
 },dispose(){generation++;clearTimeout(timer);clearTimeout(backgroundTimer);}};
}
