import {randomUUID,createHash} from 'node:crypto';import {mkdir,writeFile,readFile}from'node:fs/promises';import path from'node:path';
import {state,save,project}from'./actors.mjs';import {health}from'./health.mjs';import {trainingModel,verifyTrainingBase,fileIdentity}from'./tool-artifacts.mjs';import {prepareTraining,setupAvailability}from'./tool-setup.mjs';import {trainingPython,managedRuntimeStatus,localPythonCommand,isolatedPythonEnv}from'./managed-python.mjs';import {runLocalProcess}from'./local-process.mjs';import {csvTrendPlan,validateTrendPlan,validateTrendDefinition,trendRequiredColumns,validateTrendToolDataset,trendVersion}from'./trend-policy.mjs';import {calculateTrend,trendDateHints,replacementTrendDefinition}from'./trend-data.mjs';
const workerURL=new URL('../scripts/trend-plan-worker.py',import.meta.url),workerHash=async()=>createHash('sha256').update(await readFile(workerURL)).digest('hex');
const sourceIdentity=dataset=>fileIdentity(path.join('.local-lab/data',dataset.id+'.csv'),{gitBlob:false});
export async function trendSetup(){const setup=await setupAvailability(),{machine}=await health();const compatible=machine.platform==='darwin'&&machine.arch==='arm64'&&machine.memoryGB>=16;return {compatible,model:{repository:trainingModel.repository,revision:trainingModel.revision,downloadGB:trainingModel.downloadGB},runtimeReady:setup.runtimeReady,modelCached:setup.modelCached,setupDownloadBytes:setup.setupDownloadBytes,error:setup.setupError??null,selectionBasis:'One reviewed compatible local base for monthly-total interpretation, not a best-model benchmark. No training is performed.'};}
export async function createTrend(input, enqueue) {
  if (!input || Object.keys(input).some(k => !['request','datasetId','allowSetup'].includes(k)) ||
      typeof input.request !== 'string' || input.request.trim().length < 3 || input.request.length > 2000 ||
      typeof input.allowSetup !== 'boolean') throw Error('Choose a CSV and describe a monthly-total question');
  const dataset = (await state())['dataset:'+input.datasetId];
  if (!dataset) throw Error('Choose a CSV first');
  const setup = await trendSetup();
  if (!setup.compatible || setup.error) throw Error(setup.error || 'This local recipe requires an Apple Silicon Mac with at least 16 GB memory');
  const cold = !setup.runtimeReady || !setup.modelCached;
  if (cold && !input.allowSetup) throw Error('Review and approve the required local downloads first');
  const task = {id:randomUUID(),kind:'trend',version:trendVersion,request:input.request.trim(),
    datasetId:dataset.id,status:'queued',createdAt:Date.now()};
  if (cold) {
    const plan = csvTrendPlan(dataset, task.request);
    const [source, dateHints] = await Promise.all([sourceIdentity(dataset),
      plan.dateColumn ? trendDateHints(dataset, plan.dateColumn) : null]);
    task.trendDraft = {version:trendVersion,plan,dateHints,sourceSHA256:source.sha256,
      confirmedOperation:'monthly-sum',
      dataset:{id:dataset.id,name:dataset.name,rows:dataset.rows,columns:dataset.columns}};
  }
  await save('task:'+task.id, task);
  const job = await enqueue('trend-plan',task.id,{allowSetup:input.allowSetup});
  return {taskId:task.id,jobId:job.id,...(cold && {draft:task.trendDraft})};
}

export async function reviewDateHints(taskId, input) {
  const s = await state(), task = s['task:'+taskId], dataset = s['dataset:'+task?.datasetId];
  if (task?.kind !== 'trend' || !dataset || !input || Object.keys(input).length !== 1 ||
      !dataset.columns.some(c => c.name === input.column)) throw Error('Choose a date column from this CSV');
  return trendDateHints(dataset, input.column);
}
export async function interpretTrend(job,signal,progress){const s=await state(),task=s['task:'+job.taskId],dataset=s['dataset:'+task?.datasetId];if(task?.kind!=='trend'||task.version!==trendVersion||!dataset)throw Error('Trend task unavailable');await progress('Checking the local model');let model,runtime;if(job.payload.allowSetup){model=await prepareTraining(signal,progress,{jobId:job.id});runtime=model.runtimeSetup.identity;}else{const status=await managedRuntimeStatus();if(!status.ready)throw Error('The approved local runtime is not ready; review setup again');model=await verifyTrainingBase();runtime=status.spec.id;}
 const before=await sourceIdentity(dataset),identity=await workerHash();signal.throwIfAborted();const run=path.resolve('.local-lab/trends',job.id);await mkdir(run,{recursive:true,mode:0o700});await writeFile(path.join(run,'input.json'),JSON.stringify({model:path.resolve(model.path),request:task.request,columns:dataset.columns.map(c=>({name:c.name,type:c.type}))}),{mode:0o600});await progress('Understanding your monthly question on this Mac');const command=localPythonCommand(await trainingPython(),['-I','-B','scripts/trend-plan-worker.py',run]);await runLocalProcess(command.command,command.args,{signal,timeout:120000,env:isolatedPythonEnv({HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1'}),marker:{path:'.local-lab/training-runtime-active.json',jobId:job.id}});const trial=JSON.parse(await readFile(path.join(run,'output.json'),'utf8'));if(trial.loadedModelPath!==path.resolve(model.path)||trial.adapter!==null||!Number.isFinite(trial.elapsedMs))throw Error('Local interpretation model identity is invalid');const plan=validateTrendPlan(dataset,trial.plan,task.request);if((await verifyTrainingBase()).fingerprint!==model.fingerprint||await workerHash()!==identity||(await sourceIdentity(dataset)).sha256!==before.sha256)throw Error('Model, task rules or CSV changed; review again');await progress('Preparing your confirmation');const dateHints=plan.dateColumn?await trendDateHints(dataset,plan.dateColumn):null;signal.throwIfAborted();const review={jobId:job.id,version:trendVersion,plan,dateHints,dataset:{id:dataset.id,name:dataset.name,rows:dataset.rows,columns:dataset.columns},sourceSHA256:before.sha256,model:{repository:model.repository,revision:model.revision,fingerprint:model.fingerprint,runtimeIdentity:runtime,workerSHA256:identity},modelMs:trial.elapsedMs,createdAt:Date.now()};await project.updateTrend(task.id,JSON.stringify({review}));return review;}
const pendingCalculations=new Map();
const signature=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export async function queueTrendCalculation(id,input,enqueue){const key=signature(input);if(pendingCalculations.has(id)){const current=pendingCalculations.get(id);if(current.key!==key)throw Error('A different definition is being queued; wait before changing it');return current.promise;}const promise=queueCalculation(id,input,enqueue);pendingCalculations.set(id,{key,promise});try{return await promise;}finally{pendingCalculations.delete(id);}}
async function queueCalculation(id, input, enqueue) {
  const s = await state(), task = s['task:'+id];
  if (!input || Object.keys(input).some(k => !['reviewJobId','definition','confirm','fromCsv','confirmedOperation'].includes(k)) ||
      input.confirm !== true || typeof input.reviewJobId !== 'string' || task?.kind !== 'trend' ||
      (input.fromCsv !== undefined && input.fromCsv !== true) ||
      (input.confirmedOperation !== undefined && (input.confirmedOperation !== 'monthly-sum' || !input.fromCsv ||
        task.trendDraft?.confirmedOperation !== 'monthly-sum'))) throw Error('Review and explicitly confirm this trend definition first');
  const confirmedSum = input.confirmedOperation === 'monthly-sum';
  const review = input.fromCsv ? task.trendDraft : task.trendReview;
  if (!review || review.version !== trendVersion) throw Error('Review and explicitly confirm this trend definition first');
  if (input.fromCsv) {
    const planner = s['job:'+input.reviewJobId];
    if (planner?.kind !== 'trend-plan' || planner.taskId !== id || (!confirmedSum && !['queued','running','ready'].includes(planner.status)))
      throw Error('The local question check did not finish. Start the monthly report again.');
  } else if (review.jobId !== input.reviewJobId) throw Error('Review and explicitly confirm this trend definition first');
  if (task.trendReview && task.trendReview.plan.intent !== 'monthly_total' && !confirmedSum) throw Error('This question needs clarification. Ask for monthly totals.');
  const definition = validateTrendDefinition(s['dataset:'+task.datasetId],input.definition);
  const prior = Object.values(s).filter(j => j?.taskId === id && j.kind === 'trend-calculate');
  const identical = prior.find(j => ['queued','running','ready'].includes(j.status) &&
    j.payload.reviewJobId === input.reviewJobId && j.payload.confirmedOperation === input.confirmedOperation &&
    signature(j.payload.definition) === signature(definition));
  if (identical) return identical;
  if (prior.some(j => ['queued','running'].includes(j.status))) throw Error('A calculation for this task is already queued or running');
  return enqueue('trend-calculate', id, {reviewJobId:input.reviewJobId,definition,sourceSHA256:review.sourceSHA256,
    ...(input.fromCsv && {fromCsv:true}),...(confirmedSum && {confirmedOperation:'monthly-sum'})});
}

const saveInFlight=new Map(), reuseInFlight=new Map();
const validId=s=>typeof s==='string'&&/^[a-f0-9-]{36}$/.test(s);
function once(pending,key,work){
  if(pending.has(key))return pending.get(key);
  const promise=work().finally(()=>pending.delete(key));
  pending.set(key,promise);
  return promise;
}
export function saveTrendTool(taskId,input){
  if(!input||Object.keys(input).some(k=>!['resultJobId','rangeMode'].includes(k))||
    !validId(input.resultJobId)||!['file','fixed'].includes(input.rangeMode))throw Error('Choose a finished result and how to handle dates');
  const key=JSON.stringify([taskId,input.resultJobId,input.rangeMode]);
  return once(saveInFlight,key,async()=>{
    const s=await state(),task=s['task:'+taskId],result=task?.trendResult;
    if(task?.kind!=='trend'||task.trendReuse||result?.jobId!==input.resultJobId||result.version!==trendVersion)
      throw Error('Open the latest completed CSV trend before saving it as a tool');
    const existing=Object.entries(s).find(([k,v])=>k.startsWith('trendTool:')&&v.sourceTaskId===taskId&&v.sourceResultJobId===result.jobId&&v.rangeMode===input.rangeMode)?.[1];
    if(existing)return existing;
    const dataset=s['dataset:'+task.datasetId],definition=validateTrendDefinition(dataset,result.definition);
    const tool={id:randomUUID(),version:trendVersion,title:definition.metricLabel+' by month',definition,
      requiredColumns:trendRequiredColumns(definition),rangeMode:input.rangeMode,
      sourceTaskId:taskId,sourceResultJobId:result.jobId,createdAt:Date.now()};
    await save('trendTool:'+tool.id,tool);
    return tool;
  });
}

export function queueTrendToolRun(id,input,enqueue){
  if(!input||Object.keys(input).some(k=>!['datasetId','confirm'].includes(k))||!validId(input.datasetId)||input.confirm!==true)
    throw Error('Choose a new CSV and confirm you want to run the saved tool');
  return once(reuseInFlight,JSON.stringify([id,input.datasetId]),async()=>{
    const s=await state(),tool=s['trendTool:'+id],dataset=s['dataset:'+input.datasetId];
    if(tool?.version!==trendVersion||tool.deletedAt)throw Error('Saved CSV trend tool not found');
    if(!dataset||dataset.id!==input.datasetId)throw Error('Choose a CSV first');
    validateTrendToolDataset(dataset,tool);
    const {sha256:sourceSHA256}=await sourceIdentity(dataset);
    let task=Object.entries(s).find(([k,v])=>k.startsWith('task:')&&v.trendReuse?.toolId===id&&v.datasetId===dataset.id)?.[1];
    if(task&&task.trendReuse.sourceSHA256!==sourceSHA256)throw Error('This CSV changed after import. Choose the file again.');
    if(task){
      const existing=Object.entries(s).find(([k,j])=>k.startsWith('job:')&&j.taskId===task.id&&j.kind==='trend-calculate'&&['queued','running','ready'].includes(j.status))?.[1];
      if(existing)return existing;
    }else{
      task={id:randomUUID(),kind:'trend',version:trendVersion,request:tool.title,datasetId:dataset.id,status:'queued',createdAt:Date.now(),
        trendReuse:{toolId:tool.id,sourceSHA256,definition:tool.definition,rangeMode:tool.rangeMode}};
    }
    await save('task:'+task.id,{...task,status:'queued',error:null});
    return enqueue('trend-calculate',task.id,{reuseToolId:tool.id,sourceSHA256});
  });
}

export async function runTrendCalculation(job,signal,progress){
  const s=await state(),task=s['task:'+job.taskId],dataset=s['dataset:'+task?.datasetId];
  const reuse=task?.trendReuse,review=task?.trendReview;
  const confirmedSum=job.payload.fromCsv===true && job.payload.confirmedOperation==='monthly-sum';
  if (job.payload.fromCsv) {
    const planner=s['job:'+job.payload.reviewJobId];
    if (planner?.kind !== 'trend-plan' || planner.taskId !== job.taskId) throw Error('Trend setup changed');
    if (confirmedSum) {
      if (task.trendDraft?.confirmedOperation !== 'monthly-sum' || task.trendDraft.version !== trendVersion ||
          task.trendDraft.sourceSHA256 !== job.payload.sourceSHA256) throw Error('The confirmed CSV definition changed. Review it again.');
    } else {
      if (planner.status !== 'ready' || !review || review.jobId !== planner.id)
        throw Error('The local question check did not complete. ' + (task?.error || 'Start the monthly report again.'));
      if (review.plan.intent !== 'monthly_total') throw Error('This question needs clarification. Ask for monthly totals.');
      if (review.sourceSHA256 !== job.payload.sourceSHA256) throw Error('The CSV changed during setup. Import it again.');
    }
  }
  if(task?.kind!=='trend'||!dataset||(reuse?
    (reuse.toolId!==job.payload.reuseToolId||reuse.sourceSHA256!==job.payload.sourceSHA256):
    (!confirmedSum && (!review||review.jobId!==job.payload.reviewJobId))))throw Error('Trend setup changed');
  if((await sourceIdentity(dataset)).sha256!==job.payload.sourceSHA256)
    throw Error('The CSV changed after it was selected. Import it again; earlier results are preserved.');
  signal.throwIfAborted();
  await progress(reuse?'Applying your saved CSV setup on this Mac':'Calculating your confirmed monthly totals');
  const start=performance.now();
  const definition=reuse?await replacementTrendDefinition(dataset,reuse.definition,reuse.rangeMode):job.payload.definition;
  signal.throwIfAborted();
  const result=await calculateTrend(dataset,definition);
  signal.throwIfAborted();
  if((await sourceIdentity(dataset)).sha256!==job.payload.sourceSHA256)throw Error('CSV changed while calculating; no result saved');
  signal.throwIfAborted();
  const usedReview=confirmedSum||reuse?null:review;
  const saved={...result,taskId:task.id,datasetName:dataset.name,sourceSHA256:job.payload.sourceSHA256,request:task.request,
    reviewJobId:usedReview?.jobId??null,...(job.payload.fromCsv && {definitionSource:'csv-confirmation'}),
    ...(confirmedSum && {backgroundPlanJobId:job.payload.reviewJobId}),jobId:job.id,model:usedReview?.model??null,modelMs:usedReview?.modelMs??null,reusedToolId:reuse?.toolId??null,
    calculationMs:Math.round(performance.now()-start),completedAt:Date.now()};
  await project.updateTrend(task.id,JSON.stringify({result:saved}));
  return saved;
}
