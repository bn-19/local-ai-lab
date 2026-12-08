// Browser-free, offline acceptance with two disposable Mac workspaces and real Terse actors.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, openAsBlob } from 'node:fs';
import { copyFile, mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createActorStub } from 'terse-sdk/actors';
import { DuckDBInstance } from '@duckdb/node-api';
import { trainingModel, fingerprint } from '../lib/tool-artifacts.mjs';
import { model as imageModel } from '../lib/image-recipe.mjs';
import { catalog } from '../lib/model-catalog.mjs';
import { openWorkspace } from '../lib/workspace-archive.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const suite = await mkdtemp(path.join(repo, '.workspace-portability-test-'));
process.chdir(suite);
const pass = 'disposable archive phrase 路', password = 'disposable-login-password';
const children = new Set(), networkAttempts = [], actorMethods = ['put','read'].map(name => ({ name, result: 'value' }));
const digest = value => createHash('sha256').update(value).digest('hex');
async function checksum(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
async function port() {
  const socket = createServer();
  await new Promise((resolve,reject) => socket.once('error',reject).listen(0,'127.0.0.1',resolve));
  const result = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return result;
}
async function until(test, description, timeout = 45000) {
  const deadline = Date.now() + timeout;
  let last;
  do {
    try { if (await test()) return; } catch (error) { last = error; }
    await delay(100);
  } while (Date.now() < deadline);
  throw Error(description + (last ? ' — ' + last.message : ' timed out'));
}
function start(ws, command, args, extra = {}) {
  const child = spawn(command, args, { cwd: ws.dir, env: { ...ws.env, ...extra }, detached: true,
    stdio: args.includes(path.join(repo,'server.mjs')) ? ['ignore','pipe','pipe','ipc'] : ['ignore','pipe','pipe'] });
  children.add(child);
  child.log = '';
  child.fixtureSecret = ws.env.TERSE_API_KEY;
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { child.log = (child.log + chunk).slice(-3500); });
  child.on('message', message => {
    if (message === 'restore-cut') child.cut = true;
    else if (String(message).startsWith('unexpected-network:')) networkAttempts.push(message);
  });
  return child;
}
function alive(child) {
  try { process.kill(-child.pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}
async function stop(child, force = false) {
  if (!child || !children.has(child)) return;
  if (alive(child)) process.kill(-child.pid, force ? 'SIGKILL' : 'SIGTERM');
  try { await until(() => !alive(child), 'task process group exit', 5000); }
  catch { if (alive(child)) process.kill(-child.pid, 'SIGKILL'); await until(() => !alive(child), 'forced task process group exit'); }
  children.delete(child);
}
async function workspace(name) {
  const dir = path.join(suite, name), root = path.join(dir, '.local-lab');
  await mkdir(root, { recursive: true, mode: 0o700 });
  for (const file of ['src','scripts','node_modules','package.json','tsconfig.json'])
    await symlink(path.join(repo, file), path.join(dir, file));
  const secret = randomBytes(32).toString('hex'), apiPort = await port(), actorPort = await port();
  await writeFile(path.join(root,'actor-secret'), secret, { mode: 0o600 });
  const url = 'http://127.0.0.1:' + actorPort + '/v1/projects/local/actors';
  const env = { ...process.env, PATH: path.join(repo,'node_modules/.bin') + ':' + process.env.PATH, LOCAL_LAB_RELAY_ENABLED: '0', PORT: String(apiPort), TERSE_ACTOR_PORT: String(actorPort),
    TERSE_API_KEY: secret, TERSE_ACTOR_SECRET: secret, DURABLE_ACTORS_SECRET: secret, TERSE_ACTOR_URL: url,
    DURABLE_ACTORS_DATA_DIR: path.join(dir,'.durable-actors'), XDG_CACHE_HOME: path.join(root,'cache') };
  delete env.LOCAL_LAB_DEVELOPMENT_PORT_PROFILE;
  delete env.LOCAL_LAB_DEVELOPMENT_SUPPORT;
  env.LOCAL_LAB_ORIGIN = 'https://paired-fixture.invalid';
  const ws = { dir, root, env, origin: 'http://127.0.0.1:' + apiPort };
  const nativeBun = path.join(repo, 'node_modules/@oven/bun-darwin-aarch64/bin/bun');
  ws.actors = start(ws, existsSync(nativeBun) ? nativeBun : path.join(repo, 'node_modules/.bin/bun'),
    [path.join(repo,'node_modules/terse-cli/dist/index.js'), 'actor', 'dev']);
  process.env.TERSE_ACTOR_URL = url;
  process.env.TERSE_API_KEY = secret;
  await until(async () => typeof await project('analytics').read() === 'string', 'isolated actor startup');
  await restart(ws);
  return ws;
}
const project = owner => createActorStub('Project', owner, actorMethods);
async function restart(ws, cut = '') {
  await stop(ws.server);
  ws.server = start(ws, process.execPath, ['--import', path.join(repo,'test/fixtures/workspace-restore-interrupt.mjs'),
    path.join(repo,'server.mjs')], { PORTABILITY_CUT: cut });
  await until(() => ws.server.log.includes('Local Lab: ' + ws.origin + '/app/'), 'isolated companion startup');
  ws.pairing = (await readFile(path.join(ws.root,'pairing-token'),'utf8')).trim();
}
function request(ws, route, token, options = {}) {
  return fetch(ws.origin + route, { ...options, signal: AbortSignal.timeout(120000), headers: {
    Authorization: 'Bearer ' + ws.pairing, ...(token ? { 'X-Local-Lab-Session': token } : {}), ...options.headers } });
}
const post = data => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
async function json(ws, route, token, options, expected) {
  const response = await request(ws, route, token, options), result = await response.json();
  if (expected) assert.equal(response.status, expected, route + ' ' + (result.error ?? response.status));
  else assert.ok(response.ok, route + ' ' + result.error);
  return result;
}
const signup = (ws, name, first, memoryAllowed) => json(ws,'/api/accounts/register',null,
  post({ name, password, adoptExisting: first, memoryAllowed }));
const login = (ws,name) => json(ws,'/api/accounts/sign-in',null,post({name,password}));
const put = (owner,key,value) => project(owner).put(key,JSON.stringify(value));
function sqlState(ws) {
  const db = new DatabaseSync(path.join(ws.root, 'accounts/accounts.sqlite'), { readOnly: true });
  try { return ['workspace_restores','conversation_ids'].map(table => db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n); }
  finally { db.close(); }
}
async function importRequest(ws, token, file, phrase = pass) {
  return request(ws, '/api/workspace/restore', token, { method: 'POST',
    body: new Blob([JSON.stringify(phrase), '\n', await openAsBlob(file)]) });
}
async function crashAt(ws, point, file) {
  await restart(ws, point);
  const signed = await login(ws,'Destination');
  const inFlight = importRequest(ws,signed.token,file).then(res => res.status, () => 'disconnected');
  await until(() => ws.server.cut, 'restore interruption at ' + point);
  assert.equal(sqlState(ws)[0], 1);
  await json(ws,'/api/state',signed.token,undefined,409);
  await stop(ws.server, true);
  await inFlight;
  await restart(ws);
  assert.equal(sqlState(ws)[0], 0);
}

let cleanup;
function clean() {
  return cleanup ??= (async () => {
    for (const child of [...children].reverse()) await stop(child);
    process.chdir(repo);
    await rm(suite,{recursive:true,force:true});
  })();
}
for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => void clean().finally(() => process.exit(130)));
try {
  const source = await workspace('source');
  await json(source,'/api/workspace/export',null,post({passphrase:pass}),401);
  const owner = await signup(source,'Source',true,false), other = await signup(source,'Someone else',false,true);
  const outsider = 'OTHER-ACCOUNT-PRIVATE-TEXT', fixtureCredential = 'FIXTURE-SECRET-NEVER-ARCHIVE';
  const note = 'Portable private notes', prompt = 'Preserve this exact transcript.', csvText = 'team,units\nA,3\nA,4\nB,5\n';
  const upload = async (route, name, type, body, token = owner.token) => json(source,route,token,
    { method:'POST', headers:{'Content-Type':type,'X-Filename':name}, body });
  await upload('/api/files','other.txt','application/octet-stream',outsider,other.token);
  const csv = await upload('/api/datasets','example.csv','text/csv',csvText);
  const doc = await upload('/api/files','notes.txt','application/octet-stream','Exact private original.');
  const run = randomUUID(), chatId = randomUUID(), turnId = randomUUID(), imageId = randomUUID(), imageTurn = randomUUID();
  const adapterPath = path.join('.local-lab','finetune',run,'adapter'), ad = path.join(source.dir,adapterPath);
  await mkdir(ad,{recursive:true});
  const weights = path.join(ad,'adapters.safetensors'), file = await open(weights,'wx',0o600);
  // A sparse synthetic weight file exercises a real transfer beyond 256 MiB without a model download.
  const weightSize = 257 * 1024 ** 2;
  await file.truncate(weightSize);
  await file.write(Buffer.from('synthetic adapter fixture'), 0, 25, weightSize - 25);
  await file.close();
  const config = Buffer.from('{"fine_tune_type":"lora","num_layers":8}');
  await writeFile(path.join(ad,'adapter_config.json'),config);
  const weightHash = await checksum(weights);
  const files = { 'adapters.safetensors': {size:weightSize,sha256:weightHash},
    'adapter_config.json': {size:config.length,sha256:digest(config)} };
  const base = { repository:trainingModel.repository,revision:trainingModel.revision,path:trainingModel.path,
    files:Object.fromEntries(Object.entries(trainingModel.files).map(([name, pin]) =>
      [name,{size:pin.size,sha256:pin.sha256 ?? digest('synthetic-' + name)}])) };
  base.fingerprint = fingerprint(base);
  const binding = { base,adapter:{path:adapterPath,files},harness:{version:1,runtimeIdentity:'fixture-runtime',workerIdentity:'fixture-worker'} };
  binding.fingerprint = fingerprint(binding);
  const model = {id:base.repository,revision:base.revision,runtime:'mlx',context:8192};
  const turn = {id:turnId,request:prompt,answer:{kind:'text',text:'Exact saved answer.'},privateTurn:true,at:100};
  const chat = {id:chatId,kind:'conversation',recipeKind:'general',model,prepared:{binding,selected:'adapter'},
    request:prompt,personalChat:true,useModelMemory:false,status:'ready',turns:[turn]};
  const { memoryKey } = await import('../lib/chat-settings.mjs');
  const scope = memoryKey(chat);
  await put(owner.account.id,scope,{enabled:false,notes:note,includeEarlierChats:false});
  await put(owner.account.id,'trainingRun:'+run,{id:run,kind:'adapter-run'});
  await put(owner.account.id,'job:'+run,{id:run,accountId:owner.account.id,kind:'conversation-turn',taskId:chatId,status:'ready',
    payload:{turnId,parent:null,request:prompt,mode:'tune',allowSetup:true},events:[{summary:'Verified fixture weights'}]});
  await put(owner.account.id,'task:'+chatId,chat);
  const picture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6R8AAAAASUVORK5CYII=','base64');
  const pictures = path.join(source.root,'image-generation/pictures',imageId);
  await mkdir(pictures,{recursive:true});
  await writeFile(path.join(pictures,imageTurn+'.png'),picture);
  await put(owner.account.id,'task:'+imageId,{id:imageId,kind:'conversation',recipeKind:'image',model:imageModel,
    request:'My picture',status:'ready',turns:[{id:imageTurn,answer:{kind:'image',sha256:digest(picture)}}]});
  const reportId = randomUUID(), docTask = randomUUID();
  await put(owner.account.id,'task:'+reportId,{id:reportId,request:'Count units',datasetId:csv.id,groupColumn:'team',
    measure:{operation:'sum',column:'units'},negativePolicy:'include',status:'ready',model:catalog[0]});
  await put(owner.account.id,'task:'+docTask,{id:docTask,kind:'document',documentId:doc.id,request:'Read my note',
    documentResult:{answer:'Exact private original.'},status:'ready',model:catalog[0]});
  const detachedRun = 'legacy-sales-adapter', detachedConfig = Buffer.from('{"fine_tune_type":"lora"}');
  const detachedWeights = Buffer.from('detached adapter bytes'), detachedId = 'adapter:' + digest(detachedRun).slice(0,32);
  const detachedDir = path.join(source.root,'finetune',detachedRun,'adapter');
  await mkdir(detachedDir,{recursive:true});
  await writeFile(path.join(detachedDir,'adapters.safetensors'),detachedWeights);
  await writeFile(path.join(detachedDir,'adapter_config.json'),detachedConfig);
  await put(owner.account.id,'storageRef:'+detachedId,{ownerId:owner.account.id,artifactId:detachedId,active:true,sources:['task:'+randomUUID()]});
  await put(owner.account.id,'credentials:fixture',{token:fixtureCredential});
  await put(owner.account.id,'job:'+randomUUID(),{accountId:other.account.id,request:outsider});
  await writeFile(path.join(source.root,'relay.json'),fixtureCredential);
  await put(owner.account.id,'recommendation:'+randomUUID(),{token:fixtureCredential,headers:{Authorization:fixtureCredential},label:'Local recommendation'});
  const forbidden = await request(source,'/api/workspace/export',owner.token,{...post({passphrase:pass}),headers:{Origin:source.env.LOCAL_LAB_ORIGIN}});
  assert.equal(forbidden.status,403);
  const checkingId = randomUUID();
  const checking = { id: checkingId, taskId: chatId, accountId: owner.account.id, status: 'running' };
  await put(owner.account.id, 'job:' + checkingId, { ...checking, kind: 'conversation-turn' });
  const busy = await json(source, '/api/workspace/export', owner.token, post({ passphrase:pass }), 400);
  assert.match(busy.error, /Finish or cancel/);
  await put(owner.account.id, 'job:' + checkingId, { ...checking, kind: 'model-check' });
  const archive = path.join(suite,'workspace.locallab');
  const saved = await request(source,'/api/workspace/export',owner.token,post({passphrase:pass}));
  assert.equal(saved.status,200, saved.ok ? '' : await saved.text());
  assert.equal(saved.headers.get('content-type'),'application/vnd.local-lab.workspace');
  await pipeline(Readable.fromWeb(saved.body),createWriteStream(archive,{flags:'wx',mode:0o600}));
  assert.ok((await stat(archive)).size > weightSize);
  const encrypted = await open(archive,'r');
  try {
    const opened = await openWorkspace(encrypted,pass);
    try {
      assert.equal(opened.manifest.records['job:' + checkingId], undefined);
      const payload = JSON.stringify(opened.manifest);
      for (const secret of [outsider,fixtureCredential,password,source.pairing,source.env.TERSE_API_KEY,other.account.id,owner.token,pass])
        assert.ok(!payload.includes(secret));
      assert.ok(payload.includes(prompt));
      assert.equal(opened.files.size,8);
      assert.equal(opened.files.get('weight:'+detachedRun).hash,digest(detachedWeights));
      assert.ok(!payload.includes(source.dir));
      assert.deepEqual(opened.manifest.models.map(m=>m.runtime).sort(),['mlx','ollama','stable-diffusion.cpp']);
    } finally { await opened.plain.close(); }
  } finally { await encrypted.close(); }
  console.log('PASS: streamed 257 MiB adapter and eight files, including a detached legacy adapter. Authenticated manifest excludes credentials and the unrelated account.');
  await rename(weights, weights + '.unavailable');
  const missing = await json(source,'/api/workspace/export',owner.token,post({passphrase:pass}),400);
  assert.match(missing.error,/missing/i);
  await rename(weights + '.unavailable',weights);
  const extraRun = randomUUID(), extraDir = path.join(source.root,'finetune',extraRun,'adapter');
  await mkdir(extraDir,{recursive:true});
  await put(owner.account.id,'trainingRun:'+extraRun,{kind:'adapter-run',id:extraRun});
  const extra = await open(path.join(extraDir,'adapters.safetensors'),'wx',0o600);
  await extra.truncate(800 * 1024 ** 2); await extra.close();
  await writeFile(path.join(extraDir,'adapter_config.json'),config);
  const tooLarge = await json(source,'/api/workspace/export',owner.token,post({passphrase:pass}),400);
  assert.match(tooLarge.error,/1 GiB/);
  console.log('PASS: missing bound weights and an oversized aggregate each return a JSON error without an archive.');
  await stop(source.server); await stop(source.actors);

  const dest = await workspace('destination');
  const bystander = await signup(dest,'Existing',true,true), destination = await signup(dest,'Destination',false,true);
  const alreadyHere = randomUUID();
  await put(destination.account.id,'task:'+alreadyHere,{id:alreadyHere,kind:'text',request:'Existing destination work',status:'ready',model:catalog[0]});
  const priorDestination = JSON.parse(await project(destination.account.id).read());
  await put(bystander.account.id,'task:'+chatId,{...chat,id:chatId,request:outsider,prepared:null,turns:[]});
  const altered = path.join(suite,'altered.locallab');
  await copyFile(archive,altered);
  const corrupt = await open(altered,'r+');
  const byte = Buffer.alloc(1);
  await corrupt.read(byte,0,1,100); byte[0] ^= 1; await corrupt.write(byte,0,1,100); await corrupt.close();
  for (const [file,phrase] of [[archive,'wrong but long passphrase'],[altered,pass]]) {
    const rejected = await importRequest(dest,destination.token,file,phrase);
    assert.equal(rejected.status,400);
    assert.match((await rejected.json()).error,/passphrase.*damaged/);
    assert.deepEqual(JSON.parse(await project(destination.account.id).read()),priorDestination);
    assert.deepEqual(sqlState(dest),[0,0]);
  }
  console.log('PASS: wrong passphrase and a changed ciphertext byte preserve the destination exactly.');
  await crashAt(dest,'uncommitted',archive);
  assert.deepEqual(JSON.parse(await project(destination.account.id).read()),priorDestination);
  assert.deepEqual(await readdir(path.join(dest.root,'data')),[]);
  assert.deepEqual(await readdir(path.join(dest.root,'finetune')),[]);
  const afterRollback = await login(dest,'Destination');
  assert.equal(afterRollback.account.memoryAllowed,true);
  console.log('PASS: SIGKILL after files were linked rolls back on restart.');
  await crashAt(dest,'committed',archive);
  const final = await login(dest,'Destination');
  assert.equal(final.account.memoryAllowed,false);
  const snapshot = await json(dest,'/api/state',final.token);
  const restored = snapshot.tasks.find(t=>t.request===prompt);
  assert.equal(snapshot.tasks.length,5);
  assert.deepEqual(snapshot.tasks.find(task=>task.id===alreadyHere),priorDestination['task:'+alreadyHere]);
  assert.equal(snapshot.jobs.length,1);
  assert.deepEqual(snapshot.device,{queue:[],history:[],active:null,activeReport:null});
  assert.notEqual(restored.id,chatId);
  assert.notEqual(restored.turns[0].id,turnId);
  assert.deepEqual(restored.turns[0],{...turn,id:restored.turns[0].id});
  assert.equal(restored.personalChat,true);
  assert.equal(restored.useModelMemory,false);
  assert.deepEqual(restored.model,model);
  assert.deepEqual(restored.prepared.binding.base,base);
  const {fingerprint:boundHash,...bound} = restored.prepared.binding;
  assert.equal(fingerprint(bound),boundHash);
  assert.deepEqual(bound.adapter.files,files);
  const restoredRuns = await readdir(path.join(dest.root,'finetune'));
  const detachedCopy = restoredRuns.find(run=>run !== path.basename(path.dirname(bound.adapter.path)));
  assert.equal(restoredRuns.length,2);
  assert.notEqual(detachedCopy,detachedRun);
  assert.deepEqual(await readFile(path.join(dest.root,'finetune',detachedCopy,'adapter/adapters.safetensors')),detachedWeights);
  assert.notEqual(bound.adapter.path,adapterPath);
  const restoredWeights = path.join(dest.dir,bound.adapter.path,'adapters.safetensors');
  assert.equal(await checksum(restoredWeights),weightHash);
  assert.deepEqual(await readFile(path.join(dest.dir,bound.adapter.path,'adapter_config.json')),config);
  const job = snapshot.jobs[0];
  assert.equal(job.accountId,final.account.id);
  assert.equal(job.taskId,restored.id);
  assert.equal(job.payload.turnId,restored.turns[0].id);
  assert.equal(job.payload.allowSetup,false);
  assert.deepEqual(job.events,[{summary:'Verified fixture weights'}]);
  const settings = await json(dest,'/api/conversations/'+restored.id+'/memory',final.token);
  assert.equal(settings.scope,scope); assert.equal(settings.notes,note);
  assert.equal(settings.enabled,false); assert.equal(settings.accountAllows,false);
  const csvTask = snapshot.tasks.find(t=>t.request==='Count units');
  assert.equal(await readFile(path.join(dest.root,'data',csvTask.datasetId+'.csv'),'utf8'),csvText);
  const dashboard = await json(dest,'/api/tasks/'+csvTask.id+'/dashboard',final.token,post({}));
  assert.equal(dashboard.charts[0].points[0].value,7);
  const restoredDoc = snapshot.tasks.find(t=>t.kind==='document');
  for (const suffix of ['', '.txt']) assert.equal(await readFile(path.join(dest.root,'documents',restoredDoc.documentId+suffix),'utf8'),'Exact private original.');
  const image = snapshot.tasks.find(t=>t.recipeKind==='image');
  const preview = await json(dest,'/api/conversations/'+image.id+'/images/'+image.turns[0].id,final.token);
  assert.deepEqual(Buffer.from(preview.preview.split(',')[1],'base64'),picture);
  assert.equal(existsSync(path.join(dest.root,'models/qwen3-4b-mlx')),false);
  const denied = await json(dest,'/api/conversations/'+restored.id+'/turns',final.token,post({kind:'general',request:'continue the chat',
    turnId:randomUUID(),parent:restored.turns[0].id,allowSetup:false}),400);
  assert.match(denied.error,/approve.*download/i);
  const bystanderState = await json(dest,'/api/state',(await login(dest,'Existing')).token);
  assert.deepEqual(bystanderState.tasks.map(t=>t.request),[outsider]);
  assert.equal(bystanderState.tasks[0].id,chatId);
  console.log('PASS: SIGKILL after actor commit finishes recovery. Dest account owns restored records, private memory, identical adapter and attachments; restored CSV query returns 7.');
  const unchanged = await project(final.account.id).read();
  await json(dest,'/api/accounts/memory',final.token,post({allowed:true}));
  const repeat = await importRequest(dest,final.token,archive);
  assert.deepEqual(await repeat.json(),{alreadyImported:true,memoryAllowed:true});
  assert.equal(await project(final.account.id).read(),unchanged);
  assert.equal((await stat(restoredWeights)).nlink,1);
  assert.deepEqual(await readdir(path.join(dest.root,'workspace-restore')),[]);
  assert.deepEqual(await readdir(path.join(dest.root,'workspace-transfer')),[]);
  assert.deepEqual(networkAttempts,[]);
  await stop(dest.server);
  const db = await DuckDBInstance.create(path.join(dest.root,'analytics.duckdb'),{access_mode:'READ_ONLY'});
  const connection = await db.connect();
  try {
    assert.equal((await connection.runAndReadAll('SHOW TABLES')).getRowObjectsJson().length,1);
  } finally { connection.closeSync(); db.closeSync(); }
  console.log('PASS: re-import preserves later settings, adds no records or files, and requests no model download. Temporary transfer files are gone.');
} catch (error) {
  for (const child of children) {
    const diagnostic = child.log.replaceAll(child.fixtureSecret, '[fixture key]').split('\n')
      .filter(line => /error|fail|unavailable|Exception|bun:|not found|Cannot/i.test(line)).slice(-12);
    if (diagnostic.length) console.error(diagnostic.join('\n'));
  }
  throw error;
} finally {
  await clean();
}
