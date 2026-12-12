import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {modelFit,sizePreference} from './model-fit.mjs';
import {isVerifiedEntry,verifiedOnly,offeredForChat} from './model-tiers.mjs';
// Reviewed official Ollama artifacts, verified 2026-10-31. Budgets are conservative app estimates at 8192 context, not vendor minima.
// Adding a model is a data-only change: an entry here with its exact official manifest digest, sizes and license,
// plus the byte-identical manifest in lib/manifests/ (lib/model-download.mjs rejects any manifest whose SHA-256
// differs). Fit labels, the starter pick and the bigger-Mac preference (lib/model-fit.mjs) then use its budgets,
// and its minSystemMemoryGB and memoryBudgetGB decide which Macs are offered and prefer it (lib/mac-capability.mjs).
// starterSetup:'chat' marks the general model whose first-launch setup is the reviewed MLX chat download of the same base.
// Every entry must be verified (verified:true, verifiedOn, paramsB and the fields in lib/model-tiers.mjs). Entries that
// are not, or whose manifest file is missing or differs, are left out of `catalog`, so nothing can install, recommend,
// pick or download them.
export const catalogVersion='2026-10-31-v1';
const reviewedEntries=[
 {id:'qwen3:4b',name:'Qwen3 4B',verified:true,verifiedOn:'2026-10-31',paramsB:4,starterSetup:'chat',digest:'359d7dd4bcdab3d86b87d73ac27966f4dbb9f5efdfcc75d34a8764a09474fae7',runtime:'ollama',family:'qwen3',quantization:'Q4_K_M',downloadGB:2.497293931,memoryBudgetGB:6,diskBudgetGB:6,minSystemMemoryGB:8,context:8192,license:'Apache-2.0',modalities:['text'],structuredOutput:true,tasks:['text','document','csv','code'],specialty:'general',tuning:'Reviewed sales-reporting tools use a separate pinned MLX base.',source:'https://ollama.com/library/qwen3:4b',reason:'General text, document and structured analytics candidate; existing local analytics validation.',
  // Context sizing (lib/context-window.mjs): Qwen3-4B model card (32,768 tokens native) and config.json (36 layers, 8 KV heads, head_dim 128).
  contextSpec:{maxContext:32768,layers:36,kvHeads:8,headDim:128,weightsGB:2.497293931,source:'https://huggingface.co/Qwen/Qwen3-4B'}},
 {id:'qwen2.5-coder:1.5b',name:'Qwen2.5 Coder 1.5B',verified:true,verifiedOn:'2026-10-31',paramsB:1.5,digest:'d7372fd828518a4d38b1eb196c673c31a85f2ed302b3d1e406c4c2d1b64a0668',runtime:'ollama',family:'qwen2',quantization:'Q4_K_M',downloadGB:0.986062089,memoryBudgetGB:3,diskBudgetGB:3,minSystemMemoryGB:6,context:8192,license:'Apache-2.0',modalities:['text'],structuredOutput:true,tasks:['code','text','document','csv'],specialty:'code',tuning:'Unavailable: no reviewed training recipe for this base. Baseline execution supported.',source:'https://ollama.com/library/qwen2.5-coder:1.5b',reason:'Smaller instruction-tuned coding specialist; general text fallback under tighter resource/download budgets.',
  // Qwen2.5-Coder-1.5B-Instruct model card (32,768 tokens) and config.json (28 layers, 2 KV heads, 12 heads × 128 = 1536 hidden).
  contextSpec:{maxContext:32768,layers:28,kvHeads:2,headDim:128,weightsGB:0.986062089,source:'https://huggingface.co/Qwen/Qwen2.5-Coder-1.5B-Instruct'}},
];

// PLACEHOLDERS for bigger Macs (32 GB and up). NOT verified: digest, sizes, budgets, minimum memory and license review
// are unknown until checked on a Mac (docs/bigger-models-verification.md). They are never part of `catalog`, so the
// app behaves exactly as it does without them. paramsB is the size class from the model's name and only decides
// which tier would be offered the model once it is verified. To promote one: fill every null field from the
// verification, add the byte-identical manifest as lib/manifests/<id with : replaced by ->.json, set verified:true and
// verifiedOn, remove placeholder, and move it into reviewedEntries (promotePlaceholder in lib/model-tiers.mjs checks it).
const unverified={verified:false,placeholder:true,verifiedOn:null,digest:null,downloadGB:null,memoryBudgetGB:null,diskBudgetGB:null,minSystemMemoryGB:null,license:null,contextSpec:null,runtime:'ollama',modalities:['text'],structuredOutput:true,context:8192};
export const placeholderCatalog=Object.freeze([
 {...unverified,id:'qwen3:8b',name:'Qwen3 8B',paramsB:8,family:'qwen3',quantization:'Q4_K_M',tasks:['text','document','csv','code'],specialty:'general',tuning:'Unavailable until a reviewed MLX base and recipe exist.',source:'https://ollama.com/library/qwen3:8b',reason:'Placeholder: larger general model, pending verification. Which Macs get it will follow from its verified memory needs.'},
 {...unverified,id:'qwen3:14b',name:'Qwen3 14B',paramsB:14,family:'qwen3',quantization:'Q4_K_M',tasks:['text','document','csv','code'],specialty:'general',tuning:'Unavailable until a reviewed MLX base and recipe exist.',source:'https://ollama.com/library/qwen3:14b',reason:'Placeholder: larger general model, pending verification. Which Macs get it will follow from its verified memory needs.'},
 {...unverified,id:'qwen2.5-coder:7b',name:'Qwen2.5 Coder 7B',paramsB:7,family:'qwen2',quantization:'Q4_K_M',tasks:['code','text','document','csv'],specialty:'code',tuning:'Unavailable: no reviewed training recipe for this base.',source:'https://ollama.com/library/qwen2.5-coder:7b',reason:'Placeholder: larger coding model, pending verification. Which Macs get it will follow from its verified memory needs.'},
 // Mixture-of-experts: paramsB is the total (30B), which sets memory use; about 3B are active per token.
 {...unverified,id:'qwen3:30b-a3b',name:'Qwen3 30B A3B',paramsB:30,family:'qwen3moe',quantization:'Q4_K_M',tasks:['text','document','csv','code'],specialty:'general',tuning:'Unavailable until a reviewed MLX base and recipe exist.',source:'https://ollama.com/library/qwen3:30b-a3b',reason:'Placeholder: largest general model, pending verification. Which Macs get it will follow from its verified memory needs.'},
].map(entry=>Object.freeze(entry)));

/** The reviewed manifest for an entry, or null if it is missing. Never throws. */
export function manifestFile(entry){
 try{return readFileSync(new URL('./manifests/'+String(entry.id).replace(':','-')+'.json',import.meta.url));}catch{return null;}
}
/** A verified entry whose reviewed manifest exists and hashes to its pinned digest. */
export function installableEntry(entry,readManifest=manifestFile){
 if(!isVerifiedEntry(entry))return false;
 const bytes=readManifest(entry);
 return Boolean(bytes)&&createHash('sha256').update(bytes).digest('hex')===entry.digest;
}
// Everything listed in this file, verified or not (for checks and the verification doc).
export const catalogEntries=Object.freeze([...reviewedEntries,...placeholderCatalog]);
// The catalog every install, recommendation, starter pick and download uses: verified, installable entries only.
export const catalog=catalogEntries.filter(entry=>installableEntry(entry));
export function catalogModel(id){const m=catalog.find(m=>m.id===id);if(!m||!isVerifiedEntry(m))throw Error('Choose a reviewed catalog model');return m;}
export function textCapability(request) {
 const coding = /```|\b(?:coding|debug|python|javascript|typescript|sql|programming|algorithm|refactor|unit tests?|stack trace|regex|source code|code snippet|pseudocode)\b|\b(?:write|implement|explain|fix|review|generate)\s+(?:(?:a|an|the|this|some|my)\s+)?(?:code|function)\b/i;
 return coding.test(request) ? 'code' : 'text';
}
export function taskRequirements(input={}){
 if(typeof input.request!=='string'||input.request.trim().length<3||input.request.length>4000)throw Error('Describe the task in 3–4000 characters');
 let kind=input.inputKind??(input.documentId?'document':input.datasetId?'csv':textCapability(input.request));
 if(!['text','code','document','csv','image','audio','video'].includes(kind))throw Error('Unsupported input kind');
 const preferences={priority:'balanced',allowDownload:true,...input.preferences};
 if(!['balanced','speed','quality'].includes(preferences.priority)||typeof preferences.allowDownload!=='boolean'||(preferences.maxDownloadGB!==undefined&&(!Number.isFinite(preferences.maxDownloadGB)||preferences.maxDownloadGB<0)))throw Error('Invalid model preferences');
 return {kind,modality:['image','audio','video'].includes(kind)?kind:'text',structuredOutput:true,tools:input.requiresTools===true,preferences,classifier:'Deterministic task/input rules; no model download required'};
}
export function recommendModels(input,environment){
 const requirements=taskRequirements(input),{machine,runtimes,models=[]}=environment,prefs=requirements.preferences;
 const candidates=verifiedOnly(environment.catalog??catalog).map(model=>{
  const installed=models.find(m=>m.id===model.id&&m.digest.replace(/^sha256:/,'')===model.digest);
  const reasons=[];
  if(!model.modalities.includes(requirements.modality))reasons.push('This runner cannot interpret '+requirements.modality+' inputs');
  if(machine.platform!=='darwin'||machine.arch!=='arm64')reasons.push('This prototype currently supports Apple Silicon macOS only');
  if(machine.memoryGB<model.minSystemMemoryGB)reasons.push('Insufficient total memory including operating-system headroom');
  else if(!offeredForChat(model,machine))reasons.push('Needs more memory than this Mac has');
  if((machine.availableMemoryGB??machine.freeMemoryGB)<model.memoryBudgetGB)reasons.push('Insufficient estimated available memory for weights, working buffers and 8192-token context; close apps and retry');
  if(machine.freeDiskGB<(installed?0.5:model.diskBudgetGB))reasons.push('Insufficient free disk including download/staging headroom');
  if(!installed&&!prefs.allowDownload)reasons.push('Download disabled and reviewed artifact is not installed');
  if(!installed&&prefs.maxDownloadGB!==undefined&&model.downloadGB>prefs.maxDownloadGB)reasons.push('Exceeds requested download budget');
  if(requirements.tools)reasons.push('Tool execution unavailable');
  const fit=modelFit(model,machine,{installed:!!installed});
  let score=requirements.kind==='code'?(model.specialty==='code'?100:60):(model.specialty==='general'?100:45);
  if(prefs.priority==='speed')score+=model.specialty==='code'?70:0;
  // Bigger Macs prefer bigger reviewed models that still run well; speed keeps the smaller pick.
  else score+=sizePreference(model,fit,machine);
  if(prefs.priority==='quality')score+=model.specialty==='general'?20:0;
  if(installed)score+=5;
  return {...model,installed:!!installed,fit:fit.fit,fitLabel:fit.label,fitReason:fit.reason,compatible:reasons.length===0,setupRequired:!installed||!runtimes.ollama.ready,downloadRequiredGB:installed?0:model.downloadGB,score,reasons:reasons.length?reasons:[model.reason,`${model.memoryBudgetGB} GB working-memory budget including context; ${installed?'reuse verified cache':model.downloadGB+' GB download'}`]};
 }).sort((a,b)=>Number(b.compatible)-Number(a.compatible)||b.score-a.score);
 return {catalogVersion,requirements,machine,runtime:runtimes.ollama,selected:candidates.find(c=>c.compatible)??null,candidates,selectionBasis:'Recommended from reviewed catalog rules, not a measured best-model comparison',runtimeSetup:runtimes.ollama.ready?null:'Start the project-owned Ollama runtime with npm run runtime:ollama; runtime installation is a separate prerequisite.'};
}
