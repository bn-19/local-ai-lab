import {randomUUID} from 'node:crypto';
import {state,save} from './actors.mjs';
import {profileKinds,checkedPreferences,profileInstructions,profileHash,frozenProfileCases,checkedProfileExamples,promotionAllowed} from './profile-policy.mjs';
import {trainingModel} from './tool-artifacts.mjs';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export function getProfile(records,id) {
 if(!uuid.test(id)||!records['profile:'+id]||records['profile:'+id].deletedAt)throw Error('Profile unavailable in this account.');
 return records['profile:'+id];
}
export const profileModel={id:trainingModel.repository,revision:trainingModel.revision,runtime:'mlx',context:8192};
export function profileSnapshot(profile) {
 return {id:profile.id,name:profile.name,kind:profile.kind,revision:profile.revision,preferences:profile.preferences,activeVersion:profile.activeVersion,binding:profile.binding??null};
}
export async function editProfile(id,input,enqueue,cancel) {
 const records=await state();let profile=id?getProfile(records,id):null;
 if(!input||input.approved!==true)throw Error('Review and explicitly approve this profile change.');
 if(profile && input.revision!==profile.revision)throw Error('Profile changed. Reopen it before saving.');
 if(!profile) {
  if(!profileKinds[input.kind]||typeof input.name!=='string'||!input.name.trim()||input.name.length>60)throw Error('Name the profile and choose its type.');
  profile={id:randomUUID(),name:input.name.trim(),kind:input.kind,revision:0,preferences:{},examples:[],versions:[],activeVersion:'original',binding:null,adaptationEnabled:false};
 }
 const pending=Object.values(records).filter(j=>j?.kind==='profile-adapt'&&j.payload.profileId===profile.id&&['queued','running'].includes(j.status));
 const action=input.action||'preferences';
 if(pending.length && (['examples','train'].includes(action)||(action==='adaptation'&&input.enabled)))throw Error('Wait for or stop the existing profile update.');
 if(action==='preferences') {
  const preferences=checkedPreferences(profile.kind,input.preferences);
  if(id && Object.entries(preferences).every(([key,value])=>profile.preferences?.[key]===value))return profile;
  // A changed preference invalidates old examples and adapters, never reuses stale teaching.
  profile={...profile,preferences,revision:profile.revision+1,examples:[],binding:null,activeVersion:'original',lastBatch:null};
 } else if(action==='examples') {
  if(profile.kind==='image')throw Error('Image weight adaptation is unsupported by the reviewed runtime.');
  if(input.containsPrivateMaterial!==false||input.sourceChatId!==undefined||input.reviewedCorrections!==true)throw Error('Approve standalone, sanitized examples. Chat transcripts and private turns are not collected.');
  const examples=checkedProfileExamples(profile,input.examples);
  if(profile.examples.length+examples.length>24)throw Error('This private slice supports 24 approved examples per preference revision.');
  profile={...profile,examples:[...profile.examples,...examples.map(p=>({...p,approvedAt:Date.now(),preferenceRevision:profile.revision}))]};
 } else if(action==='adaptation') {
  if(typeof input.enabled!=='boolean'||(input.enabled&&profile.kind==='image'))throw Error('Image weight adaptation is unsupported; choose a text profile.');
  profile={...profile,adaptationEnabled:input.enabled};
 } else if(action==='restore') {
  if(input.version==='original')profile={...profile,binding:null,activeVersion:'original'};
  else {
   const version=profile.versions.find(v=>v.id===input.version&&v.promoted&&v.revision===profile.revision);
   if(!version)throw Error('Only previously accepted weights for these preferences can be restored.');
   const {verifyToolArtifacts}=await import('./tool-artifacts.mjs');
   await verifyToolArtifacts(version.binding);profile={...profile,binding:version.binding,activeVersion:version.id};
  }
 } else if(action!=='train')throw Error('Unknown profile action.');
 if(['preferences','restore'].includes(action)||!profile.adaptationEnabled)for(const job of pending)await cancel(job.id,'Profile changed or adaptation disabled; explicit retry required.');
 await save('profile:'+profile.id,profile);
 if(profile.adaptationEnabled&&['examples','adaptation','train'].includes(action)&&profile.examples.length>=6) {
  const batch=profileHash([profile.revision,profile.preferences,profile.examples,profile.activeVersion]);
  if(pending.length)throw Error('Wait for or stop the existing profile update.');
  if(profile.lastBatch===batch&&action!=='train')return profile;
  const job=await enqueue('profile-adapt',null,{profileId:profile.id,revision:profile.revision,batch},false,1500);
  profile={...profile,lastBatch:batch,lastJobId:job.id};await save('profile:'+profile.id,profile);
 }
 return profile;
}
export async function runProfileAdaptation(job,signal,progress) {
 const {verifyToolArtifacts,bindToolArtifacts,writeTrainingModelRecord}=await import('./tool-artifacts.mjs');
 let profile=getProfile(await state(),job.payload.profileId);
 if(!profile.adaptationEnabled||profile.revision!==job.payload.revision||profile.examples.length<6||profile.kind==='image')throw Error('Profile adaptation is disabled, insufficient or changed.');
 const {machine}=await (await import('./health.mjs')).health();
 if(machine.memoryGB<24||machine.availableMemoryGB<8||machine.freeDiskGB<8)throw Error('Training needs 24 GB memory, 8 GB available and 8 GB free disk.');
 const {setupAvailability}=await import('./tool-setup.mjs');const available=await setupAvailability();
 if(!available.modelCached||!available.runtimeReady)throw Error('Approved cached MLX model/runtime required. No download was authorized.');
 const model=await writeTrainingModelRecord();
 if(profile.binding)await verifyToolArtifacts(profile.binding);
 const {chatInstructions}=await import('./general-conversation.mjs');
 const final=frozenProfileCases(profile), system=chatInstructions+' '+profileInstructions(profile);
 const examples=profile.examples.map((p,i)=>({id:'approved-'+i,request:p.request,expected:{text:p.response}}));
 const data={train:examples.slice(0,-1),valid:examples.slice(-1),final};
 const {runFineTune}=await import('./finetune.mjs');
 const result=await runFineTune(job,signal,progress,{recipe:'personal-profile',data,system,iterations:40,requireCriticalGate:true,baselineAdapter:profile.binding?.adapter?.path});
 const promoted=promotionAllowed(result,final);signal.throwIfAborted();
 const binding=await bindToolArtifacts({...result,selected:'adapter'}, {kind:'personal-profile',preferences:profileHash(profile.preferences)});
 const {workspaceChange,keepStorageReferences}=await import('./account-workspace.mjs');
 return workspaceChange(async()=>{
  const current=getProfile(await state(),profile.id);
  if(!current.adaptationEnabled||current.revision!==profile.revision||current.activeVersion!==profile.activeVersion)throw Error('Profile changed during training. Candidate was not activated.');
  signal.throwIfAborted();
  const version={id:job.id,revision:profile.revision,promoted,binding,result,heldoutHash:profileHash(final),createdAt:Date.now()};
  const updated={...current,versions:[...current.versions,version],...(promoted?{binding,activeVersion:job.id}:{})};
  await save('profile:'+profile.id,updated);
  await keepStorageReferences(await state(),['profile:'+profile.id],true);
  return {profileId:profile.id,promoted,baseScore:result.baseline.score,candidateScore:result.adapted.score,total:final.length,adapterSHA256:result.adapterSHA256,activeVersion:updated.activeVersion};
 });
}
export async function applyProfileBinding(binding,profile) {
 if(!profile?.binding)return binding;
 const {verifyToolArtifacts,fingerprint}=await import('./tool-artifacts.mjs');
 await verifyToolArtifacts(profile.binding);
 if(profile.binding.base.fingerprint!==binding.base.fingerprint)throw Error('Profile base model changed. Restore original weights.');
 const value={base:binding.base,adapter:profile.binding.adapter,harness:binding.harness};return {...value,fingerprint:fingerprint(value)};
}
