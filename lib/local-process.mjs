import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {writeFileSync} from 'node:fs';
import {readFile,unlink} from 'node:fs/promises';
import {terminateOwnedProcessGroup} from './process-groups.mjs';
import {beginDeviceProcess} from './device-processes.mjs';
// Resolve/reject only after close: callers retain the Device reservation until exit.
// A guarded launch runs after the durable intent. It returns start() directly
// so the guard is released after spawning, while monitoring continues to exit.
export async function runLocalProcess(command,args,{signal,timeout=120000,maxBuffer=1024*1024,env=process.env,killDelay=2000,marker,onStdoutLine,onOutput,guardLaunch}={}) {
 signal?.throwIfAborted();
 const owned = await beginDeviceProcess();
 if (owned) marker = undefined;
 const monitor = child => new Promise((resolve,reject)=>{
  let failure=null,tail='',bytes=0,killTimer,closed=false;
  const kill=sig=>{if(child.pid)try{process.kill(-child.pid,sig);}catch(error){if(error.code!=='ESRCH')failure??=error;}};
  const stop=error=>{if(failure)return;failure=error;if(closed)return;kill('SIGTERM');killTimer=setTimeout(()=>kill('SIGKILL'),killDelay);};
  const abort=()=>stop(signal.reason||Error('Local process cancelled'));
  const deadline=setTimeout(()=>stop(Error('Local process exceeded time limit')),timeout);
  signal?.addEventListener('abort',abort,{once:true});
  if(signal?.aborted)abort();
  const output=(chunk,inTail=true)=>{bytes+=chunk.length;if(inTail)tail=(tail+chunk.toString()).slice(-1500);if(bytes>maxBuffer)stop(Error('Local process output exceeded limit'));onOutput?.(chunk);};
  // Line-read stdout (a streamed reply preview) stays out of the failure
  // message, which is saved on the job: only stderr explains a failure then.
  child.stdout.on('data',chunk=>output(chunk,!onStdoutLine));child.stderr.on('data',output);
  let reports;
  if (onStdoutLine) {
    const lines = createInterface({input: child.stdout, crlfDelay: Infinity});
    reports = (async () => {
      for await (const line of lines) {
        if (!failure) await onStdoutLine(line);
      }
    })().catch(stop);
  }
  let registration;
  child.on('error',error=>{failure??=error;});
  child.on('close',async code=>{
   closed=true;
   clearTimeout(deadline);clearTimeout(killTimer);signal?.removeEventListener('abort',abort);
   await registration;
   await reports;
   try{
    if(child.pid){const cleanup=await terminateOwnedProcessGroup(child.pid);if(!cleanup.confirmedGone)throw Error('Owned process group still exists');}
   }catch(error){reject(Object.assign(Error('Local process cleanup could not be confirmed: '+error.message),{code:'LOCAL_PROCESS_CLEANUP_UNCONFIRMED'}));return;}
   try { await owned?.finished(); } catch (error) { reject(error); return; }
   if(marker&&child.pid)try{const saved=JSON.parse(await readFile(marker.path,'utf8'));if(saved.pid===child.pid&&saved.jobId===marker.jobId)await unlink(marker.path);}catch(error){if(error.code!=='ENOENT'){reject(error);return;}}
   if(failure)reject(failure);else if(code!==0)reject(Error(`Local process failed (${code}): ${tail}`));else resolve();
  });
  if (owned && child.pid) registration = owned.launched(child.pid).catch(stop);
  if(marker&&child.pid)try{writeFileSync(marker.path,JSON.stringify({pid:child.pid,jobId:marker.jobId}),{mode:0o600});}catch(error){stop(error);}
 });
 const start = () => {
  signal?.throwIfAborted();
  const child = spawn(command,args,{detached:true,stdio:['ignore','pipe','pipe'],env});
  return { completion: monitor(child) };
 };
 let started;
 try {
  started = guardLaunch ? await guardLaunch(start) : start();
 } catch (error) {
  await owned?.finished();
  throw error;
 }
 return started.completion;
}
