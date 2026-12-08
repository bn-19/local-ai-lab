import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,cp,rm,stat,symlink,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {updateRuntime} from '../update-runtime.mjs';
import {acquireRuntimeTransition} from '../processes.mjs';
async function fixture(t){
 const root=await realpath(await mkdtemp(path.join(tmpdir(),'local lab update ')));const previous={profile:process.env.LOCAL_LAB_DEVELOPMENT_PORT_PROFILE,support:process.env.LOCAL_LAB_DEVELOPMENT_SUPPORT};process.env.LOCAL_LAB_DEVELOPMENT_PORT_PROFILE='trend';process.env.LOCAL_LAB_DEVELOPMENT_SUPPORT=root;await writeFile(path.join(root,'development-profile.json'),JSON.stringify({profile:'trend',isolated:true}));t.after(()=>{for(const [key,value]of [['LOCAL_LAB_DEVELOPMENT_PORT_PROFILE',previous.profile],['LOCAL_LAB_DEVELOPMENT_SUPPORT',previous.support]])if(value===undefined)delete process.env[key];else process.env[key]=value;});t.after(()=>rm(root,{recursive:true,force:true}));
 const runtime=path.join(root,'Runtime'),bundle=path.join(root,'bundle'),source=path.join(root,'local-ai-lab');
 for(const p of [runtime,bundle,source])await mkdir(p);
 for(const p of ['.local-lab/installer','.local-lab/models','.durable-actors','.venv/lib','node_modules','web/node_modules'])await mkdir(path.join(runtime,p),{recursive:true});
 for(const p of ['web/scripts','installer/macos'])await mkdir(path.join(source,p),{recursive:true});
 for(const f of ['package-lock.json','web/package-lock.json','installer/runtime-pins.json']){await mkdir(path.dirname(path.join(runtime,f)),{recursive:true});await writeFile(path.join(runtime,f),f.endsWith('package-lock.json')?JSON.stringify({version:'0.6.0.0',packages:{'':{version:'0.6.0.0'}}}):'{}');await writeFile(path.join(source,f),f.endsWith('package-lock.json')?JSON.stringify({version:'0.7.0.0',packages:{'':{version:'0.7.0.0'}}}):'{}');}
 await writeFile(path.join(runtime,'.local-lab/installer/release-manifest.json'),'{"old":true}');
 await writeFile(path.join(runtime,'.local-lab/models/weight'),'keep weights');await writeFile(path.join(runtime,'.durable-actors/saved'),'saved task');await writeFile(path.join(runtime,'personal.csv'),'unknown user file');
 await writeFile(path.join(runtime,'.venv/lib/runtime-marker'),'keep training environment');
 await writeFile(path.join(source,'server.mjs'),'// new source');await writeFile(path.join(source,'web/scripts/build.mjs'),"import {mkdir,writeFile} from 'node:fs/promises';await mkdir('web/dist',{recursive:true});await writeFile('web/dist/index.html','new UI');");
 await mkdir(path.join(bundle,'installer/macos'),{recursive:true});await cp(new URL('../macos/common.sh',import.meta.url),path.join(bundle,'installer/macos/common.sh'));
 for(const f of ['Start.command','Stop.command'])await writeFile(path.join(bundle,f),'#!/bin/bash\n');
 execFileSync('/usr/bin/tar',['-czf',path.join(bundle,'source.tar.gz'),'-C',root,'local-ai-lab']);
 const sha=createHash('sha256').update(await readFile(path.join(bundle,'source.tar.gz'))).digest('hex');
 await writeFile(path.join(bundle,'release-manifest.json'),JSON.stringify({schemaVersion:1,source:{commit:'a'.repeat(40),sha256:sha}}));
 return {runtime,bundle};
}
test('source update preserves tasks/weights and previous source without accounts or downloads',async t=>{
 const f=await fixture(t),result=await updateRuntime(f);
 assert.equal(await readFile(path.join(f.runtime,'.durable-actors/saved'),'utf8'),'saved task');assert.equal(await readFile(path.join(f.runtime,'.local-lab/models/weight'),'utf8'),'keep weights');
 assert.equal(await readFile(path.join(f.runtime,'.venv/lib/runtime-marker'),'utf8'),'keep training environment');
 assert.equal(await readFile(path.join(f.runtime,'web/dist/index.html'),'utf8'),'new UI');assert.equal(await readFile(path.join(result.backup,'personal.csv'),'utf8'),'unknown user file');
 assert.equal(JSON.parse(await readFile(path.join(f.runtime,'.local-lab/installer/release-manifest.json'))).source.commit,'a'.repeat(40));
});
test('failure or cancellation after data transfer rolls back the original installation',async t=>{
 for(const cancelled of [false,true]){
 const f=await fixture(t),c=new AbortController();
 await assert.rejects(updateRuntime(f,{signal:c.signal,afterTransfer:async()=>{if(cancelled)c.abort(Error('cancelled'));else throw Error('injected failure');}}),cancelled?/cancelled/:/injected/);
 assert.equal(await readFile(path.join(f.runtime,'.durable-actors/saved'),'utf8'),'saved task');assert.equal(await readFile(path.join(f.runtime,'.local-lab/installer/release-manifest.json'),'utf8'),'{"old":true}');
 assert.equal(await readFile(path.join(f.runtime,'.venv/lib/runtime-marker'),'utf8'),'keep training environment');
 }
});
test('invalid source or changed dependencies never modify the installed data',async t=>{
 const f=await fixture(t);await writeFile(path.join(f.bundle,'source.tar.gz'),'corrupt');await assert.rejects(updateRuntime(f),/hash mismatch/);
 assert.equal(await readFile(path.join(f.runtime,'.local-lab/models/weight'),'utf8'),'keep weights');
 const g=await fixture(t);await writeFile(path.join(g.runtime,'package-lock.json'),'changed');await assert.rejects(updateRuntime(g),/full installation/);assert.equal(await readFile(path.join(g.runtime,'.durable-actors/saved'),'utf8'),'saved task');
});

test('CLI updater executes through a symlink/resource path',async t=>{
 const f=await fixture(t),link=path.join(path.dirname(f.runtime),'update-entry.mjs');
 await symlink(new URL('../update-runtime.mjs',import.meta.url),link);
 execFileSync(process.execPath,[link,'--runtime',f.runtime,'--bundle',f.bundle],{stdio:'pipe'});
 assert.equal(JSON.parse(await readFile(path.join(f.runtime,'.local-lab/installer/release-manifest.json'))).source.commit,'a'.repeat(40));
});

test('source update refuses an active runtime transition without touching user data',async t=>{
 const f=await fixture(t),release=await acquireRuntimeTransition(f.runtime);
 try{await assert.rejects(updateRuntime(f),/already running or updating/);assert.equal(await readFile(path.join(f.runtime,'.durable-actors/saved'),'utf8'),'saved task');}finally{await release();}
 await updateRuntime(f);
});
