import {element as el} from './dashboard.js';
const choose=(select,value)=>{for(const option of select.options)option.selected=false;const option=[...select.options].find(o=>o.value===value);if(option)option.selected=true;};
export function personalProfiles(api,{changed=()=>{}}={}) {
 let snapshot={},selected='',record=null,locked=false,busy=false,stamp=0;
 const picker=el('select',{'aria-label':'Personal profile'},el('option',{value:''},'Default · no personal profile'));
 const caption=el('p',{class:'muted'},'Optional preferences for this chat. A fresh chat never inherits a profile automatically.');
 const name=el('input',{'aria-label':'Profile name',maxlength:60,placeholder:'Name this profile'});
 const kind=el('select',{'aria-label':'Profile type'});
 const fields=el('div',{class:'profile-fields'}), status=el('p',{role:'status',class:'profile-status'}),message=el('p',{role:'alert'});
 const save=el('button',{type:'button',class:'secondary'},'Approve and save preferences');
 const enabled=el('input',{type:'checkbox','aria-label':'Allow background weight updates'});
 const toggle=el('button',{type:'button',class:'secondary'},'Save adaptation choice');
 const request=el('textarea',{'aria-label':'Reviewed example request',maxlength:600,placeholder:'Sanitized example request'});
 const response=el('textarea',{'aria-label':'Reviewed preferred answer',maxlength:500,placeholder:'Reviewed preferred answer'});
 const approved=el('input',{type:'checkbox','aria-label':'Approve sanitized example'});
 const add=el('button',{type:'button',class:'secondary'},'Approve example');
 const examples=el('ol',{class:'profile-examples'});
 const train=el('button',{type:'button',class:'secondary'},'Review and retry weight update');
 const stop=el('button',{type:'button',class:'secondary'},'Stop weight update');
 const versions=el('select',{'aria-label':'Restore profile version'}), restore=el('button',{type:'button',class:'secondary'},'Restore selected weights');
 const adaptation=el('section',{},el('h3',{},'Optional weight updates'),el('p',{class:'muted'},'Off by default. Approve only reusable, sanitized examples below. No chats, private turns, files or code repositories are collected. A foreground reply stops background training; interrupted work requires an explicit retry.'),el('label',{},enabled,' Allow background weight updates'),toggle,status,examples,request,response,el('label',{},approved,' I reviewed this example and removed private facts, artifacts and unrelated code.'),add,train,stop,versions,restore);
 const fresh=el('button',{type:'button',class:'text-button'},'Create another profile');
 const editor=el('details',{class:'profile-editor'},el('summary',{},'Personal profile settings'),name,kind,fields,save,fresh,adaptation,message);
 const data=el('select',{'aria-label':'Reporting CSV'}),column=el('select',{'aria-label':'Reporting column'}),upload=el('input',{type:'file',accept:'.csv','aria-label':'Upload reporting CSV'});
 const reporting=el('section',{class:'profile-report',hidden:true},el('p',{},'CSV summary · validated calculations, never model-generated numbers'),upload,data,column);
 const element=el('section',{class:'personal-profiles',hidden:true},el('label',{},'Use in this chat ',picker),caption,editor,reporting);
 function profile(){return snapshot.profiles?.find(p=>p.id===selected)||null;}
 function populateFields(type,preferences={}) {
  fields.replaceChildren();
  for(const [key,choices] of Object.entries(snapshot.profileKinds?.[type]?.fields||{})){
   const select=el('select',{'aria-label':'Preference '+key,'data-preference':key},...choices.map(value=>el('option',{value},value)));
   choose(select,preferences[key]||choices[0]);fields.append(el('label',{},key+' ',select));
  }
 }
 function edit(p) {
  record=p;name.value=p?.name||'';choose(kind,p?.kind||Object.keys(snapshot.profileKinds||{})[0]||'');
  name.disabled=kind.disabled=Boolean(p);populateFields(kind.value,p?.preferences);enabled.checked=p?.adaptationEnabled===true;
  request.value=response.value='';approved.checked=false;renderStatus();
 }
 function renderStatus(){
  const p=record&&snapshot.profiles?.find(p=>p.id===record.id)||record;
  if(p)record=p;
  const job=snapshot.jobs?.find(j=>j.id===p?.lastJobId),active=['queued','running'].includes(job?.status);
  adaptation.hidden=!p;reporting.hidden=(locked?.personalProfile||profile())?.kind!=='reporting';
  const count=p?.examples?.length||0,latest=p?.versions?.at(-1);
  status.textContent=!p?'':p.kind==='image'?'Prompt/style conditioning only. Image weight adaptation is unsupported.':`${count} approved examples · ${p.adaptationEnabled?'Adaptation enabled':'Adaptation disabled'}${count<6?' · at least 6 needed':''}. Active: ${p.activeVersion==='original'?'original weights':p.activeVersion.slice(0,8)}.${job?' '+job.status+': '+(job.error||job.stage):''}${latest?' Last comparison: '+latest.result.baseline.score+'/'+latest.result.total+' current, '+latest.result.adapted.score+'/'+latest.result.total+' candidate. '+(latest.promoted?'Candidate accepted.':'Retained previous weights.'):''}`;
  examples.replaceChildren(...(p?.examples||[]).map(pair=>el('li',{},pair.request+' → '+pair.response)));
  const old=versions.value;versions.replaceChildren(el('option',{value:'original'},'Original weights'),...(p?.versions||[]).filter(v=>v.promoted&&v.revision===p.revision).map(v=>el('option',{value:v.id},'Accepted '+v.id.slice(0,8))));choose(versions,[...versions.options].some(o=>o.value===old)?old:'original');
  for(const control of [enabled,toggle,request,response,approved,add,train])control.disabled=busy||!p||p.kind==='image';
  add.disabled=add.disabled||!approved.checked||!request.value.trim()||!response.value.trim()||active;
  train.disabled=train.disabled||!p?.adaptationEnabled||count<6||active;
  stop.hidden=!active;stop.disabled=busy;save.disabled=busy;restore.disabled=busy||!p;fresh.disabled=busy;picker.disabled=Boolean(locked)||busy;
 }
 async function action(path,body){
  if(busy||element.hidden)return;busy=true;message.textContent='';renderStatus();const epoch=stamp;
  try{const result=await api.post(path,body);if(epoch!==stamp)return;
   const state=await api.get('/api/state');if(epoch!==stamp)return;update(state,locked);if(state.profiles?.some(p=>p.id===result.id)){selected=result.id;choose(picker,selected);edit(result);changed();}
  }catch(error){if(epoch===stamp)message.textContent=error.message;}
  finally{if(epoch===stamp){busy=false;renderStatus();}}
 }
 const mutate=body=>record&&action('/api/profiles/'+record.id,{revision:record.revision,approved:true,...body});
 picker.addEventListener('change',()=>{selected=picker.value;edit(profile());changed();renderStatus();});
 kind.addEventListener('change',()=>populateFields(kind.value));
 save.addEventListener('click',()=>action('/api/profiles'+(record?'/'+record.id:''),{approved:true,revision:record?.revision,name:name.value,kind:kind.value,preferences:Object.fromEntries([...fields.querySelectorAll('select')].map(s=>[s.dataset.preference,s.value]))}));
 fresh.addEventListener('click',()=>edit(null));
 toggle.addEventListener('click',()=>mutate({action:'adaptation',enabled:enabled.checked}));
 for(const field of [request,response,approved])field.addEventListener('input',renderStatus);
 add.addEventListener('click',()=>{if(approved.checked)void mutate({action:'examples',reviewedCorrections:true,containsPrivateMaterial:false,examples:[{request:request.value,response:response.value}]});});
 train.addEventListener('click',()=>mutate({action:'train'}));
 stop.addEventListener('click',()=>action('/api/jobs/'+record.lastJobId+'/cancel',{}));
 restore.addEventListener('click',()=>mutate({action:'restore',version:versions.value}));
 function columns(){const selectedData=snapshot.datasets?.find(d=>d.id===data.value);column.replaceChildren(...(selectedData?.columns||[]).filter(c=>/^(?:U?TINYINT|U?SMALLINT|U?INTEGER|U?BIGINT|HUGEINT|FLOAT|DOUBLE|DECIMAL)/.test(c.type)).map(c=>el('option',{value:c.name},c.name)));choose(column,column.options[0]?.value);}
 data.addEventListener('change',columns);
 upload.addEventListener('change',async()=>{if(!upload.files?.[0])return;const epoch=stamp;try{const dataset=await api.upload(upload.files[0]);if(epoch!==stamp)return;update(await api.get('/api/state'),locked);choose(data,dataset.id);columns();}catch(error){if(epoch===stamp)message.textContent=error.message;}});
 function update(state={},task=null){
  snapshot=state;locked=task;
  element.hidden=!state.profileKinds||Object.keys(state.profileKinds).length===0;
  const key=JSON.stringify([state.profiles?.map(p=>[p.id,p.name]),state.profileKinds]);
  if(picker.dataset.options!==key){picker.dataset.options=key;picker.replaceChildren(el('option',{value:''},'Default · no personal profile'),...(state.profiles||[]).map(p=>el('option',{value:p.id},p.name+' · '+state.profileKinds?.[p.kind]?.label)));kind.replaceChildren(...Object.entries(state.profileKinds||{}).map(([k,v])=>el('option',{value:k},v.label)));if(!record){choose(kind,kind.options[0]?.value);populateFields(kind.value);}}
  if(task?.personalProfile){if(record?.id!==task.personalProfile.id)edit(snapshot.profiles?.find(p=>p.id===task.personalProfile.id)||null);selected=task.personalProfile.id;caption.textContent=task.personalProfile.name+' · saved preferences v'+task.personalProfile.revision+' · '+(task.personalProfile.activeVersion==='original'?'original weights':'accepted tuned version')+'. Changes apply to fresh chats.';}
  else caption.textContent='Optional preferences only. New chats do not inherit transcripts or subjects. Default uses no profile.';
  if(!state.profiles?.some(p=>p.id===selected))selected='';choose(picker,selected);
  const previous=data.value,oldColumn=column.value;data.replaceChildren(el('option',{value:''},'Choose a CSV'),...(state.datasets||[]).map(d=>el('option',{value:d.id},d.name)));choose(data,previous);columns();if([...column.options].some(o=>o.value===oldColumn))choose(column,oldColumn);
  renderStatus();
 }
 function reset(clear=false){stamp++;busy=false;selected='';record=null;if(clear)snapshot={};choose(picker,'');editor.open=false;message.textContent='';request.value=response.value='';approved.checked=false;choose(data,'');column.replaceChildren();update(snapshot,null);edit(null);}
 return {element,update,reset,selected:()=>profile(),input:()=>({...(profile()?{profileId:selected}:{}),...(!reporting.hidden&&data.value?{report:{datasetId:data.value,column:column.value}}:{})})};
}
