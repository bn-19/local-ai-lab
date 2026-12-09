import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,mkdir,writeFile,rm}from'node:fs/promises';import os from'node:os';import path from'node:path';
import {monthRange,finishTrend,validateTrendDefinition,validateTrendPlan}from'../lib/trend-policy.mjs';
const columns=['Date','Amount','Code'].map(name=>({name,type:'VARCHAR'}));const definition={dateColumn:'Date',dateFormat:'iso',start:'2026-01-01',end:'2026-05-01',valueMode:'column',amountColumn:'Amount',quantityColumn:null,priceColumn:null,categoryColumn:'Code',excludedCodes:['POST'],refunds:'include',metricLabel:'Revenue'};
test('calendar validation uses a half-open bounded range and rejects impossible dates/unknown columns',()=>{assert.deepEqual(monthRange('2026-01-31','2026-05-01'),['2026-01','2026-02','2026-03','2026-04']);for(const [a,b]of [['2026-02-30','2026-05-01'],['2026-05-01','2026-05-01'],['1900-01-01','2200-01-01']])assert.throws(()=>monthRange(a,b));assert.throws(()=>validateTrendDefinition({columns},{...definition,amountColumn:'invented'}));assert.throws(()=>validateTrendPlan({columns},{intent:'sql',sql:'DROP TABLE'}));});
test('zero is an observation, a missing month is a gap, and growth never crosses it',()=>{const r=finishTrend(definition,[{month:'2026-01',value:100,rows:1},{month:'2026-02',value:0,rows:2},{month:'2026-04',value:50,rows:1}],{included:4});assert.deepEqual(r.months.map(x=>x.value),[100,0,null,50]);assert.equal(r.comparisons[0].change,-100);assert.equal(r.comparisons[2].change,null);assert.equal(r.total,150);assert.match(r.explanation.join(' '),/gaps, not zero/);});
test('actual CSV calculation excludes range end, blank dates and explicit codes without filling a missing month',async()=>{const cwd=process.cwd(),dir=await mkdtemp(path.join(os.tmpdir(),'trend-regression-'));process.chdir(dir);try{await mkdir('.local-lab/data',{recursive:true});const id='8fd40419-93aa-4ff1-9711-4c71b400d592';await writeFile('.local-lab/data/'+id+'.csv','Date,Amount,Code\n2026-01-31,100,SALE\n2026-02-01,60,SALE\n2026-02-02,-20,REFUND\n2026-02-15,40,POST\n2026-04-01,50,SALE\n2026-05-01,70,SALE\n,900,SALE\n');const {calculateTrend}=await import('../lib/trend-data.mjs');const r=await calculateTrend({id,columns},definition);assert.deepEqual(r.months.map(x=>x.value),[100,40,null,50]);assert.equal(r.total,190);assert.equal(r.counts.blankDate,1);assert.equal(r.counts.outsideRange,1);assert.equal(r.counts.excludedCode,1);assert.equal(r.comparisons[2].change,null);const noRefunds=await calculateTrend({id,columns},{...definition,refunds:'exclude'});assert.equal(noRefunds.total,210);assert.equal(noRefunds.counts.negativeAmount,1);}finally{process.chdir(cwd);await rm(dir,{recursive:true,force:true});}});

test('trend queue requires explicit consent, coalesces duplicates, and permits a failed-job retry',async()=>{
  const {spawnSync}=await import('node:child_process'),{fileURLToPath}=await import('node:url');
  const dir=await mkdtemp(path.join(os.tmpdir(),'trend-queue-'));
  try{
    const r=spawnSync(process.execPath,['--experimental-test-module-mocks',fileURLToPath(new URL('./fixtures/trend-queue.mjs',import.meta.url))],{cwd:dir,encoding:'utf8',timeout:15000});
    assert.equal(r.status,0,r.stderr+r.stdout);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('non-finite derived changes cannot be saved as null growth',()=>{assert.throws(()=>finishTrend(definition,[{month:'2026-01',value:1e308,rows:1},{month:'2026-02',value:-1e308,rows:1}],{included:2}),/numeric range/);});

test('trend import preserves late unreadable values instead of failing typed conversion',async()=>{const {spawnSync}=await import('node:child_process');const source=`import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';import assert from 'node:assert/strict';const dir=await mkdtemp(${JSON.stringify(path.join(os.tmpdir(),'trend-import-'))});process.chdir(dir);try{await mkdir('.local-lab/data',{recursive:true});const id='1fd40419-93aa-4ff1-9711-4c71b400d593';await writeFile('.local-lab/data/'+id+'.csv','Date,Amount,Code\\n'+('2026-01-01,1,SALE\\n'.repeat(25000))+'not-a-date,broken,SALE\\n2026-02-01,broken,SALE\\n');const {profile}=await import(${JSON.stringify(new URL('../lib/data.mjs',import.meta.url).href)}),dataset=await profile(id,'fictional-late-invalid.csv',{textOnly:true});assert.equal(dataset.rows,25002);assert.equal(dataset.columns[0].type,'VARCHAR');const {calculateTrend}=await import(${JSON.stringify(new URL('../lib/trend-data.mjs',import.meta.url).href)});const r=await calculateTrend(dataset,${JSON.stringify(definition)});assert.equal(r.total,25000);assert.equal(r.counts.invalidDate,1);assert.equal(r.counts.invalidNumber,1);}finally{await rm(dir,{recursive:true,force:true});}`;const r=spawnSync(process.execPath,['--input-type=module','-e',source],{encoding:'utf8',timeout:15000});assert.equal(r.status,0,r.stderr);});

test('trend plan accepts only observed aliases and rejects ambiguous or invented fields',()=>{
  const dataset={columns};
  const canonical={intent:'monthly_total',dateColumn:'Date',valueMode:'column',amountColumn:'Amount',quantityColumn:null,priceColumn:null,categoryColumn:null};
  const {priceColumn,...legacy}=canonical;
  assert.deepEqual(validateTrendPlan(dataset,{...canonical,valueMode:'amount'}),canonical);
  const product={...canonical,valueMode:'product',amountColumn:null,quantityColumn:'Amount',priceColumn:'Amount'};
  assert.deepEqual(validateTrendPlan(dataset,{...legacy,valueMode:'product',amountColumn:null,quantityColumn:'Amount',unitPriceColumn:'Amount'}),product);
  for(const invalid of [
    {...canonical,unitPriceColumn:null},
    {...canonical,valueMode:'forecast'},
    {...canonical,valueMode:'amount',amountColumn:'invented'},
    {...canonical,valueMode:'amount',unknownField:true},
  ])assert.throws(()=>validateTrendPlan(dataset,invalid));
});

test('review names are grounded in the request and fall back to the selected measure', async()=>{
  const {suggestedTrendLabel}=await import('../web/src/trends.js');
  const dataset={columns:['game_date','game_count','revenue_usd'].map(name=>({name}))};
  const plan={intent:'monthly_total',dateColumn:'game_date',valueMode:'column',amountColumn:'game_count',quantityColumn:null,priceColumn:null,categoryColumn:null};
  const question='How many NFL games were played each month? Sum game_count using game_date.';
  const validate=(extra,request=question)=>validateTrendPlan(dataset,{...plan,...extra},request);
  const football=validate({metricLabel:'NFL games'});
  assert.equal(suggestedTrendLabel(football,football.metricLabel),'NFL games');
  const wrongDomain=validate({metricLabel:'Revenue'});
  assert.equal(wrongDomain.metricLabel,null);
  assert.equal(suggestedTrendLabel(wrongDomain,wrongDomain.metricLabel),'Game count');
  assert.equal(suggestedTrendLabel(football,'game_count'),'Game count');
  const sales=validate({amountColumn:'revenue_usd',metricLabel:'Sales revenue'},'Total sales revenue each month');
  assert.equal(suggestedTrendLabel(sales,sales.metricLabel),'Sales revenue');
  assert.equal(validate({metricLabel:'game'}).metricLabel,null); // Not a substring of game_count.
  assert.equal(validate({metricLabel:'NFL games',amountColumn:null}).metricLabel,null);
  assert.deepEqual(validate({metricLabel:'NFL games'},'Can you show me monthly totals for my CSV?'),{...plan,dateColumn:null,valueMode:null,amountColumn:null,metricLabel:null});
  assert.equal(suggestedTrendLabel({valueMode:'column',amountColumn:''},'NFL games'),'');
  assert.equal(suggestedTrendLabel({valueMode:'product',quantityColumn:'itemsSold',priceColumn:'unit_price'}),'Items Sold × unit price');
});

test('one CSV preserves recorded zero, no dated rows, and dated rows with no usable values',async()=>{
  const cwd=process.cwd(),dir=await mkdtemp(path.join(os.tmpdir(),'trend-context-'));process.chdir(dir);
  try{
    const id='7c39110e-b37d-4e86-87a3-5554fc653e81';
    await mkdir('.local-lab/data',{recursive:true});
    await writeFile('.local-lab/data/'+id+'.csv','date,team,tickets_resolved,revenue_usd\n2025-09-01,A,1,120\n2025-09-02,B,1,30\n2025-10-07,A,0,-20\n2025-10-09,B,,\n2025-12-01,A,,\n2026-01-12,A,2,50\n');
    const dataset={id,columns:['date','team','tickets_resolved','revenue_usd'].map(name=>({name}))};
    const {calculateTrend}=await import('../lib/trend-data.mjs');
    const {trendMonthValue}=await import('../web/src/trends.js');
    const d={...definition,dateColumn:'date',start:'2025-09-01',end:'2026-02-01',categoryColumn:null,excludedCodes:[],amountColumn:'tickets_resolved',metricLabel:'Tickets resolved'};
    const r=await calculateTrend(dataset,d);
    assert.equal(r.total,4);
    assert.deepEqual(r.months.map(m=>[m.value,m.rows,m.datedRows]),[[2,2,2],[0,1,2],[null,0,0],[null,0,1],[2,1,1]]);
    const reopened=JSON.parse(JSON.stringify(r));
    assert.equal(reopened.definition.metricLabel,'Tickets resolved');
    assert.deepEqual(reopened.months.map(trendMonthValue),['2','0','No dated rows','No usable values','2']);
    assert.equal(trendMonthValue({value:null}),'Gap');
    const revenue=await calculateTrend(dataset,{...d,amountColumn:'revenue_usd',metricLabel:'Revenue'});
    assert.equal(revenue.total,180);
    assert.equal(revenue.months[1].value,-20);
  }finally{process.chdir(cwd);await rm(dir,{recursive:true,force:true});}
});

test('saved CSV tool is durable, validates headers and applies only its confirmed setup',async()=>{
  const {spawnSync}=await import('node:child_process'),{fileURLToPath}=await import('node:url');
  const dir=await mkdtemp(path.join(os.tmpdir(),'trend-reuse-'));
  try{
    const result=spawnSync(process.execPath,['--experimental-test-module-mocks',fileURLToPath(new URL('./fixtures/trend-reuse.mjs',import.meta.url))],{cwd:dir,encoding:'utf8',timeout:15000});
    assert.equal(result.status,0,result.stderr+result.stdout);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('early review proposes only expressly named headers with unambiguous roles',async()=>{
  const {csvTrendPlan}=await import('../lib/trend-policy.mjs');
  const csv={columns:['sale_date','ship_date','net_sales','fees','region'].map(name=>({name}))};
  const plan=csvTrendPlan(csv,'Sum net_sales by sale_date, including negative adjustments');
  assert.equal(plan.dateColumn,'sale_date');assert.equal(plan.amountColumn,'net_sales');
  assert.equal(plan.valueMode,'column');
  const ambiguous=csvTrendPlan(csv,'Sum net_sales and sum fees by sale_date or ship_date');
  assert.equal(ambiguous.dateColumn,null);assert.equal(ambiguous.amountColumn,null);
  const generic=csvTrendPlan(csv,'Show monthly totals');
  assert.equal(generic.dateColumn,null);assert.equal(generic.valueMode,null);
  assert.equal(csvTrendPlan(csv,'Sum net_sales_tax by ship_date').amountColumn,null);
  const collision=csvTrendPlan({columns:['net_sales','Net Sales'].map(name=>({name}))},'Sum net sales');
  assert.equal(collision.amountColumn,null);
});
