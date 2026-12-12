import {mkdir,readFile,writeFile,appendFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {save} from './actors.mjs';
import {fineTuneData,trainingSystem} from './finetune-data.mjs';
import {checkedRecipe,PERSONAL_PROFILE_RECIPE} from './tuning-tiers.mjs';

import {runLocalProcess} from './local-process.mjs';
export {terminateOwnedProcessGroup} from './process-groups.mjs';
import {trainingPython,isolatedPythonEnv,localPythonCommand} from './managed-python.mjs';

export async function runFineTune(job,signal,progress,options={}){
 const email=options.recipe==='email-reply-v1';
 const personal=options.recipe==='personal-profile';
 // Background improvement (lib/model-improvement.mjs) compares a new adapter
 // with the model's current version, which may itself be an adapter.
 const improvement=options.recipe==='model-improvement';
 const conversation=options.recipe==='conversation-examples'||personal||improvement;
 if(options.recipe&&!email&&!conversation)throw Error('Unreviewed fine-tuning recipe');
 // Conversation examples and background improvement take LoRA settings fitted
 // to this Mac's free memory (lib/tuning-tiers.mjs planTuning). Personal
 // profiles keep their own 24 GB gate and their usual settings; the reviewed
 // email and retail recipes are unchanged and record no tuning settings.
 const fitted=options.recipe==='conversation-examples'||improvement;
 if(options.tuningRecipe!=null&&!fitted)throw Error('This fine-tuning recipe takes no fitted tuning settings');
 if(fitted&&options.tuningRecipe==null)throw Error('Fitted tuning settings are required');
 const tuning=fitted?checkedRecipe(options.tuningRecipe):personal?PERSONAL_PROFILE_RECIPE:null;
 const run=path.resolve('.local-lab/finetune',job.id);
 const profile=conversation?'conversation-examples':job.payload.profile??'retail';
 const data=options.data??fineTuneData();
 const system=options.system??trainingSystem;
 const requireCriticalGate=options.requireCriticalGate??false;
 if(typeof system!=='string'||!system.trim())throw Error('Fine-tuning system instructions are required');
 if(typeof requireCriticalGate!=='boolean')throw Error('requireCriticalGate must be a boolean');
 if(requireCriticalGate&&!personal&&!improvement&&(options.baselineAdapter!=null||options.resumeAdapter!=null))throw Error('Reviewed tool training must compare the unchanged foundation model with a new adapter');
 for(const split of ['train','valid','final'])if(!Array.isArray(data[split])||data[split].length<1)throw Error(`Fine-tuning ${split} cases are required`);
 const all=Object.values(data).flat();
 if(all.some(c=>typeof c.id!=='string'||!c.id||typeof c.request!=='string'||!c.request||!c.expected||typeof c.expected!=='object'))throw Error('Fine-tuning cases require id, request, and expected plan');
 if(new Set(all.map(c=>c.id)).size!==all.length)throw Error('Fine-tuning case IDs must be unique');
 if(requireCriticalGate&&!data.final.some(c=>c.critical===true))throw Error('Reviewed tool training requires critical final cases');
 // A caller that verified its base passes it; others use the last verified record.
 const model=options.model??JSON.parse(await readFile('.local-lab/finetune/model.json','utf8'));
 if(requireCriticalGate&&(!model.repository||!model.revision||!model.path))throw Error('Reviewed tool training requires an exact base model repository, revision, and local path');
 const inputs = new Map();
 const hashes={};
 for(const split of ['train','valid']){
   const text=data[split].map(c=>JSON.stringify({messages:[{role:'system',content:system},{role:'user',content:c.request},{role:'assistant',content:conversation?c.expected.text:JSON.stringify(c.expected)}]})).join('\n')+'\n';
   inputs.set('data/'+split+'.jsonl',text);
   hashes[split]=createHash('sha256').update(text).digest('hex');
 }
 const final=JSON.stringify(data.final,null,2);hashes.final=createHash('sha256').update(final).digest('hex');
 inputs.set('final.json',final);
 const config={model:path.resolve(model.path),train:true,data:path.join(run,'data'),adapter_path:path.join(run,'adapter'),iters:options.iterations??120,batch_size:2,num_layers:8,learning_rate:0.0001,max_seq_length:email?512:768,steps_per_report:10,steps_per_eval:60,val_batches:4,save_every:options.iterations??120,mask_prompt:true,grad_checkpoint:true,seed:7,lora_parameters:{rank:8,dropout:0,scale:16}};
 if(options.resumeAdapter)config.resume_adapter_file=path.resolve(options.resumeAdapter);
 if(conversation)Object.assign(config,{iters:options.iterations??tuning.iterations,save_every:options.iterations??tuning.iterations,batch_size:tuning.batchSize,num_layers:tuning.numLayers,learning_rate:tuning.learningRate,max_seq_length:tuning.maxSeqLength,val_batches:1,steps_per_eval:40,lora_parameters:{rank:tuning.rank,dropout:tuning.dropout,scale:tuning.scale}});
 inputs.set('config.json',JSON.stringify(config,null,2));
 const provenance=improvement?'Examples from this model’s own non-private chats on this Mac (Good, corrected and pinned replies), deduplicated; a stable fifth are held out with app-authored fixed checks and never trained on.':personal?'Explicitly approved standalone sanitized examples; frozen app-authored heldouts are excluded from training and validation. Current profile instructions are identical in both comparisons.':conversation?'User-approved local examples. The final two user-written cases were held out of training and validation; approved drafts can be used only for training or validation.':email?'Authored synthetic email train/dev plus separately authored frozen holdout; no inbox data.':'Authored synthetic question families split before policy variants; no private CSV used.';
 // The worker's trial run compares its measured peak with budgetBytes: the
 // smaller of the planned budget and the one read just before launch.
 const tuningRecord=budgetBytes=>tuning?{tier:tuning.tier,label:tuning.label,mlxMemoryLimitGB:tuning.mlxMemoryLimitGB,
  ...(fitted?{settings:{numLayers:tuning.numLayers,rank:tuning.rank,maxSeqLength:tuning.maxSeqLength},estimatedPeakBytes:tuning.estimatedPeakBytes,
   budgetBytes:Number.isSafeInteger(budgetBytes)?Math.min(budgetBytes,tuning.budgetBytes??budgetBytes):tuning.budgetBytes??null,fallbacks:tuning.fallbacks}:{})}:null;
 const manifest=budgetBytes=>JSON.stringify({version:options.version??profile+'-qlora-v1',profile,baselineAdapter:options.baselineAdapter?path.resolve(options.baselineAdapter):null,requireCriticalGate,personalProfile:personal,modelImprovement:improvement,tuning:tuningRecord(budgetBytes),model,system,config,hashes,counts:Object.fromEntries(Object.entries(data).map(([k,v])=>[k,v.length])),provenance,...(options.exampleSources ? {exampleSources:options.exampleSources} : {}),startedAt:Date.now()},null,2);
 inputs.set('manifest.json',manifest(null));
 if (options.exampleProvenance)
  inputs.set('examples.json', JSON.stringify(options.exampleProvenance, null, 2));
 const writeInputs = async () => {
  await save('trainingRun:'+job.id, {id:job.id, kind:'adapter-run'});
  await mkdir(path.join(run,'data'),{recursive:true,mode:0o700});
  for (const [name, text] of inputs) await writeFile(path.join(run,name),text,{mode:0o600});
 };
 const {checkResources, checkSources} = options;
 let guardLaunch;
 if (checkSources) {
  const {workspaceJobChange} = await import('./account-workspace.mjs');
  const {checkWeightTuningDisk} = await import('./health.mjs');
  guardLaunch = async start => {
   // Let account and chat mutations finish while the hardware probe is pending.
   const now = await checkResources();
   if (fitted) inputs.set('manifest.json', manifest(now?.budget?.budgetBytes));
   return workspaceJobChange(async () => {
    await checkSources();
    try {
     await writeInputs();
     await checkSources();
     // Check disk after acquiring the lock and staging inputs. Keep this
     // sample and spawn in the same synchronous turn.
     checkWeightTuningDisk(run);
     return start();
    } catch (error) {
     await Promise.all([...inputs.keys()].map(name => rm(path.join(run,name),{force:true})));
     await save('trainingRun:'+job.id, null);
     throw error;
    }
   },signal);
  };
 } else {
  await writeInputs();
 }
 const python=await trainingPython({allowLegacy:!requireCriticalGate});
 const args=['-I','-u',email?'scripts/email-worker.py':'scripts/finetune-worker.py','run',run];
 const command=requireCriticalGate?localPythonCommand(python,args):{command:python,args};
 let pending = Promise.resolve();
 try {
  await runLocalProcess(command.command, command.args, {
   signal, timeout:16*60*1000, maxBuffer:Infinity, env:isolatedPythonEnv({HF_HUB_OFFLINE:'1'}),
   marker:{path:'.local-lab/finetune-active.json',jobId:job.id},
   guardLaunch,
   onOutput(chunk) {
    const line=chunk.toString().replace(/\x1b\[[0-9;]*m/g,'').trim().split('\n').at(-1);
    const step=line?.match(/^\s*(\d+)\s/);
    const summary=step? 'Learning from local examples · '+step[1]+' of '+config.iters : line;
    pending=pending.then(async()=>{
     await appendFile(path.join(run,'run.log'),chunk,{mode:0o600});
     if(summary)await progress(summary.slice(0,350));
    }).catch(()=>{});
   },
  });
 } finally {
  await pending;
 }
 return JSON.parse(await readFile(path.join(run,'result.json'),'utf8'));
}
