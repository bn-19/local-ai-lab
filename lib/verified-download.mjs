import {createHash,randomUUID} from 'node:crypto';
import {constants,createReadStream} from 'node:fs';
import {link,lstat,mkdir,open,unlink} from 'node:fs/promises';
import path from 'node:path';

export async function privateDirectory(relative){
  const target=path.resolve(relative),root=path.resolve('.local-lab');
  if(target!==root&&!target.startsWith(root+path.sep))throw Error('Setup must stay inside app-owned local storage');
  let current=process.cwd();
  for(const part of path.relative(current,target).split(path.sep)){
    current=path.join(current,part);
    try{await mkdir(current,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
    const entry=await lstat(current);if(entry.isSymbolicLink()||!entry.isDirectory())throw Error('Setup directory must be a real app-owned directory');
  }
  return target;
}
export async function hashFile(file){
  const stat=await lstat(file);if(!stat.isFile()||stat.isSymbolicLink())throw Error('Expected a regular setup artifact');
  const hash=createHash('sha256');for await(const chunk of createReadStream(file,{highWaterMark:1024*1024}))hash.update(chunk);
  return {sha256:hash.digest('hex'),sizeBytes:stat.size};
}
export function validateDownloadPin(pin){
  const url=new URL(pin.url);
  if(url.protocol!=='https:'||url.username||url.password||!['github.com','files.pythonhosted.org'].includes(url.hostname)||!/^[a-f0-9]{64}$/.test(pin.sha256)||!Number.isSafeInteger(pin.sizeBytes)||pin.sizeBytes<1||pin.sizeBytes>300*1024*1024)throw Error('Invalid pinned setup download');
}
const setupHosts=['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com','files.pythonhosted.org'];
export function verifiedDownload(pin,destination,options){
  validateDownloadPin(pin);
  return download(pin,destination,setupHosts,options);
}
export function verifiedWeights(pin,destination,options){
  const url=new URL(pin.url);
  if (url.origin!=='https://huggingface.co' || url.search || url.username || url.password ||
      !/^\/[\w.-]+\/[\w.-]+\/resolve\/[a-f0-9]{40}\/[\w.-]+\.safetensors$/.test(url.pathname) ||
      !/^[a-f0-9]{64}$/.test(pin.sha256) || !Number.isSafeInteger(pin.sizeBytes) ||
      pin.sizeBytes<=0 || pin.sizeBytes>8*1024**3) throw Error('Invalid image model pin');
  return download(pin,destination,['huggingface.co','cas-bridge.xethub.hf.co','us.aws.cdn.hf.co'],options);
}
async function download(pin,destination,hosts,{signal,fetcher=fetch,timeout=10*60*1000,onProgress,partialDirectory,resume=false}={}){
  signal?.throwIfAborted();
  const directory=await privateDirectory(path.dirname(destination)),file=path.join(directory,path.basename(destination));
  try{const found=await hashFile(file);if(found.sha256!==pin.sha256||found.sizeBytes!==pin.sizeBytes)throw Error('Cached setup artifact failed verification; nothing executed');return {path:file,cacheReused:true,downloadedBytes:0};}catch(error){if(error.code!=='ENOENT')throw error;}
  const partialRoot=partialDirectory?await privateDirectory(partialDirectory):directory;
  const partial=path.join(partialRoot,path.basename(file)+'.partial-'+(resume?pin.sha256:randomUUID()));
  let handle,response,discard=false,owned=false;
  const scoped=AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(timeout)]);
  try{
    // The first-install helper exits before the Device worker can open this private partial.
    const flags=constants.O_RDWR|constants.O_CREAT|constants.O_NOFOLLOW|(resume?constants.O_APPEND:constants.O_EXCL);
    handle=await open(partial,flags,0o600);
    const stat=await handle.stat();
    if(!stat.isFile()||stat.nlink!==1)throw Error('Expected an app-owned partial download');
    owned=true;
    let offset=stat.size;
    if(offset>pin.sizeBytes){await handle.truncate(0);offset=0;}
    let bytes=offset;
    if(offset<pin.sizeBytes){
      response=await fetcher(pin.url,{signal:scoped,redirect:'follow',...(offset?{headers:{Range:'bytes='+offset+'-'}}:{})});
      if(!response.ok)throw Error('Setup download failed: HTTP '+response.status);
      const final=new URL(response.url||pin.url);
      if(final.protocol!=='https:'||!hosts.includes(final.hostname))throw Error('Setup download redirected outside the approved source');
      if(response.status===206){
        if(response.headers.get('content-range')!==`bytes ${offset}-${pin.sizeBytes-1}/${pin.sizeBytes}`){
          discard=true;throw Error('Setup download returned an unexpected byte range');
        }
      }else if(response.status===200){
        if(offset){await handle.truncate(0);offset=bytes=0;}
      }else throw Error('Unexpected setup download response');
      const advertised=response.headers.get('content-length');
      if(advertised&&Number(advertised)!==pin.sizeBytes-offset)throw Error('Setup download size does not match the pinned artifact');
    }
    let lastReported=offset;
    if(offset&&onProgress)await onProgress(offset);
    const hash=offset===0?createHash('sha256'):null;
    if(response)for await(const chunk of response.body){
      scoped.throwIfAborted();bytes+=chunk.length;
      if(bytes>pin.sizeBytes){discard=true;throw Error('Setup download exceeded the pinned size');}
      await handle.writeFile(chunk);hash?.update(chunk);
      if(onProgress&&bytes-lastReported>=50_000_000&&bytes<pin.sizeBytes){
        await onProgress(bytes);lastReported=bytes;
      }
    }
    if(bytes!==pin.sizeBytes)throw Error('Setup download checksum or size mismatch; nothing executed');
    const digest=hash?hash.digest('hex'):(await hashFile(partial)).sha256;
    if(digest!==pin.sha256){discard=true;throw Error('Setup download checksum or size mismatch; nothing executed');}
    await handle.close();handle=null;scoped.throwIfAborted();
    // Publish only verified bytes; link cannot replace an existing destination.
    await link(partial,file);discard=true;
    if(onProgress)await onProgress(bytes);
    return {path:file,cacheReused:false,downloadedBytes:bytes-offset};
  }finally{
    await handle?.close();try{await response?.body?.cancel();}catch{}
    if(owned&&(discard||!resume))await unlink(partial).catch(error=>{if(error.code!=='ENOENT')throw error;});
  }
}
