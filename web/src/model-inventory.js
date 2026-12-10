import {element as el,number} from './dashboard.js';
const size=bytes=>bytes>=1e9?`${number(bytes/1e9)} GB`:`${number(bytes/1e6)} MB`;
const exactSize=bytes=>`${Number(bytes).toLocaleString()} bytes (${size(bytes)})`;
export function storageInventoryView(api,{level=3}={}){
 const body=el('div',{},el('p',{},'Loading account storage…'));
 const status=el('p',{role:'status'});
 const panel=el('details',{},el('summary',{},'Model storage and ownership'),body,status);
 async function refresh(){
  body.replaceChildren(el('p',{},'Checking files on this Mac…'));
  try{
   const inventory=await api.get('/api/models/storage');if(!api.connected||!panel.isConnected)return;
   body.replaceChildren(el('p',{},`${exactSize(inventory.ownerBytes)} referenced by this account · ${exactSize(inventory.deviceBytes)} in model storage on this Mac.`),el('p',{},`${exactSize(inventory.reclaimableBytes)} can currently be reclaimed. ${exactSize(inventory.sharedBytes)} is shared; ${exactSize(inventory.protectedBytes)} is protected existing data.`),el('p',{},inventory.retention.policy));
   for(const artifact of inventory.artifacts){
    const remove=el('button',{class:'secondary',type:'button'},'Release storage reference');remove.disabled=!artifact.canRelease;
    const release=el('button',{class:'secondary',type:'button'},'Confirm release');
    const cancel=el('button',{class:'text-button',type:'button'},'Cancel');
    const confirmation=el('div',{hidden:true},el('p',{},
      `Release this account’s reference to ${artifact.name}? Your conversations stay saved. A future message may require downloading the weights again.`),release,cancel);
    remove.addEventListener('click',()=>{confirmation.hidden=false;remove.hidden=true;release.focus();});
    cancel.addEventListener('click',()=>{confirmation.hidden=true;remove.hidden=false;remove.focus();});
    release.addEventListener('click',async()=>{
      if(release.disabled)return;
      release.disabled=cancel.disabled=true;status.textContent='Releasing storage reference…';
      try{
        const result=await api.post('/api/models/storage/release',{artifactId:artifact.artifactId});
        status.textContent=result.deleted?`Reclaimed ${exactSize(result.reclaimedBytes)}.`:result.released
          ? 'Reference released. Other references still protect these files.'
          : 'Still in use. Finish the listed job or release the dependent artifact before retrying.';
        await refresh();
      }catch(error){status.textContent=error.message;release.disabled=cancel.disabled=false;}
    });
    const protection=artifact.protectedBy?.length?` · Protected: ${artifact.protectedBy.join(', ')}`:'';
    const location=artifact.path?el('details',{},el('summary',{},'Disk location'),el('code',{},artifact.path)):null;
    const breakdown=artifact.kind==='adapter'?el('p',{},`${exactSize(artifact.weightBytes)} adapter weights · ${exactSize(artifact.adapterBytes-artifact.weightBytes)} adapter configuration · ${exactSize(artifact.runBytes)} training and evaluation files`):null;
    body.append(el('div',{class:'task-row'},el('div',{},el('h'+level,{},artifact.name),el('p',{},`${artifact.onDisk?'On disk':'Missing'} · ${exactSize(artifact.bytes)} · ${exactSize(artifact.reclaimableBytes)} reclaimable now${artifact.shared?' · shared':''}${protection}`),breakdown,location,remove,confirmation)));
   }
   if(!inventory.artifacts.length)body.append(el('p',{},'This account has no saved model references.'));
   body.append(el('p',{class:'muted'},inventory.retention.note),el('button',{class:'secondary',type:'button',onClick:refresh},'Refresh storage'));
  }catch(error){if(api.connected)body.replaceChildren(el('p',{},'Storage inventory unavailable: '+error.message));}
 }
 let loaded=false;panel.addEventListener('toggle',()=>{if(panel.open&&!loaded){loaded=true;refresh();}});return panel;
}
export function modelInventoryView(api){
 const body=el('div',{},el('p',{},'Loading actual disk inventory…'));
 const panel=el('details',{},el('summary',{},'Saved models on this Mac'),body);
 async function refresh(){
  body.replaceChildren(el('p',{},'Checking saved models…'));
  try{
   const inventory=await api.get('/api/models/inventory');if(!api.connected||!panel.isConnected)return;
   body.replaceChildren(el('p',{},`${size(inventory.totalBytes)} of local model and run files · ${size(inventory.modelBytes)} base models · ${size(inventory.trainingArtifactsBytes)} training runs${inventory.otherBytes ? ' · '+size(inventory.otherBytes)+' other stored files' : ''}`),el('p',{},inventory.retention.policy));
   for(const model of inventory.models)body.append(el('div',{class:'task-row'},el('div',{},el('h3',{},model.name),el('p',{},`${model.onDisk?'Installed':'Missing'} · ${size(model.bytes)} · ${model.purpose}`),el('details',{},el('summary',{},'Disk location'),el('code',{},model.path)))));
   for(const model of inventory.adapters)body.append(el('div',{class:'task-row'},el('div',{},el('h3',{},model.name),el('p',{},`${model.selected?'Selected':'Saved, not selected'} · ${model.onDisk?size(model.bytes):'Weights missing'} · ${model.baselineScore}/${model.total} → ${model.score}/${model.total}`),el('p',{},`Requires shared ${model.baseModel}. Run artifacts: ${size(model.runBytes)}. Last used: ${model.lastUsedAt?new Date(model.lastUsedAt).toLocaleString():'Not used for a live report yet'}.`),el('details',{},el('summary',{},'Disk location and checksum'),el('code',{},model.path),el('p',{},model.sha256)))));
   if(!inventory.adapters.length)body.append(el('p',{},'No standalone reporting adapters recorded.'));
   const first=el('details',{},el('summary',{},'What happens on the first request?'),el('p',{},inventory.firstRun.estimateNote));
   for(const estimate of inventory.firstRun.downloadOnlyEstimates)first.append(el('p',{},`${estimate.mbps} Mbps: about ${Math.ceil(estimate.ordinarySeconds/60)} minutes for the request model; ${Math.ceil(estimate.trainingSeconds/60)} minutes for both runtime copies. Download only.`));
   first.append(el('p',{},inventory.firstRun.trainingNote),el('p',{},`Measured training/evaluation runs on this Mac: ${inventory.firstRun.observedTrainingAndEvaluationSeconds.map(s=>(s/60).toFixed(1)+' min').join(', ')||'not measured'}.`),el('p',{},'Once downloaded, the base models are shared across adapters. Later requests reuse them. Saved weights do not expire automatically.'));
   body.append(first,el('p',{class:'muted'},inventory.retention.note),el('button',{class:'secondary',type:'button',onClick:refresh},'Refresh disk inventory'));
  }catch(e){if(api.connected)body.replaceChildren(el('p',{},'Inventory unavailable: '+e.message));}
 }
 let loaded=false;panel.addEventListener('toggle',()=>{if(panel.open&&!loaded){loaded=true;refresh();}});
 return panel;
}
