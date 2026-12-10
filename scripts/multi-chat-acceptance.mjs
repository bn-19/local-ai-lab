// Run from the source checkout on a physical Apple Silicon Mac with a test-owned
// warm cache. Start the normal services in dependency order and own their groups.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, cp, mkdir, mkdtemp, open, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { assertPortsFree, ensureActorSecret, ownedProcess, stopServices } from '../installer/processes.mjs';
import { runtimePorts } from '../lib/runtime-ports.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
const everydayVersion = 'multi-chat-v1';
import {parseHTML} from '../web/node_modules/linkedom/esm/index.js';
import {conversationWorkspace} from '../web/src/conversation.js';
import {chatSidebar} from '../web/src/sidebar.js';

const exec = promisify(execFile);
const repo = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const supplied = process.argv[2];
if (process.platform !== 'darwin' || process.arch !== 'arm64' || !supplied || !path.isAbsolute(supplied) || process.argv.length !== 3)
  throw Error('Usage on an Apple Silicon Mac: node scripts/multi-chat-acceptance.mjs /absolute/path/to/test-cache/.local-lab');
const cache = await realpath(supplied);
const outputs = path.join(repo, '.local-lab', 'evaluations');
await mkdir(outputs, { recursive: true, mode: 0o700 });
const support = await mkdtemp(path.join(outputs, 'fixture-'));
const runtime = path.join(support, 'Runtime');
const storage = path.join(runtime, '.local-lab');
const reportPath = path.join(outputs, everydayVersion + '-' + path.basename(support).slice(8) + '.json');
const control = new AbortController();
const stop = () => control.abort(Error('Evaluation interrupted'));
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, stop);
const report = { version: everydayVersion, startedAt: new Date().toISOString(), cases: [], verification: [] };
const env = {
  PATH: process.env.PATH, TMPDIR: os.tmpdir(), HOME: path.join(support, 'user'),
  LOCAL_LAB_DEVELOPMENT_PORT_PROFILE: 'trend', LOCAL_LAB_DEVELOPMENT_SUPPORT: support,
  LOCAL_LAB_RELAY_ENABLED: '0', HF_HOME: path.join(storage, 'huggingface'),
  HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', OLLAMA_NO_CLOUD: '1',
};
const exists = async file => {
  try { await access(file); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
};
const copy = (source, destination) => cp(source, destination, {
  recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE,
});
const services = [];
let ports, pairing;
try {
  await mkdir(storage, { recursive: true, mode: 0o700 });
  await mkdir(env.HOME, { mode: 0o700 });
  await writeFile(path.join(support, 'development-profile.json'), JSON.stringify({ profile: 'trend', isolated: true }));
  ports = runtimePorts(env, runtime);
  await assertPortsFree(Object.values(ports));
  report.profile = { name: 'trend', ports };
  // Real worker paths and independent actor storage matter for this run.
  const paths = ['server.mjs', 'lib', 'scripts', 'src', 'web/src', 'recipes', 'installer', 'package.json', 'tsconfig.json'];
  for (const entry of paths) await copy(path.join(repo, entry), path.join(runtime, entry));
  await access(path.join(repo, 'node_modules/.bin/bun'));
  await symlink(path.join(repo, 'node_modules'), path.join(runtime, 'node_modules'));
  for (const entry of ['models', 'runtime', 'training-runtime']) {
    if (entry === 'training-runtime' && !await exists(path.join(cache, entry))) continue;
    await copy(path.join(cache, entry), path.join(storage, entry));
  }

  // Hash the actual source files used even when the checkout has pending edits.
  const { stdout: tracked } = await exec('git', ['ls-files', '-z', '--', ...paths, 'package-lock.json'], { cwd: repo });
  const fixtureFile = 'scripts/multi-chat-acceptance.mjs';
  const files = [...new Set([...tracked.split('\0').filter(Boolean), fixtureFile, 'web/src/chat-history.js', 'web/src/sidebar.js', 'web/src/models-index.js'])].sort();
  const digest = createHash('sha256');
  for (const file of files) {
    const sha = createHash('sha256').update(await readFile(path.join(repo, file))).digest('hex');
    digest.update(file + '\0' + sha + '\n');
    if (file === fixtureFile) report.fixtureSha256 = sha;
  }
  report.sourceSha256 = digest.digest('hex');
  report.checkoutHead = (await exec('git', ['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim();
  const bundledNode = path.join(storage, 'runtime/node/bin/node');
  const node = await exists(bundledNode) ? bundledNode : process.execPath;
  report.node = (await exec(node, ['--version'])).stdout.trim();
  control.signal.throwIfAborted();
  await ensureActorSecret(path.join(storage, 'actor-secret'));
  async function start(kind) {
    control.signal.throwIfAborted();
    const log = await open(path.join(support, kind + '.log'), 'a', 0o600);
    try {
      const record = ownedProcess(node, ['scripts/runtime.mjs', kind], { cwd: runtime, env, stdio: ['ignore', log.fd, log.fd] });
      record.kind = kind;
      services.push(record);
    } finally { await log.close(); }
  }
  const assertRunning = () => {
    control.signal.throwIfAborted();
    const exited = services.find(service => service.closed);
    if (exited) throw Error('Fixture ' + exited.kind + ' service exited before readiness');
  };
  await start('actors');
  await start('ollama');
  let actorsReady = false;
  for (const deadline = Date.now() + 90_000; Date.now() < deadline;) {
    assertRunning();
    try {
      await exec(node, ['--input-type=module', '-e', 'import { state } from "./lib/actors.mjs"; await state()'],
        { cwd: runtime, env, timeout: 15_000, signal: control.signal });
      actorsReady = true;
      break;
    } catch { await delay(250, undefined, { signal: control.signal }); }
  }
  if (!actorsReady) throw Error('Fixture Terse actor did not answer the readiness probe');
  await start('server');
  const api = async (route, body) => {
    const response = await fetch('http://127.0.0.1:' + ports.api + '/api/' + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + pairing, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.any([control.signal, AbortSignal.timeout(30_000)]),
    });
    const value = await response.json();
    if (!response.ok) throw Error(route + ' (' + response.status + '): ' + value.error);
    return value;
  };
  let health;
  for (const deadline = Date.now() + 75_000; Date.now() < deadline;) {
    assertRunning();
    if (await exists(path.join(storage, 'pairing-token'))) {
      pairing = (await readFile(path.join(storage, 'pairing-token'), 'utf8')).trim();
      try { health = await api('health'); } catch (e) { if (e.cause?.code !== 'ECONNREFUSED') throw e; }
      if (health?.runtimes.terse.ready && health.runtimes.ollama.ready) break;
    }
    await delay(250, undefined, { signal: control.signal });
  }
  if (!health?.runtimes.terse.ready || !health.runtimes.ollama.ready) throw Error('Fixture services did not become ready');
  report.machine = { ...health.machine, macOS: (await exec('sw_vers', ['-productVersion'])).stdout.trim(),
    build: (await exec('sw_vers', ['-buildVersion'])).stdout.trim(), kernel: os.release() };
  report.ollama = health.runtimes.ollama.version;
  console.log(report.machine.chip + ' · ' + report.machine.memoryGB + ' GiB · ' + report.node);

  const {window,document}=parseHTML('<html><body></body></html>');
  Object.assign(globalThis,{window,document,Node:window.Node});
  const calls=[];
  const uiAPI={get:route=>api(route.replace('/api/','')),post:async(route,body)=>{
    calls.push({route,body});return api(route.replace('/api/',''),body);
  }};
  // The chat list lives in the app sidebar; mount both, as the app does.
  const makeUI=()=>{
    let chat;const sidebar=chatSidebar({onOpenChat:id=>chat.selectChat(id),onNewChat:()=>chat.newChat()});
    chat=conversationWorkspace(uiAPI,{canChat:()=>true,canPlanTasks:()=>true,personalChats:()=>true,onHistory:sidebar.update});
    const element=document.createElement('div');element.append(sidebar.element,chat.element);
    return {...chat,element};
  };
  let ui=makeUI();document.body.append(ui.element);
  const select=id=>{const row=ui.element.querySelector(`[data-chat-id="${id}"]`);assert.ok(row);row.click();};
  const send=async text=>{
    const before=calls.filter(c=>c.route.endsWith('/turns')).length;
    const input=ui.element.querySelector('[aria-label="Your question"]');input.value=text;input.dispatchEvent(new window.Event('input'));
    ui.element.querySelector('form').dispatchEvent(new window.Event('submit',{cancelable:true}));
    for(const deadline=Date.now()+30000;Date.now()<deadline;){
      const submissions=calls.filter(c=>c.route.endsWith('/turns'));
      if(submissions.length>before)return submissions.at(-1);
      await delay(50);
    }
    throw Error('UI did not submit: '+ui.element.textContent.slice(-500));
  };
  const refresh=async()=>{const state=await api('state');ui.observe(state);return state;};
  const wait=async (ids,expectedTurns=1)=>{
    for(const deadline=Date.now()+240000;Date.now()<deadline;){
      assertRunning();const state=await refresh();
      const jobs=state.jobs.filter(j=>ids.includes(j.taskId)&&j.kind==='conversation-turn');
      assert.ok(jobs.filter(j=>j.status==='running').length<=1,'Only one inference reservation');
      if(ids.every(id=>state.tasks.some(t=>t.id===id && t.turns.length>=expectedTurns))&&!jobs.some(j=>['queued','running'].includes(j.status))){
        for(const j of jobs)assert.equal(j.status,'ready',j.error);return state;
      }
      await delay(200,undefined,{signal:control.signal});
    }
    throw Error('Replies timed out');
  };
  // The checkbox disables model memory. New Chat must retain that setting.
  const privacy=ui.element.querySelector('.chat-privacy input');assert.ok(privacy);privacy.checked=true;
  const first=await send('For this chat only, remember the synthetic code violet-pear-482. Reply with the code and one short sentence.');
  const a=first.route.split('/')[3];
  ui.element.querySelector('.new-chat').click();
  const second=await send('What synthetic code did I give you? If no code is present in this conversation, reply exactly UNKNOWN.');
  const b=second.route.split('/')[3];assert.notEqual(a,b);
  assert.equal(first.body.useModelMemory,false);assert.equal(second.body.useModelMemory,false);
  assert.equal(second.body.parent,null);assert.equal(second.body.allowSetup,false);
  let sawQueue=false;
  for(let i=0;i<30;i++){
    const state=await refresh();
    const jobs=state.jobs.filter(j=>[a,b].includes(j.taskId));
    if(jobs.some(j=>j.status==='running')&&jobs.some(j=>j.status==='queued')){
      sawQueue=true;select(a);assert.match(ui.element.querySelector(`[data-chat-id="${a}"]`).textContent,/Replying/);
      select(b);assert.match(ui.element.querySelector(`[data-chat-id="${b}"]`).textContent,/Queued/);break;
    }
    await delay(100);
  }
  assert.ok(sawQueue,'Observed a running reply and a queued reply in their own history rows');
  const state=await wait([a,b]);
  const taskA=state.tasks.find(t=>t.id===a),taskB=state.tasks.find(t=>t.id===b);
  assert.deepEqual(taskA.model,taskB.model);assert.equal(taskA.useModelMemory,false);assert.equal(taskB.useModelMemory,false);
  assert.match(taskA.turns[0].answer.text,/violet-pear-482/i);
  assert.doesNotMatch(taskB.turns[0].answer.text,/violet|pear|482/i);
  assert.match(taskB.turns[0].answer.text,/UNKNOWN/i);
  select(b);assert.doesNotMatch(ui.element.querySelector('.chat-main').textContent,/violet-pear-482/);
  select(a);assert.match(ui.element.querySelector('.chat-answer').textContent,/violet-pear-482/);
  const search=ui.element.querySelector('[aria-label="Search chats"]');search.value='UNKNOWN';search.dispatchEvent(new window.Event('input'));
  assert.equal(ui.element.querySelectorAll('[data-chat-id]').length,1);assert.ok(ui.element.querySelector(`[data-chat-id="${b}"]`));
  report.verification.push('Real cached model reused with memory off; isolated context; DOM switching/search; running and queued rows; serial inference');
  report.model=taskA.model;report.chats=[taskA,taskB];
  // Stop only owned services, then restart against the same durable actor storage.
  assert.deepEqual(await stopServices(services),[]);services.length=0;await assertPortsFree(Object.values(ports));
  await start('actors');await start('ollama');
  for(const deadline=Date.now()+90000;;){
    assertRunning();try{await exec(node,['--input-type=module','-e','import { state } from "./lib/actors.mjs"; await state()'],{cwd:runtime,env,timeout:15000});break;}catch(error){if(Date.now()>deadline)throw error;await delay(250);}
  }
  await start('server');
  for(const deadline=Date.now()+75000;;){try{await api('health');break;}catch(error){if(Date.now()>deadline)throw error;await delay(250);}}
  ui.element.remove();ui=makeUI();document.body.append(ui.element);await refresh();
  select(a);assert.match(ui.element.querySelector('.chat-answer').textContent,/violet-pear-482/);
  const continuation=await send('Repeat the synthetic code from this chat. Return only the code.');assert.equal(continuation.body.parent,taskA.turns[0].id);
  select(b);const other=await send('Do you know a synthetic code in this chat now? Reply UNKNOWN if not.');assert.equal(other.body.parent,taskB.turns[0].id);
  const reopened=await wait([a,b],2);
  const finalA=reopened.tasks.find(t=>t.id===a),finalB=reopened.tasks.find(t=>t.id===b);
  assert.equal(finalA.turns.length,2);assert.equal(finalB.turns.length,2);
  assert.match(finalA.turns[1].answer.text,/violet-pear-482/i);assert.doesNotMatch(finalB.turns[1].answer.text,/violet|pear|482/i);
  report.reopened=[finalA,finalB];report.verification.push('Fresh UI and restarted services reopen both chats and continue with their own parents');
  console.log(JSON.stringify({model:report.model,verification:report.verification}));

} catch (error) {
  report.error = error.message;
} finally {
  let cleaned = services.length===0;
  try {
    if (services.length) {
      const remaining = await stopServices(services);
      await assertPortsFree(Object.values(ports));
      cleaned = !remaining.length && !await exists(path.join(storage,'training-runtime-active.json'));
    }
    report.diagnosticFixture=support;
  } catch (error) {
    report.cleanupError=error.message;
    report.diagnosticFixture=support;
  }
  report.status = !report.error && !report.cleanupError && cleaned ? 'complete' : 'incomplete';
  report.completedAt = new Date().toISOString();
  await writeFile(reportPath,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
  console.log(report.status + ' · ' + reportPath);
  if (report.error) console.error(report.error);
  if (report.status !== 'complete') process.exitCode=1;
  for (const sig of ['SIGINT','SIGTERM','SIGHUP']) process.removeListener(sig,stop);
}
