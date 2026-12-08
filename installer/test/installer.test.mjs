import http from 'node:http';
import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,writeFile,readFile,mkdir,cp,rm,stat,readdir,realpath} from 'node:fs/promises';import path from 'node:path';import os from 'node:os';import {execFileSync,spawn} from 'node:child_process';import net from 'node:net';import {createHash} from 'node:crypto';
import {assertPortsFree,ownedProcess,stopOwned,ensureActorSecret,waitForUI,retireOwned,acquireRuntimeTransition} from '../processes.mjs';
const repo=path.resolve(import.meta.dirname,'../..'),common=path.join(repo,'installer/macos/common.sh');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));async function until(fn){for(let i=0;i<150;i++){try{const v=await fn();if(v)return v;}catch{}await sleep(40);}throw Error('Timed out');}
async function temp(t){const d=await mkdtemp(path.join(os.tmpdir(),'local lab installer test '));t.after(()=>rm(d,{recursive:true,force:true}));return d;}
function shell(body,args=[]){return execFileSync('/bin/bash',['-c','. "$1"; '+body,'test',common,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']});}
test('archive checks reject wrong roots, links, hashes; preserve official relative Node links',async t=>{const d=await temp(t);await mkdir(path.join(d,'local-ai-lab'));await writeFile(path.join(d,'local-ai-lab/file'),'source');const tar=path.join(d,'source.tgz');execFileSync('tar',['-czf',tar,'-C',d,'local-ai-lab']);shell('check_archive "$2"; check_layout "$2" source',[tar]);assert.throws(()=>shell('check_layout "$2" node',[tar]));assert.throws(()=>shell('check_hash "$2" "$3"',[tar,'0'.repeat(64)]));shell('check_hash "$2" "$3"',[tar,createHash('sha256').update(await readFile(tar)).digest('hex')]);execFileSync('ln',['-s','/etc/passwd',path.join(d,'local-ai-lab/link')]);execFileSync('tar',['-czf',tar,'-C',d,'local-ai-lab']);assert.throws(()=>shell('check_layout "$2" source',[tar]));
 const n=path.join(d,'node-v22.23.4-darwin-arm64/bin');await mkdir(n,{recursive:true});execFileSync('ln',['-s','../lib/node_modules/npm/bin/npm-cli.js',path.join(n,'npm')]);execFileSync('tar',['-czf',tar,'-C',d,'node-v22.23.4-darwin-arm64']);shell('check_layout "$2" node',[tar]);execFileSync('ln',['-s','../../outside',path.join(n,'bad')]);execFileSync('tar',['-czf',tar,'-C',d,'node-v22.23.4-darwin-arm64']);assert.throws(()=>shell('check_layout "$2" node',[tar]));});
test('platform and missing dependency failures are explicit',()=>{assert.throws(()=>shell('uname(){ echo Linux; }; check_platform'));assert.throws(()=>shell('uname(){ if [ "$1" = -s ]; then echo Darwin; else echo x86_64; fi; }; check_platform'));assert.throws(()=>shell('uname(){ if [ "$1" = -s ]; then echo Darwin; else echo arm64; fi; }; sw_vers(){ echo 13.6; }; check_platform'));assert.throws(()=>shell('require_tools definitely_missing_local_lab_tool'));});
test('occupied ephemeral port is refused without disturbing its listener',async()=>{const s=net.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));try{await assert.rejects(assertPortsFree([s.address().port]),/already in use/);assert.equal(s.listening,true);}finally{await new Promise(r=>s.close(r));}});
test('owned process group cleanup leaves unrelated process alive',async()=>{const own=ownedProcess(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});const other=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});try{assert.deepEqual(await stopOwned([own]),[]);assert.doesNotThrow(()=>process.kill(other.pid,0));}finally{other.kill();}});
test('secret is reused with private permissions and invalid state preserved',async t=>{const d=await temp(t),f=path.join(d,'secret');const secret=await ensureActorSecret(f);assert.match(secret,/^[a-f0-9]{64}$/);assert.deepEqual(await Promise.all([ensureActorSecret(f),ensureActorSecret(f)]),[secret,secret]);assert.equal((await stat(f)).mode&0o777,0o600);await writeFile(f,'invalid');await assert.rejects(ensureActorSecret(f),/invalid/);assert.equal(await readFile(f,'utf8'),'invalid');});
async function fixture(t,setup=false){const d=await temp(t);await cp(path.join(repo,'installer'),path.join(d,'installer'),{recursive:true});await mkdir(path.join(d,'lib'));await cp(path.join(repo,'lib/runtime-ports.mjs'),path.join(d,'lib/runtime-ports.mjs'));await mkdir(path.join(d,'scripts'));await mkdir(path.join(d,'.local-lab'));const ports=[];for(let i=0;i<3;i++){const s=net.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));ports.push(s.address().port);await new Promise(r=>s.close(r));}let code=await readFile(path.join(d,'installer/launcher.mjs'),'utf8');code=code.replaceAll('[ports.api,ports.ollama,ports.actors]',JSON.stringify(ports));await writeFile(path.join(d,'installer/launcher.mjs'),code);await writeFile(path.join(d,'scripts/runtime.mjs'),"console.log('PRIVATE_TEST_SECRET');setInterval(()=>{},1000)");await writeFile(path.join(d,'scripts/setup-relay.mjs'),"import {writeFileSync} from 'node:fs';writeFileSync('setup-pid',String(process.pid));console.log('PRIVATE_SETUP_SECRET');setInterval(()=>{},1000)");if(!setup)await writeFile(path.join(d,'.local-lab/relay.json'),JSON.stringify({workspaceKey:'fixture',planner:{token:'fixture'},evaluator:{token:'fixture'}}));return d;}
test('launcher private logs, explicit stop, and session cleanup (fixture children only)',async t=>{const d=await fixture(t);const child=spawn(process.execPath,['installer/launcher.mjs','start','--no-open'],{cwd:d,stdio:['ignore','pipe','pipe']});let output='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);const done=new Promise(r=>child.once('close',r));try{await until(async()=>String(await readFile(path.join(d,'.local-lab/launcher/server.log'))).includes('PRIVATE_TEST_SECRET'));assert(!output.includes('PRIVATE_TEST_SECRET'));assert.equal((await stat(path.join(d,'.local-lab/launcher/server.log'))).mode&0o777,0o600);execFileSync(process.execPath,['installer/launcher.mjs','stop'],{cwd:d,timeout:15000});assert.equal(await done,0);await assert.rejects(stat(path.join(d,'.local-lab/launcher/session.json')),{code:'ENOENT'});}finally{if(child.exitCode===null)child.kill('SIGTERM');await done;}});
test('interrupt during first Relay setup cleans its owned child (offline consent fixture)',async t=>{const d=await fixture(t,true);const file=path.join(d,'installer/launcher.mjs');await writeFile(file,(await readFile(file,'utf8')).replace('async function question(text){','async function question(text){return true;'));const child=spawn(process.execPath,['installer/launcher.mjs','start','--no-open','--relay-consent'],{cwd:d,stdio:['ignore','pipe','pipe']});let output='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);const done=new Promise(r=>child.once('close',r));try{const pid=Number(await until(()=>readFile(path.join(d,'setup-pid'),'utf8')));child.kill('SIGINT');await until(()=>{try{process.kill(pid,0);return false;}catch(e){return e.code==='ESRCH';}});await done;assert(!output.includes('PRIVATE_SETUP_SECRET'));await assert.rejects(stat(path.join(d,'.local-lab/launcher/session.json')),{code:'ENOENT'});}finally{if(child.exitCode===null)child.kill('SIGTERM');await done;}});
test('offline full install handles spaces, immutable revision, preserves existing state and rejects hash mismatch',async t=>{
 const d=await temp(t),bundle=path.join(d,'bundle'),src=path.join(d,'local-ai-lab'),bin=path.join(d,'bin'),runtime=path.join(d,'runtime');await cp(path.join(repo,'installer'),path.join(bundle,'installer'),{recursive:true});for(const name of ['Start.command','Stop.command'])await cp(path.join(repo,'installer',name),path.join(bundle,name));await mkdir(path.join(src,'web'),{recursive:true});await mkdir(bin);await mkdir(runtime);for(const f of ['package-lock.json','web/package-lock.json','server.mjs'])await writeFile(path.join(src,f),'{}');for(const f of ['ollama','llama-server'])await writeFile(path.join(runtime,f),'fixture',{mode:0o700});await writeFile(path.join(runtime,'GO_LICENSE'),'retained license');const archive=path.join(bundle,'source.tar.gz'),ollama=path.join(d,'ollama.tgz');execFileSync('tar',['-czf',archive,'-C',d,'local-ai-lab']);execFileSync('tar',['-czf',ollama,'-C',runtime,'ollama','llama-server','GO_LICENSE']);const hash=async f=>createHash('sha256').update(await readFile(f)).digest('hex');const commit='a'.repeat(40);await writeFile(path.join(bundle,'release-manifest.json'),JSON.stringify({schemaVersion:1,source:{commit,sha256:await hash(archive)}}));const pins=JSON.parse(await readFile(path.join(repo,'installer/runtime-pins.json')));pins.ollama.sha256=await hash(ollama);await writeFile(path.join(bundle,'installer/runtime-pins.json'),JSON.stringify(pins));const curlStub = `#!/bin/bash
set -eu
while [ "$1" != --output ]; do shift; done
out=$2
echo "$$" > "$FIXTURE_OLLAMA.pid"
# The foreground ci must begin while this download is in flight.
for ((i=0;i<200;i++)); do
  [ -f "$FIXTURE_OLLAMA.npm" ] && break
  sleep .02
done
test -f "$FIXTURE_OLLAMA.npm"
if [ -f "$FIXTURE_OLLAMA.fail" ]; then exec /bin/sleep 10; fi
cp "$FIXTURE_OLLAMA" "$out"
`;
 const npmStub = `#!/bin/bash
set -eu
if [ "$1" = ci ]; then
  for ((i=0;i<200;i++)); do [ -f "$FIXTURE_OLLAMA.pid" ] && break; sleep .02; done
  test -f "$FIXTURE_OLLAMA.pid"
  touch "$FIXTURE_OLLAMA.npm"
  [ ! -f "$FIXTURE_OLLAMA.fail" ] || exit 3
elif [ "$*" = "--prefix web run build" ]; then
  printf '%s' "$VERCEL_GIT_COMMIT_SHA" > build-revision
else
  exit 4
fi
`;
 await writeFile(path.join(bin,'curl'),curlStub,{mode:0o700});
 await writeFile(path.join(bin,'npm'),npmStub,{mode:0o700});
 const destination=path.join(d,'Applications','Local Lab with spaces'),env={...process.env,PATH:bin+':'+path.dirname(process.execPath)+':'+process.env.PATH,FIXTURE_OLLAMA:ollama};const run=dest=>execFileSync('/bin/bash',[path.join(bundle,'installer/macos/install.sh'),'--dest',dest,'--no-launch'],{env,encoding:'utf8',stdio:['ignore','pipe','pipe']});run(destination);assert.equal(await readFile(path.join(destination,'build-revision'),'utf8'),commit);assert.equal(await readFile(path.join(destination,'.local-lab/runtime/GO_LICENSE'),'utf8'),'retained license');await writeFile(path.join(destination,'user-data'),'preserve me');assert.throws(()=>run(destination));assert.equal(await readFile(path.join(destination,'user-data'),'utf8'),'preserve me');const symlink=path.join(d,'linked');execFileSync('ln',['-s',destination,symlink]);assert.throws(()=>run(symlink));await rm(ollama+'.pid');await rm(ollama+'.npm');await writeFile(ollama+'.fail','');
 const failed=path.join(d,'npm failed');
 assert.throws(()=>run(failed),err=>err.status===3);
 const transferPid=Number(await readFile(ollama+'.pid','utf8'));
 assert.throws(()=>process.kill(transferPid,0),{code:'ESRCH'});
 await assert.rejects(stat(failed),{code:'ENOENT'});
 assert.equal((await readdir(d)).some(name=>name.startsWith('.local-lab-install.')),false);
 await rm(ollama+'.fail');
 await writeFile(path.join(bin,'node'),'#!/bin/sh\nexit 1\n',{mode:0o700});
 const nodeRoot='node-v22.23.4-darwin-arm64';
 await mkdir(path.join(d,nodeRoot,'bin'),{recursive:true});
 await writeFile(path.join(d,nodeRoot,'bin/node'),'#!/bin/sh\nexit 0\n',{mode:0o700});
 await writeFile(path.join(d,nodeRoot,'bin/npm'),npmStub,{mode:0o700});
 const bundledArchive=path.join(bundle,'node-runtime.tar.gz');
 execFileSync('tar',['-czf',bundledArchive,'-C',d,nodeRoot]);
 pins.node.sha256=await hash(bundledArchive);
 await writeFile(path.join(bundle,'installer/runtime-pins.json'),JSON.stringify(pins));
 const bundled=path.join(d,'fresh bundled install');
 assert.match(run(bundled),/Node runtime included with this Mac app/);
 assert.equal((await readFile(path.join(bundled,'.local-lab/installer/node-path'),'utf8')).trim(),await realpath(path.join(bundled,'.local-lab/runtime/node/bin/node')));
 await writeFile(bundledArchive,'corrupt bundled Node');
 const corruptNode=path.join(d,'bad bundled Node');
 assert.throws(()=>run(corruptNode),err=>String(err.stderr).includes('Checksum mismatch: node-runtime.tar.gz'));
 await assert.rejects(stat(corruptNode),{code:'ENOENT'});
 await writeFile(archive,'corrupt');const bad=path.join(d,'bad destination');assert.throws(()=>run(bad));await assert.rejects(stat(bad),{code:'ENOENT'});
});

async function httpFixture(t,handler){const server=http.createServer(handler);await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));return 'http://127.0.0.1:'+server.address().port+'/app/';}
test('UI readiness waits through non-200 responses until the UI is ready',async t=>{let requests=0;const url=await httpFixture(t,(req,res)=>{assert.equal(req.url,'/app/');res.writeHead(++requests<3?503:200);res.end('fixture');});assert.equal(await waitForUI(url,{timeoutMs:1000,intervalMs:10}),true);assert.equal(requests,3);});
test('UI readiness times out even when the connection never responds',async t=>{const url=await httpFixture(t,()=>{});const started=performance.now();await assert.rejects(waitForUI(url,{timeoutMs:120,intervalMs:10}),/startup deadline/);assert(performance.now()-started<1500);});
test('UI readiness cancellation interrupts an outstanding request',async t=>{const controller=new AbortController();const url=await httpFixture(t,()=>controller.abort());const started=performance.now();assert.equal(await waitForUI(url,{signal:controller.signal,timeoutMs:10000}),false);assert(performance.now()-started<1000);});

test('retired completed setup records cannot signal a later reused group ID',async()=>{
 const completed=ownedProcess(process.execPath,['-e','process.exit(0)'],{stdio:'ignore'});await completed.done;await retireOwned(completed);assert.equal(completed.pid,undefined);
 const unrelated=ownedProcess(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
 try{completed.pid=unrelated.pid;assert.deepEqual(await stopOwned([completed]),[]);assert.doesNotThrow(()=>process.kill(unrelated.pid,0));}finally{await stopOwned([unrelated]);}
});
test('retirement cleans orphaned owned descendants before forgetting their group',async t=>{
 const d=await temp(t),pidFile=path.join(d,'descendant-pid');
 const code="const {spawn}=require('node:child_process');const c=spawn(process.execPath,['-e','setTimeout(()=>{},5000)'],{stdio:'ignore'});require('node:fs').writeFileSync(process.argv[1],String(c.pid));c.unref();";
 const parent=ownedProcess(process.execPath,['-e',code,pidFile],{stdio:'ignore'});
 try{await parent.done;const pid=Number(await readFile(pidFile,'utf8'));assert.doesNotThrow(()=>process.kill(pid,0));await retireOwned(parent);assert.equal(parent.retired,true);assert.equal(parent.pid,undefined);assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});}finally{await stopOwned([parent]);}
});

test('one injected EPERM cannot prevent cleanup of other owned groups',async()=>{
 const blocked=ownedProcess(process.execPath,['-e','setTimeout(()=>{},5000)'],{stdio:'ignore'}),other=ownedProcess(process.execPath,['-e','setTimeout(()=>{},5000)'],{stdio:'ignore'});
 const kill=(pid,signal)=>{if(pid===-blocked.pid){const error=Error('injected');error.code='EPERM';throw error;}return process.kill(pid,signal);};
 try{assert.deepEqual(await stopOwned([blocked,other],{kill,graceMs:50,killMs:50}),[blocked.pid]);await other.done;assert(blocked.cleanupErrors.some(e=>e.code==='EPERM'));assert.doesNotThrow(()=>process.kill(blocked.pid,0));}finally{await stopOwned([blocked,other]);}
});
test('failed cleanup responds truthfully and retains private diagnostic-only recovery metadata',async t=>{
 const d=await fixture(t);await writeFile(path.join(d,'scripts/runtime.mjs'),"setTimeout(()=>{},700)");const module=path.join(d,'installer/processes.mjs');let code=await readFile(module,'utf8');code=code.replace(' const active=()=>records.filter'," kill=()=>{const e=Error('injected');e.code='EPERM';throw e;};graceMs=10;killMs=10;\n const active=()=>records.filter");await writeFile(module,code);
 const child=spawn(process.execPath,['installer/launcher.mjs','start','--no-open'],{cwd:d,stdio:['ignore','pipe','pipe']});child.stdout.resume();child.stderr.resume();const done=new Promise(r=>child.once('close',r));const state=path.join(d,'.local-lab/launcher/session.json');
 try{await until(()=>stat(path.join(d,'.local-lab/launcher/server.log')));assert.throws(()=>execFileSync(process.execPath,['installer/launcher.mjs','stop'],{cwd:d,timeout:10000,stdio:'pipe'}),e=>String(e.stderr).includes('Cleanup did not succeed'));assert.equal(await done,1);const saved=JSON.parse(await readFile(state,'utf8'));assert.equal(saved.state,'cleanup-failed');assert.equal(saved.diagnosticOnly,true);assert.equal(saved.ownedProcessGroups.length,3);assert(saved.errors.every(r=>r.errors.some(e=>e.code==='EPERM')));assert.equal((await stat(state)).mode&0o777,0o600);await sleep(850);for(const pid of saved.ownedProcessGroups)assert.throws(()=>process.kill(-pid,0),{code:'ESRCH'});}finally{if(child.exitCode===null)child.kill('SIGTERM');await done;}
});
test('explicit GUI Relay consent works without a Terminal prompt',async t=>{
 const d=await fixture(t,true);const relay={workspaceKey:'fixture',planner:{token:'p'},evaluator:{token:'e'},trainer:{token:'t'}};
 await writeFile(path.join(d,'scripts/setup-relay.mjs'),`import {writeFileSync} from 'node:fs';writeFileSync('.local-lab/relay.json',${JSON.stringify(JSON.stringify(relay))},{mode:0o600});`);
 const child=spawn(process.execPath,['installer/launcher.mjs','start','--no-open','--relay-consent'],{cwd:d,stdio:['ignore','pipe','pipe']});child.stdout.resume();child.stderr.resume();const done=new Promise(r=>child.once('close',r));
 try{await until(()=>stat(path.join(d,'.local-lab/launcher/server.log')));assert.deepEqual(JSON.parse(await readFile(path.join(d,'.local-lab/relay.json'),'utf8')),relay);execFileSync(process.execPath,['installer/launcher.mjs','stop'],{cwd:d,timeout:15000});assert.equal(await done,0);}finally{if(child.exitCode===null)child.kill('SIGTERM');await done;}
});
test('explicit Relay opt-in without setup consent fails closed in a noninteractive session',async t=>{
 const d=await fixture(t,true);const child=spawn(process.execPath,['installer/launcher.mjs','start','--no-open','--relay'],{cwd:d,stdio:['ignore','pipe','pipe']});let error='';child.stderr.on('data',b=>error+=b);child.stdout.resume();const code=await new Promise(r=>child.once('close',r));assert.equal(code,1);assert.match(error,/Interactive Terminal required/);await assert.rejects(stat(path.join(d,'setup-pid')),{code:'ENOENT'});
});
test('native readiness is never published when an owned port is occupied',async t=>{
 const d=await fixture(t);const source=await readFile(path.join(d,'installer/launcher.mjs'),'utf8');const port=Number(source.match(/assertPortsFree\(\[(\d+),/)[1]);const listener=net.createServer();await new Promise(r=>listener.listen(port,'127.0.0.1',r));
 try{const marker='00000000-0000-0000-0000-000000000000';const child=spawn(process.execPath,['installer/launcher.mjs','start','--no-open','--native-ready',marker],{cwd:d,stdio:['ignore','pipe','pipe']});child.stdout.resume();child.stderr.resume();assert.equal(await new Promise(r=>child.once('close',r)),1);await assert.rejects(stat(path.join(d,'.local-lab/launcher/native-ready.json')),{code:'ENOENT'});assert.equal(listener.listening,true);}finally{await new Promise(r=>listener.close(r));}
});

test('default startup needs no Relay file or account and does not run cloud setup',async t=>{
 const d=await fixture(t,true);
 const child=spawn(process.execPath,['installer/launcher.mjs','start','--no-open'],{cwd:d,stdio:['ignore','pipe','pipe'],env:{...process.env,LOCAL_LAB_RELAY_ENABLED:'0'}});
 const done=new Promise(r=>child.once('close',r));
 try{await until(()=>readFile(path.join(d,'.local-lab/launcher/server.log'),'utf8'));await assert.rejects(stat(path.join(d,'setup-pid')),{code:'ENOENT'});await assert.rejects(stat(path.join(d,'.local-lab/relay.json')),{code:'ENOENT'});execFileSync(process.execPath,['installer/launcher.mjs','stop'],{cwd:d,timeout:15000});assert.equal(await done,0);}finally{if(child.exitCode===null)child.kill('SIGTERM');await done;}
});

test('startup refuses a runtime held by a source update; released lock permits another owner',async t=>{
 const d=await fixture(t,true),release=await acquireRuntimeTransition(d);
 try{
  const child=spawn(process.execPath,['installer/launcher.mjs','start','--no-open'],{cwd:d,stdio:['ignore','pipe','pipe']});child.stdout.resume();let error='';child.stderr.on('data',b=>error+=b);
  assert.equal(await new Promise(r=>child.once('close',r)),1);assert.match(error,/already running or updating/);
  await assert.rejects(stat(path.join(d,'.local-lab/launcher/session.json')),{code:'ENOENT'});
 }finally{await release();}
 const again=await acquireRuntimeTransition(d);await release();await assert.rejects(acquireRuntimeTransition(d),/already running or updating/);await again();
});

test('service shutdown drains the server before stopping its durable dependencies',async()=>{
 const {stopServices}=await import('../processes.mjs');const actor=ownedProcess(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});actor.kind='actors';
 const d=await mkdtemp(path.join(os.tmpdir(),'local-lab-stop-order-')),result=path.join(d,'drained');
 const server=ownedProcess(process.execPath,['-e',"process.on('SIGTERM',()=>{try{process.kill(Number(process.argv[1]),0);require('fs').writeFileSync(process.argv[2],'dependency alive');setTimeout(()=>process.exit(0),100);}catch{process.exit(2);}});console.log('ready');setInterval(()=>{},1000)",String(actor.pid),result],{stdio:['ignore','pipe','ignore']});server.kind='server';
 try{await new Promise(resolve=>server.child.stdout.once('data',resolve));assert.deepEqual(await stopServices([actor,server]),[]);assert.equal(await readFile(result,'utf8'),'dependency alive');assert.equal(server.child.exitCode,0);}finally{await stopOwned([server,actor]);await rm(d,{recursive:true,force:true});}
});

test('executor drain failure remains an explicit launcher cleanup failure',async()=>{
 const {stopServices}=await import('../processes.mjs');const server=ownedProcess(process.execPath,['-e',"process.on('SIGTERM',()=>process.exit(2));console.log('ready');setInterval(()=>{},1000)"],{stdio:['ignore','pipe','ignore']});server.kind='server';
 try{await new Promise(resolve=>server.child.stdout.once('data',resolve));assert.deepEqual(await stopServices([server]),[server.pid]);assert.equal(server.cleanupErrors[0].code,'EXECUTOR_DRAIN_UNCONFIRMED');}finally{await stopOwned([server]);}
});
