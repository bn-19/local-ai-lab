import {access} from 'node:fs/promises';
import path from 'node:path';
import {runLocalProcess} from './local-process.mjs';
import {trainingModel,smallTrainingModel,reviewedBase,writeTrainingModelRecord} from './tool-artifacts.mjs';
import {managedRuntimeStatus,trainingPython,inspectTrainingSetup,installTrainingRuntime,isolatedPythonEnv} from './managed-python.mjs';
import {verifiedWeights} from './verified-download.mjs';
export async function trainingRuntimeReady(options={}){try{await trainingPython(options);return true;}catch{return false;}}
async function modelFilesPresent(base=trainingModel){
  try {
    await Promise.all(Object.keys(base.files).map(name=>access(path.join(base.path,name))));
    return true;
  } catch (error) {
    if(error.code==='ENOENT')return false;
    throw error;
  }
}
// modelCached is the main (4B) model; smallModelCached is the smaller tuning
// base that Macs too small to tune the 4B use (lib/tuning-tiers.mjs).
export async function setupAvailability(){
  const [status,modelCached,smallModelCached]=await Promise.all([managedRuntimeStatus(),modelFilesPresent(),modelFilesPresent(smallTrainingModel)]);
  return {runtimeReady:status.ready,runtimeIdentity:status.spec.id,pythonAvailable:true,managedBootstrap:true,setupError:status.error??null,setupDownloadBytes:status.ready?0:status.spec.downloadBytes,modelCached,smallModelCached};
}
export function downloadChatWeights(signal,onProgress,base=trainingModel){
  const reviewed=reviewedBase(base);
  const filename='model.safetensors';
  const {size:sizeBytes,sha256}=reviewed.files[filename];
  const url=`https://huggingface.co/${reviewed.repository}/resolve/${reviewed.revision}/${filename}`;
  return verifiedWeights({url,sha256,sizeBytes},path.join(reviewed.path,filename),{
    signal,onProgress,timeout:20*60*1000,partialDirectory:path.join(reviewed.path,'.cache','local-lab'),resume:true,
  });
}
// The download script's fixed name for each reviewed base (an allowlist there too).
const downloadChoice=base=>base===smallTrainingModel?'qwen3-1.7b':'qwen3-4b';
// Both operations share one Device reservation and one ordered progress log.
export async function prepareRuntimeAndWeights(signal, progress, prepareRuntime, fetchWeights, base = trainingModel) {
  const siblings = new AbortController();
  const shared = AbortSignal.any([signal, siblings.signal]);
  shared.throwIfAborted();
  let runtimeStage = '', weightsStage = 'Preparing the selected local model';
  let previousStage, updates = Promise.resolve();
  function report() {
    const stage = [weightsStage, runtimeStage].filter(Boolean).join(' · ');
    if (!stage || stage === previousStage) return updates;
    previousStage = stage;
    updates = updates.then(() => { shared.throwIfAborted(); return progress(stage); });
    return updates;
  }
  const runtime = async () => {
    const installed = await prepareRuntime(shared, stage => { runtimeStage = stage; return report(); });
    runtimeStage = '';
    await report();
    return installed;
  };
  const weights = async () => {
    await fetchWeights(shared, bytes => {
      const totalMB = Math.floor(base.files['model.safetensors'].size / 1e6);
      const receivedMB = Math.floor(bytes / 1e6);
      weightsStage = `Downloading model weights · ${receivedMB} of about ${totalMB} MB received`;
      return report();
    });
    weightsStage = '';
    await report();
  };
  const pending = [runtime(), weights()];
  try {
    const [installed] = await Promise.all(pending);
    return installed;
  } catch (error) {
    siblings.abort(error);
    const results = await Promise.allSettled(pending);
    const cleanup = results.find(r => r.status === 'rejected' && r.reason?.code === 'LOCAL_PROCESS_CLEANUP_UNCONFIRMED');
    throw cleanup?.reason ?? error;
  }
}
export async function prepareTraining(signal,progress,{jobId='setup',base:chosen=trainingModel}={}){
  const base=reviewedBase(chosen);
  const [current,modelCached]=await Promise.all([inspectTrainingSetup(),modelFilesPresent(base)]);
  const install=(scope,report)=>installTrainingRuntime(current,scope,report,{jobId});
  let setup;
  if(modelCached){
    setup=await install(signal,progress);
  }else{
    const timeout=20*60*1000;
    setup=await prepareRuntimeAndWeights(signal,progress,async (scope,report)=>{
      const runtime=await install(scope,report);
      await report('Downloading model configuration');
      await runLocalProcess(runtime.spec.executable,['-I','scripts/download-training-model.py','--metadata-only','--model',downloadChoice(base)],{
        signal:scope,timeout,maxBuffer:8*1024*1024,env:isolatedPythonEnv(),
        marker:{path:'.local-lab/training-runtime-active.json',jobId},
      });
      return runtime;
    },(scope,report)=>downloadChatWeights(scope,report,base),base);
  }
  await progress('Verifying the downloaded model');signal.throwIfAborted();
  const model=await writeTrainingModelRecord(base);signal.throwIfAborted();
  return {...model,runtimeSetup:{identity:setup.spec.id,pythonVersion:setup.spec.python.version,pythonSHA256:setup.spec.python.sha256,downloadedBytes:setup.downloadedBytes,cacheReused:setup.cacheReused,receipt:setup.receipt}};
}
