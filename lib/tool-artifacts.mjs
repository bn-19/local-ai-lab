import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {readFile, readdir, lstat, realpath, mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';

// Public Hub metadata checked at this exact revision, never a moving model tag.
export const trainingModel = Object.freeze({
  repository:'mlx-community/Qwen3-4B-4bit', revision:'4dcb3d101c2a062e5c1d4bb173588c54ea6c4d25',
  path:'.local-lab/models/qwen3-4b-mlx', license:'Apache-2.0', downloadGB:2.3,
  // Qwen3-4B model card and config.json; the MLX worker still caps chats at 8192 (lib/context-window.mjs).
  contextSpec:Object.freeze({maxContext:32768,layers:36,kvHeads:8,headDim:128,weightsGB:2.3,source:'https://huggingface.co/Qwen/Qwen3-4B'}),
  files:{
    'added_tokens.json':{blob:'b54f9135e44c1e81047e8d05cb027af8bc039eed',size:707},
    'config.json':{blob:'032ad326a0daaaeeec00f2a585262acf5f692861',size:937},
    'merges.txt':{blob:'31349551d90c7606f325fe0f11bbb8bd5fa0d7c7',size:1671853},
    'model.safetensors':{sha256:'e240c0bdc0ebb0681bf0da0f98d9719fd6ebe269a3633f81542c13e81345651d',size:2263022529},
    'model.safetensors.index.json':{blob:'07e230a328dd17a09d96ee045d49b27596656aff',size:63924},
    'special_tokens_map.json':{blob:'ac23c0aaa2434523c494330aeb79c58395378103',size:613},
    'tokenizer.json':{sha256:'aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4',size:11422654},
    'tokenizer_config.json':{blob:'7345216a0785dc7086e8c245b2a9d3896ce2b756',size:9706},
    'vocab.json':{blob:'4783fe10ac3adce15ac8f358ef5462739852c569',size:2776833},
  },
});
// A smaller reviewed MLX base for Macs whose memory can't fit the 4B for
// tuning (8 GB Macs). Qwen's own 4-bit MLX conversion, pinned like the 4B:
// public Hub metadata checked at this exact revision.
export const smallTrainingModel = Object.freeze({
  repository:'Qwen/Qwen3-1.7B-MLX-4bit', revision:'21457c6f51ed54a7c16e988c0844db973815c137',
  path:'.local-lab/models/qwen3-1.7b-mlx', license:'Apache-2.0', downloadGB:0.95,
  // Qwen3-1.7B model card and config.json; the MLX worker still caps chats at 8192 (lib/context-window.mjs).
  contextSpec:Object.freeze({maxContext:32768,layers:28,kvHeads:8,headDim:128,weightsGB:0.91,source:'https://huggingface.co/Qwen/Qwen3-1.7B'}),
  files:{
    'config.json':{blob:'1fc405c0365e0dcd2b1fb972507c223cac658731',size:988},
    'merges.txt':{blob:'31349551d90c7606f325fe0f11bbb8bd5fa0d7c7',size:1671853},
    'model.safetensors':{sha256:'42e688d626b3e144bf721af7517a82f3ea7e97bb5764fef1c89942bf9165072a',size:914316100},
    'model.safetensors.index.json':{blob:'3ad5aa3283b4972e2a17a279e9b6624662105c62',size:49731},
    'tokenizer.json':{sha256:'aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4',size:11422654},
    'tokenizer_config.json':{blob:'e4e4f1f9934095ae20cefe91f092950e60d6fd06',size:8311},
    'vocab.json':{blob:'4783fe10ac3adce15ac8f358ef5462739852c569',size:2776833},
  },
});
/** Every reviewed MLX base, strongest first. */
export const mlxBases = Object.freeze([trainingModel, smallTrainingModel]);
/** The reviewed base for a bound model ({id|repository, revision}), or null. */
export function mlxBaseFor(model) {
  const id = model?.repository ?? model?.id;
  return mlxBases.find(base => base.repository === id && (model?.revision == null || base.revision === model.revision)) ?? null;
}
/** The reviewed base for a bound model; throws for anything unreviewed. */
export function reviewedBase(model) {
  const base = mlxBaseFor(model);
  if (!base) throw Error('Unreviewed base model');
  return base;
}
/** The base a chat trains: its reviewed base, or the default 4B for a model that is not a reviewed MLX repository. */
export function trainingBaseFor(model) {
  const id = model?.repository ?? model?.id;
  return mlxBases.some(base => base.repository === id) ? reviewedBase(model) : trainingModel;
}
export const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export async function ownedPath(relative, prefix='.local-lab') {
  const root=path.resolve(prefix), target=path.resolve(relative);
  if(!target.startsWith(root+path.sep))throw Error('Artifact must be in local app storage');
  // Reject symlinks in every component, including the storage directory itself.
  const parts=path.relative(process.cwd(),target).split(path.sep);let at=process.cwd();
  for(const part of parts){at=path.join(at,part);if((await lstat(at)).isSymbolicLink())throw Error('Artifact symlinks are unsupported');}
  if(await realpath(target)!==target)throw Error('Artifact escaped local app storage');
  return target;
}
export async function fileIdentity(file, {gitBlob = true} = {}) {
  const target = await ownedPath(file), stat = await lstat(target);
  if (!stat.isFile()) throw Error('Expected a regular artifact file');
  const sha = createHash('sha256');
  const blob = gitBlob ? createHash('sha1').update(`blob ${stat.size}\0`) : null;
  for await (const bytes of createReadStream(target, {highWaterMark: 1024 * 1024})) {
    sha.update(bytes);
    blob?.update(bytes);
  }
  return {sha256: sha.digest('hex'), ...(blob && {blob: blob.digest('hex')}), size: stat.size};
}
// Only the pinned, multi-GB base weights use this process-local digest cache.
// Directory containment is checked on every use. Replacement, edits (including
// ones that restore the old mtime), and relaunch all require a new full hash.
let lastWeights;
export async function baseWeightIdentity(file) {
  const target = await ownedPath(file);
  async function fileVersion() {
    const info = await lstat(target, {bigint:true});
    if (!info.isFile()) throw Error('Expected regular model weights');
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join('/');
  }
  const version = await fileVersion();
  if (lastWeights?.target === target && lastWeights.version === version) return {...lastWeights.identity};
  const identity = await fileIdentity(target, {gitBlob:false});
  if (version !== await fileVersion()) throw Error('Model weights changed during verification. Retry.');
  lastWeights = {target, version, identity};
  return {...identity};
}
export async function verifyTrainingBase(model=trainingModel) {
  const reviewed=reviewedBase(model);
  const base=await ownedPath(reviewed.path);
  const extras=(await readdir(base)).filter(name=>!Object.hasOwn(reviewed.files,name)&&!['README.md','.cache'].includes(name));
  if(extras.length)throw Error('Unreviewed base model files: '+extras.join(', '));
  const files={};
  for(const [name,expected] of Object.entries(reviewed.files)){
    const file=path.join(reviewed.path,name);
    const actual=name==='model.safetensors'?await baseWeightIdentity(file):await fileIdentity(file,{gitBlob:Boolean(expected.blob)});
    if(actual.size!==expected.size||(expected.sha256?actual.sha256!==expected.sha256:actual.blob!==expected.blob))throw Error('Base model integrity check failed: '+name);
    files[name]={sha256:actual.sha256,size:actual.size};
  }
  const identity={repository:reviewed.repository,revision:reviewed.revision,path:reviewed.path,files};
  return {...identity,fingerprint:fingerprint(identity)};
}
export async function bindToolArtifacts(result, harness) {
  if(!mlxBaseFor(result.model)||!result.model.revision)throw Error('Training result base mismatch');
  const base=await verifyTrainingBase(result.model);
  if(result.model.repository!==base.repository||result.model.revision!==base.revision)throw Error('Training result base mismatch');
  let adapter=null;
  if(result.selected==='adapter'){
    const directory=path.dirname(result.adapterPath);
    if(!path.resolve(directory).startsWith(path.resolve('.local-lab/finetune')+path.sep))throw Error('Invalid adapter location');
    const files={};
    for(const name of ['adapters.safetensors','adapter_config.json'])files[name]=await fileIdentity(path.join(directory,name));
    if(files['adapters.safetensors'].sha256!==result.adapterSHA256)throw Error('Training adapter changed');
    adapter={path:directory,files};
  }
  const binding={base,adapter,harness};
  return {...binding,fingerprint:fingerprint(binding)};
}
export async function verifyToolArtifacts(binding) {
  const {fingerprint:recorded,...value}=binding;
  if(fingerprint(value)!==recorded)throw Error('Saved tool binding changed');
  const actual=await verifyTrainingBase(binding.base);
  if(actual.fingerprint!==binding.base.fingerprint)throw Error('Saved base model changed');
  if(binding.adapter)for(const [name,expected] of Object.entries(binding.adapter.files)){
    const file=await fileIdentity(path.join(binding.adapter.path,name));
    if(file.sha256!==expected.sha256||file.size!==expected.size)throw Error('Saved adapter changed: '+name);
  }
  return binding;
}
export async function writeTrainingModelRecord(base=trainingModel) {
  const model=await verifyTrainingBase(base);
  await mkdir('.local-lab/finetune',{recursive:true});
  await writeFile('.local-lab/finetune/model.json',JSON.stringify(model,null,2),{mode:0o600});
  return model;
}
