// Standalone acceptance controller. Start the app's actors with its server stopped.
// All model work holds the existing Device reservation; no second model queue.
import { randomUUID, createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { device, save } from '../lib/actors.mjs';
import { trainingPython, localPythonCommand, isolatedPythonEnv } from '../lib/managed-python.mjs';
import { runLocalProcess } from '../lib/local-process.mjs';
import { bindToolArtifacts, verifyToolArtifacts } from '../lib/tool-artifacts.mjs';
const input=JSON.parse(await readFile(process.argv[2],'utf8'));
const job={id:randomUUID(),kind:'weekly-style-study',status:'queued',createdAt:Date.now(),payload:{}};
const executor=randomUUID(), attempt=randomUUID();
const queue=JSON.parse(await device.read());
if(queue.active || queue.activeReport || queue.queue?.length)throw Error('Device is busy; no study started');
await save('job:'+job.id,job);await device.enqueue(JSON.stringify(job));
const reserved=JSON.parse(await device.reserve(executor,attempt,false));
if(reserved?.id!==job.id)throw Error('Study reservation unavailable');
const run=path.resolve('.local-lab/finetune',job.id);await mkdir(path.join(run,'data'),{recursive:true});
const abort=new AbortController();
const cancel=()=>abort.abort();process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
let result,status='ready',error,cleanupUnconfirmed=false;
try {
 await save('job:'+job.id,{...job,attempt,executor,status:'running',startedAt:Date.now()});
 const model=JSON.parse(await readFile('.local-lab/finetune/model.json','utf8'));
 const binding=await bindToolArtifacts({selected:'baseline',model},{version:'weekly-style-study-v1'});await verifyToolArtifacts(binding);
 const system='Write the requested content directly. Output one JSON object with one string field "text". Preserve supplied facts, owners, dates and uncertainty. When writingStyle is supplied, follow that guide. Examples are not facts for a new update.';
 const study={...input,model:path.resolve(binding.base.path),system};
 await writeFile(path.join(run,'study.json'),JSON.stringify(study,null,2));
 const config={model:study.model,train:true,data:path.join(run,'data'),adapter_path:path.join(run,'adapter'),iters:40,batch_size:1,num_layers:8,learning_rate:0.0001,max_seq_length:1024,steps_per_report:10,steps_per_eval:40,val_batches:1,save_every:40,mask_prompt:true,grad_checkpoint:true,seed:7,lora_parameters:{rank:8,dropout:0,scale:16}};
 const hashes={};
 for(const [split,examples] of [['train',input.examples.slice(0,3)],['valid',input.examples.slice(3)]]){
  const text=examples.map(x=>JSON.stringify({messages:[{role:'system',content:system},{role:'user',content:JSON.stringify({history:[],request:'Write my weekly update from these notes: '+x.notes})},{role:'assistant',content:JSON.stringify({text:x.draft})}]})).join('\n')+'\n';
  await writeFile(path.join(run,'data',split+'.jsonl'),text);hashes[split]=createHash('sha256').update(text).digest('hex');
 }
 await writeFile(path.join(run,'config.json'),JSON.stringify(config));
 const timings={};
 for(const mode of ['base','instructions','train','adapter']){
  console.log('Running '+mode);const start=Date.now();
  const exec=localPythonCommand(await trainingPython({allowLegacy:false}),['-I','scripts/weekly-style-study.py',run,mode]);
  await runLocalProcess(exec.command,exec.args,{signal:abort.signal,timeout:600000,env:isolatedPythonEnv({HF_HUB_OFFLINE:'1'}),marker:{path:'.local-lab/training-runtime-active.json',jobId:job.id}});
  timings[mode]=Date.now()-start;
 }
 await verifyToolArtifacts(binding);
 result={jobId:job.id,run,model,binding,hashes,timings,setup:'Cached model and verified runtime; no download',adapterSHA256:createHash('sha256').update(await readFile(path.join(run,'adapter/adapters.safetensors'))).digest('hex')};
 await writeFile(path.join(run,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
} catch(e){cleanupUnconfirmed=e.code==='LOCAL_PROCESS_CLEANUP_UNCONFIRMED';status=abort.signal.aborted?'cancelled':'failed';error=e.message;throw e;}
finally {
 const finished={...job,attempt,executor,status,error,result,finishedAt:Date.now()};
 await save('job:'+job.id,finished);
 if(!cleanupUnconfirmed)await device.finish(attempt,JSON.stringify(finished));
 process.removeListener('SIGINT',cancel);process.removeListener('SIGTERM',cancel);
}
