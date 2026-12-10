import test from'node:test';import assert from'node:assert/strict';import {parseHTML}from'linkedom';import {trendChart,trendWorkspace,trendResultView,recentReportsView}from'../src/trends.js';
function dom(t){const {document,window}=parseHTML('<html><body></body></html>');globalThis.document=document;globalThis.Node=window.Node;Object.defineProperty(window.HTMLSelectElement.prototype,'value',{configurable:true,get(){return this.querySelector('option[selected]')?.value||'';},set(v){for(const o of this.querySelectorAll('option'))o.toggleAttribute('selected',o.value===v);}});t.after(()=>{delete globalThis.document;delete globalThis.Node;});return {document,window};}
const flush=async()=>{for(let i=0;i<10;i++)await new Promise(r=>setImmediate(r));};
test('report header uses the last included date, preserves zero, and supports older results', t => {
  dom(t);
  const trendResult = {definition:{metricLabel:'Hours',start:'2024-02-01',end:'2024-03-01'},
    datasetName:'work.csv', total:0, counts:{included:0,sourceRows:1}, months:[], comparisons:[]};
  const report = trendResultView({trendResult});
  assert.match(report.querySelector('.report-source').textContent, /Feb 1.*29, 2024/);
  assert.equal(report.querySelector('.report-total strong').textContent, '0');
  assert.equal(report.querySelector('.report-total small').textContent, '0 rows included');
  const previous = trendResultView({trendResult:{...trendResult,total:undefined,counts:undefined}});
  assert.equal(previous.querySelector('.report-total'), null);
  assert.ok(previous.querySelector('.trend-table'));
});

test('recent reports retain focused controls across polls and reuse only matching saved definitions', t => {
  dom(t);
  const opened = [], used = [];
  const recent = recentReportsView({onOpen:id=>opened.push(id),onReuse:tool=>used.push(tool.id)});
  const saved = (id, completedAt) => ({id, kind:'trend', trendResult:{jobId:'job-'+id,completedAt,
    definition:{metricLabel:id},datasetName:'<file>.csv'}});
  const tool = {id:'tool',sourceTaskId:'B',sourceResultJobId:'job-B',rangeMode:'file'};
  const state = {tasks:[saved('A',1),saved('B',2),{id:'pending',kind:'trend'}],trendTools:[
    tool, {...tool,id:'old',sourceResultJobId:'old-result'}]};
  recent.update(state);
  const rows = recent.element.querySelectorAll('li');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].querySelector('strong').textContent, 'B by month');
  assert.equal(rows[0].querySelector('small').textContent, '<file>.csv');
  assert.equal(rows[0].querySelectorAll('button').length, 2);
  assert.equal(rows[1].querySelectorAll('button').length, 1);
  const open = rows[0].querySelector('button');
  recent.update(structuredClone(state));
  assert.equal(recent.element.querySelector('button'), open);
  open.click(); rows[0].querySelector('.secondary').click();
  assert.deepEqual(opened, ['B']); assert.deepEqual(used, ['tool']);
  recent.update({});
  assert.equal(recent.element.hidden, true);
  assert.equal(recent.element.querySelector('button'), null);
});

test('reopening a report can reuse its existing date policy or save an alternate policy', async t => {
  const {window} = dom(t);
  const definition = {metricLabel:'Sales',start:'2026-01-01',end:'2026-02-01'};
  const saved = {id:'fixed',title:'Sales by month',sourceTaskId:'monthly',sourceResultJobId:'calc',
    requiredColumns:['date','sales'],rangeMode:'fixed',definition};
  const posts = [];
  const flow = trendWorkspace({
    get:async()=>({jobs:[],trendTools:[saved]}),
    post:async(route,body)=>{posts.push({route,body});return {...saved,id:'file',rangeMode:body.rangeMode};}
  });
  t.after(()=>flow.dispose());
  flow.setConnected(true);
  await flow.open({id:'monthly',trendReview:{},trendResult:{jobId:'calc',datasetName:'sales.csv',definition,months:[],comparisons:[]}});
  const primary = flow.element.querySelector('.report-actions button');
  const range = flow.element.querySelector('.reuse-options select');
  assert.equal(primary.textContent, 'Use with a new CSV');
  assert.equal(range.value, 'fixed');
  range.value = 'file';
  range.dispatchEvent(new window.Event('change'));
  assert.equal(primary.textContent, 'Save as reusable tool');
  primary.click(); await flush();
  assert.deepEqual(posts, [{route:'/api/trends/monthly/save-tool',body:{resultJobId:'calc',rangeMode:'file'}}]);
  primary.click();
  assert.match(flow.element.querySelector('.trend-reuse').textContent, /Uses the dates in the new CSV/);
  assert.equal(posts.length, 1);
});
test('trend chart never turns gaps into zero or connects observations across missing months',t=>{dom(t);const chart=trendChart([{month:'2026-01',value:100},{month:'2026-02',value:40},{month:'2026-03',value:null},{month:'2026-04',value:50}]);assert.equal(chart.querySelectorAll('circle').length,3);assert.equal(chart.querySelectorAll('path[data-segment=observed]').length,1);assert.match(chart.textContent,/gap/);const zero=trendChart([{month:'2026-01',value:0}]);assert.equal(zero.querySelectorAll('circle').length,1);assert.ok(!zero.innerHTML.includes('NaN'));});
test('model review never calculates without explicit confirmation; maps unused columns to null',async t=>{const {document,window}=dom(t);let request;const api={get:async()=>({jobs:[]}),post:async(route,body)=>{request={route,body};throw Error('fixture stops before a job');}};const flow=trendWorkspace(api);flow.setConnected(true);document.body.append(flow.element);const task={id:'trend-id',request:'How did revenue change month to month?',trendReview:{jobId:'review',plan:{intent:'monthly_total',dateColumn:'Date',valueMode:'column',amountColumn:'Amount'},dateHints:{dateFormat:'iso',start:'2026-01-01',end:'2026-05-01',note:'Confirm dates'},dataset:{name:'Fictional.csv',columns:['Date','Amount'].map(name=>({name}))}}};await flow.open(task);const form=flow.element.querySelector('form');form.dispatchEvent(new window.Event('submit',{cancelable:true}));await flush();assert.equal(request,undefined);assert.match(flow.element.textContent,/Confirm the definition/);flow.element.querySelector('[aria-label="I confirm this monthly definition"]').checked=true;form.dispatchEvent(new window.Event('submit',{cancelable:true}));await flush();assert.equal(request.route,'/api/trends/trend-id/calculate');assert.equal(request.body.confirm,true);assert.equal(request.body.definition.quantityColumn,null);flow.dispose();});

test('extreme finite monthly totals use the exact report table when the axis cannot be represented', t => {
  const {document}=dom(t);
  const createElementNS=document.createElementNS.bind(document);
  let gridLines=0;
  document.createElementNS=(namespace, tag, ...options)=>{
    // Fail boundedly even when testing a renderer that still increments a stuck tick.
    if(tag==='line')assert.ok(++gridLines<=8,'axis exceeds its tick budget');
    return createElementNS(namespace,tag,...options);
  };
  const exact=new Intl.NumberFormat('en-US',{maximumSignificantDigits:21});
  for(const values of [[Number.MAX_VALUE],[-Number.MAX_VALUE],[Number.MIN_VALUE],[-Number.MIN_VALUE],[-1e308,1e308]]){
    gridLines=0;
    const months=values.map((value,i)=>({month:`2026-0${i+1}`,value,datedRows:1}));
    const report=trendResultView({trendResult:{definition:{metricLabel:'Synthetic amount'},datasetName:'fixture.csv',months,comparisons:[]}});
    assert.match(report.querySelector('.trend-chart').textContent,/Use the exact monthly table/);
    assert.equal(report.querySelector('.trend-chart svg'),null);
    assert.equal(report.querySelector('.trend-table caption').textContent,'Exact monthly values');
    assert.deepEqual([...report.querySelectorAll('.trend-table tbody td:first-of-type')].map(cell=>cell.textContent),
      values.map(value=>exact.format(value)));
  }
});

test('representable axes keep readable signed ticks and the observed points', t => {
  dom(t);
  const months=[-75,-12,null,55].map((value,i)=>({month:`2026-0${i+1}`,value}));
  const chart=trendChart(months);
  assert.deepEqual([...chart.querySelectorAll('.chart-grid + .chart-axis')].map(tick=>tick.textContent),['-100','-50','0','50','100']);
  assert.equal(chart.querySelectorAll('circle').length,3);
  assert.equal(chart.querySelectorAll('.trend-point--last').length,1);
  assert.equal(chart.querySelectorAll('.trend-gap-band').length,1);
  assert.equal(chart.querySelectorAll('path[data-segment=observed]').length,1);
  for(const values of [[-11,-2],[0],[1e308]]){
    const figure=trendChart(values.map((value,i)=>({month:`2026-0${i+1}`,value})));
    const lines=figure.querySelectorAll('.chart-grid');
    assert.ok(lines.length>=2&&lines.length<=8);
    assert.equal(figure.querySelectorAll('circle').length,values.length);
    assert.doesNotMatch(figure.innerHTML,/NaN|Infinity/);
  }
  const allMissing=trendChart([{month:'2026-01',value:null}]);
  assert.equal(allMissing.querySelector('svg'),null);
  assert.match(allMissing.textContent,/Gaps indicate missing values/);
});

test('setup approvals are singular and cannot create duplicate or changed requests',async t=>{const {document,window}=dom(t);let posts=0,resolveCreate;const api={upload:async()=>({id:'csv',columns:[{name:'Date'}],rows:1,name:'fixture.csv'}),get:async()=>({compatible:true,runtimeReady:false,modelCached:false,model:{downloadGB:2.28},setupDownloadBytes:100}),post:async()=>{posts++;return new Promise(resolve=>resolveCreate=resolve);}};const flow=trendWorkspace(api);flow.setConnected(true);document.body.append(flow.element);const file=flow.element.querySelector('input[type=file]');Object.defineProperty(file,'files',{value:[{name:'fixture.csv'}]});file.dispatchEvent(new window.Event('change'));await flush();flow.element.querySelector('textarea').value='Total activity by month';const form=flow.element.querySelector('form');for(let i=0;i<2;i++){form.dispatchEvent(new window.Event('submit',{cancelable:true}));await flush();}assert.equal(flow.element.querySelectorAll('.tool-approval').length,1);const old=flow.element.querySelector('.tool-approval button');const question=flow.element.querySelector('textarea');question.value='Different question';question.dispatchEvent(new window.Event('input'));old.dispatchEvent(new window.Event('click'));await flush();assert.equal(posts,0);form.dispatchEvent(new window.Event('submit',{cancelable:true}));await flush();const approve=flow.element.querySelector('.tool-approval button');approve.dispatchEvent(new window.Event('click'));approve.dispatchEvent(new window.Event('click'));await flush();assert.equal(posts,1);flow.dispose();});

test('CSV review starts neutral, labels the chosen metric, and keeps the confirmed name on reopen',async t=>{
  const {document,window}=dom(t);
  const api={get:async()=>({jobs:[]}),post:async()=>assert.fail('Reopening must not run a model')};
  const flow=trendWorkspace(api);flow.setConnected(true);document.body.append(flow.element);
  assert.equal(flow.element.querySelector('textarea').value,'');
  const task={id:'football',request:'How many NFL games were played each month?',trendReview:{
    jobId:'review',plan:{intent:'monthly_total',dateColumn:'game_date',valueMode:'column',amountColumn:'game_count',metricLabel:'NFL games'},
    dateHints:{dateFormat:'iso',start:'2025-09-01',end:'2026-01-01'},
    dataset:{name:'Games.csv',columns:['game_date','game_count','revenue_usd'].map(name=>({name}))}
  }};
  await flow.open(task);
  const select=flow.element.querySelector('[aria-label="Value column"]');
  const title=flow.element.querySelector('[aria-label="Measure name"]');
  const confirm=flow.element.querySelector('[aria-label="I confirm this monthly definition"]');
  assert.equal(title.value,'NFL games');
  confirm.checked=true;
  select.value='revenue_usd';select.dispatchEvent(new window.Event('change',{bubbles:true}));
  assert.equal(title.value,'Revenue usd');
  assert.equal(confirm.checked,false);
  select.value='game_count';select.dispatchEvent(new window.Event('change',{bubbles:true}));
  assert.equal(title.value,'NFL games');
  await flow.open({...task,trendResult:{definition:{metricLabel:'Regular-season NFL games'},datasetName:'Games.csv',months:[{month:'2025-09',value:0,datedRows:1},{month:'2025-10',value:null,datedRows:0},{month:'2025-11',value:null,datedRows:1}],comparisons:[],explanation:[]}});
  assert.equal(flow.element.querySelector('h1').textContent,'Regular-season NFL games by month');
  assert.deepEqual([...flow.element.querySelectorAll('tbody tr')].map(row=>row.querySelector('td').textContent),['0','No dated rows','No usable values']);
  flow.dispose();
});

test('a saved setup accepts a fresh compatible CSV, not a file with missing headers',async t=>{
  const {document,window}=dom(t);
  const posts=[];
  const tool={id:'tool',title:'Games by month',requiredColumns:['game_date','game_count'],rangeMode:'file'};
  const result={id:'new-run',kind:'trend',trendReuse:{toolId:'tool'},trendResult:{reusedToolId:'tool',definition:{metricLabel:'Games'},datasetName:'Fresh.csv',months:[{month:'2026-09',value:4}],comparisons:[],explanation:[]}};
  const api={
    upload:async file=>({id:file.name,name:file.name,columns:(file.name==='Fresh.csv'?['game_count','game_date','extra']:['game_date']).map(name=>({name}))}),
    post:async(route,body)=>{posts.push([route,body]);return {taskId:'new-run',jobId:'calc'};},
    get:async route=>route.startsWith('/api/jobs/')?{status:'ready',kind:'trend-calculate'}:result
  };
  // The sidebar can still be refreshing after the saved report has rendered.
  const flow=trendWorkspace(api,{onSaved:()=>new Promise(()=>{})});flow.setConnected(true);document.body.append(flow.element);
  flow.openTool(tool);
  const file=flow.element.querySelector('[aria-label="New CSV"]'),form=flow.element.querySelector('form');
  const upload=async name=>{
    Object.defineProperty(file,'files',{configurable:true,value:[{name}]});
    file.dispatchEvent(new window.Event('change'));await flush();
  };
  await upload('Wrong.csv');
  assert.match(form.textContent,/Missing required columns: game_count/);
  form.dispatchEvent(new window.Event('submit',{cancelable:true}));await flush();
  assert.equal(posts.length,0);
  await upload('Fresh.csv');
  assert.match(form.textContent,/Required columns match/);
  form.dispatchEvent(new window.Event('submit',{cancelable:true}));await flush();
  assert.deepEqual(posts,[['/api/trend-tools/tool/run',{datasetId:'Fresh.csv',confirm:true}]]);
  assert.match(flow.element.textContent,/Used your saved setup. No model was run/);
  assert.doesNotMatch(flow.element.textContent,/Save as reusable tool/);
  flow.element.querySelector('.report-actions button').click();
  assert.ok(flow.element.querySelector('[aria-label="New CSV"]'));
  assert.equal(posts.length, 1);
  flow.dispose();
});

test('the exact table retains fractional units and explains exclusion counts in plain language', t => {
  dom(t);
  const view=trendResultView({trendResult:{
    definition:{metricLabel:'Hours',categoryColumn:'status',excludedCodes:['TEST']},
    datasetName:'hours.csv',months:[{month:'2026-03',value:8.125,datedRows:5}],comparisons:[],explanation:[],
    counts:{sourceRows:5,included:3,invalidNumber:1,excludedCode:1,blankDate:0},
  }});
  assert.equal(view.querySelector('.trend-table tbody td').textContent,'8.125');
  const details=view.querySelector('details');
  assert.match(details.textContent,/3 of 5 rows included/);
  assert.deepEqual([...details.querySelectorAll('tbody tr')].map(row=>[
    row.querySelector('th').textContent,row.querySelector('td').textContent,
  ]),[['TEST in status','1'],['Missing or invalid amount','1']]);
});

for(const direct of [false,true]) test('cold review sends and reopens the confirmed mapping · '+(direct?'independent sum':'legacy review'),async t=>{
  const {document,window}=dom(t);
  const columns=['sale_date','net_sales','fees'].map(name=>({name}));
  const draft={version:'monthly-trend-v1',dataset:{name:'sales.csv',columns},plan:{intent:'monthly_total',dateColumn:'sale_date',valueMode:'column',amountColumn:'net_sales'},
    dateHints:{dateFormat:'iso',start:'2026-01-01',end:'2026-04-01'}};
  if(direct)draft.confirmedOperation='monthly-sum';
  const task={id:'task',request:'Monthly sales',trendDraft:draft};
  const planner={id:'plan',taskId:'task',kind:'trend-plan',status:'running',stage:'Downloading the local model · 102 MB received'};
  let calc;const posts=[];
  const api={get:async route=>route==='/api/state'?{jobs:calc?[planner,calc]:[planner]}:route.endsWith('/plan')?planner:calc,
    post:async(route,body)=>{posts.push({route,body});calc={id:'calc',kind:'trend-calculate',status:'queued',taskId:'task',waitingFor:planner,payload:body};return {jobId:'calc'};}};
  const flow=trendWorkspace(api); t.after(()=>flow.dispose());
  flow.setConnected(true);document.body.append(flow.element);await flow.open(task);
  const field=label=>flow.element.querySelector('[aria-label="'+label+'"]');
  assert.match(flow.element.textContent,/102 MB received/);
  assert.equal(Boolean(flow.element.querySelector('fieldset').disabled),false);
  field('Value column').value='fees';field('Value column').dispatchEvent(new window.Event('change',{bubbles:true}));
  const form=flow.element.querySelector('form');
  form.dispatchEvent(new window.Event('submit',{cancelable:true}));await flush();assert.equal(posts.length,0);
  field('I confirm this monthly definition').checked=true;
  form.dispatchEvent(new window.Event('submit',{cancelable:true}));await flush();
  assert.equal(posts.length,1);assert.equal(posts[0].body.fromCsv,true);
  assert.equal(posts[0].body.reviewJobId,'plan');assert.equal(posts[0].body.definition.amountColumn,'fees');
  assert.equal(posts[0].body.confirmedOperation,direct?'monthly-sum':undefined);
  assert.match(flow.element.textContent,direct?/Columns confirmed.*Calculating/:/Columns confirmed.*102 MB received/);
  await flow.open(task);
  assert.equal(field('Value column').value,'fees');
  assert.equal(flow.element.querySelector('fieldset').disabled,true);
});

test('late model suggestions keep an in-progress CSV edit until the user chooses them',async t=>{
  const {document,window}=dom(t);let unblock;
  const waiting=new Promise(resolve=>{unblock=resolve;});
  const plan={intent:'monthly_total',dateColumn:'Date',valueMode:'column',amountColumn:'Sales'};
  const draft={dataset:{columns:['Date','Sales','Fees'].map(name=>({name}))},plan};
  const task={id:'task',request:'Monthly totals',trendDraft:draft};
  const planner={id:'plan',taskId:'task',kind:'trend-plan',status:'running'};
  const modeled={...task,trendReview:{...draft,jobId:'plan'}};
  const flow=trendWorkspace({get:async route=>route==='/api/state'?{jobs:[planner]}:route==='/api/jobs/plan'?waiting:modeled});
  t.after(()=>flow.dispose());flow.setConnected(true);document.body.append(flow.element);
  const opening=flow.open(task);await flush();
  const select=flow.element.querySelector('[aria-label="Value column"]');
  select.value='Fees';select.dispatchEvent(new window.Event('change',{bubbles:true}));
  unblock({...planner,status:'ready'});await opening;
  assert.equal(flow.element.querySelector('[aria-label="Value column"]'),select);assert.equal(select.value,'Fees');
  const apply=[...flow.element.querySelectorAll('button')].find(b=>b.textContent==='Use model suggestions');
  apply.click();assert.equal(flow.element.querySelector('[aria-label="Value column"]').value,'Sales');
});

test('confirmed report reopens, saves, and reuses while its separate model job is running', async t=>{
  dom(t);
  const planner={id:'model',kind:'trend-plan',taskId:'report',status:'running',stage:'Downloading the local model · 50 MB received'};
  const definition={metricLabel:'Sales',start:'2026-01-01',end:'2026-03-01'};
  const saved={id:'report',kind:'trend',trendDraft:{confirmedOperation:'monthly-sum'},
    trendResult:{jobId:'calc',backgroundPlanJobId:'model',definition,datasetName:'sales.csv',total:250,months:[],comparisons:[]}};
  const tool={id:'tool',title:'Sales by month',rangeMode:'file',definition,requiredColumns:['sale_date','net_sales']};
  const calls=[];
  const flow=trendWorkspace({
    get:async route=>route==='/api/state'?{jobs:[planner],trendTools:[]}:planner,
    post:async(route,body)=>{calls.push([route,body]);return tool;},
  });
  // The card is on the page: its background poll stops when it is detached.
  document.body.append(flow.element);
  t.after(()=>flow.dispose());flow.setConnected(true);await flow.open(saved);await flush();
  assert.equal(flow.element.querySelector('.report-total strong').textContent,'250');
  assert.match(flow.element.textContent,/50 MB received/);
  const action=label=>[...flow.element.querySelectorAll('button')].find(b=>b.textContent===label);
  action('Stop model setup').click();await flush();
  assert.equal(calls[0][0],'/api/jobs/model/cancel');
  assert.equal(flow.element.querySelector('.report-total strong').textContent,'250');
  action('Save as reusable tool').click();await flush();
  action('Use with a new CSV').click();
  assert.ok(flow.element.querySelector('[aria-label="New CSV"]'));
});

test('a failed confirmed sum keeps the chosen columns editable while model setup continues',async t=>{
  const {window}=dom(t);
  const draft={confirmedOperation:'monthly-sum',dataset:{columns:['Date','Sales','Fees'].map(name=>({name}))},
    plan:{intent:'monthly_total',dateColumn:'Date',valueMode:'column',amountColumn:'Sales'}};
  const task={id:'report',request:'Monthly sales',trendDraft:draft};
  const model={id:'plan',kind:'trend-plan',status:'running',taskId:'report',stage:'Downloading the local model'};
  let payload;
  const failed=()=>({id:'calc',taskId:'report',kind:'trend-calculate',status:'failed',error:'No usable rows match this definition.',payload});
  const flow=trendWorkspace({
    get:async route=>route==='/api/state'?{jobs:payload?[model,failed()]:[model]}:
      route==='/api/jobs/plan'?model:route==='/api/jobs/calc'?failed():task,
    post:async(route,input)=>{payload=input;return {jobId:'calc'};},
  });
  t.after(()=>flow.dispose());flow.setConnected(true);await flow.open(task);
  const field=label=>flow.element.querySelector('[aria-label="'+label+'"]');
  field('Value column').value='Fees';field('I confirm this monthly definition').checked=true;
  flow.element.querySelector('form').dispatchEvent(new window.Event('submit',{cancelable:true}));await flush();
  assert.match(flow.element.textContent,/No usable rows/);
  assert.doesNotMatch(flow.element.textContent,/model check stopped/i);
  assert.equal(field('Value column').value,'Fees');
  assert.equal(Boolean(field('I confirm this monthly definition').checked),false);
  await flow.open(task);
  assert.equal(field('Value column').value,'Fees');
  assert.match(flow.element.textContent,/Downloading the local model/);
});

test('Stop reaches the active download even while saving confirmation is unresolved',async t=>{
  const {document,window}=dom(t);let failSave;
  const saving=new Promise((_resolve,reject)=>{failSave=reject;});
  const cancellations=[];
  const job={id:'plan',kind:'trend-plan',taskId:'task',status:'running',stage:'Downloading the local model'};
  const task={id:'task',request:'Monthly fees',trendDraft:{dataset:{columns:[{name:'Date'},{name:'Fees'}]},
    plan:{intent:'monthly_total',dateColumn:'Date',valueMode:'column',amountColumn:'Fees'}}};
  const api={get:async route=>route==='/api/state'?{jobs:[job]}:route==='/api/jobs/plan'?job:task,
    post:async route=>{if(route.endsWith('/calculate'))return saving;cancellations.push(route);job.status='cancelled';}};
  const flow=trendWorkspace(api);t.after(()=>flow.dispose());
  flow.setConnected(true);document.body.append(flow.element);await flow.open(task);
  flow.element.querySelector('[type=checkbox]').checked=true;
  flow.element.querySelector('form').dispatchEvent(new window.Event('submit',{cancelable:true}));
  const stop=[...flow.element.querySelectorAll('button')].find(b=>b.textContent==='Stop');
  stop.click();await flush();assert.deepEqual(cancellations,['/api/jobs/plan/cancel']);
  failSave(Error('Setup cancelled'));await flush();
  assert.match(flow.element.textContent,/Setup stopped before the question could be checked/);
});
