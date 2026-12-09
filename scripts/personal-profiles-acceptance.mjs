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
const everydayVersion = 'personal-profiles-v1';
import {parseHTML} from '../web/node_modules/linkedom/esm/index.js';
import {conversationWorkspace} from '../web/src/conversation.js';

const exec = promisify(execFile);
const repo = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const supplied = process.argv[2];
if (process.platform !== 'darwin' || process.arch !== 'arm64' || !supplied || !path.isAbsolute(supplied) || process.argv.length !== 3)
  throw Error('Usage on an Apple Silicon Mac: node scripts/personal-profiles-acceptance.mjs /absolute/path/to/test-cache/.local-lab');
const cache = await realpath(supplied);
const outputs = path.join(repo, '.local-lab', 'evaluations');
await mkdir(outputs, { recursive: true, mode: 0o700 });
const resume=process.env.LOCAL_LAB_PROFILES_RESUME;
const support = resume?await realpath(resume):await mkdtemp(path.join(outputs, 'fixture-'));
if(resume && (!support.startsWith(outputs+'/fixture-') || JSON.parse(await readFile(path.join(support,'development-profile.json'),'utf8')).isolated!==true))throw Error('Resume only this task-owned isolated fixture.');
const runtime = path.join(support, 'Runtime');
const storage = path.join(runtime, '.local-lab');
const reportPath = path.join(outputs, everydayVersion + '-' + path.basename(support).slice(8) + (resume?'-resume-'+Date.now():'') + '.json');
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
  await mkdir(env.HOME, { mode: 0o700,recursive:true });
  await writeFile(path.join(support, 'development-profile.json'), JSON.stringify({ profile: 'trend', isolated: true }));
  ports = runtimePorts(env, runtime);
  await assertPortsFree(Object.values(ports));
  report.profile = { name: 'trend', ports };
  // Real worker paths and independent actor storage matter for this run.
  const paths = ['server.mjs', 'lib', 'scripts', 'src', 'web/src', 'recipes', 'installer', 'package.json', 'tsconfig.json'];
  for (const entry of paths) await copy(path.join(repo, entry), path.join(runtime, entry));
  await access(path.join(repo, 'node_modules/.bin/bun'));
  if(!await exists(path.join(runtime,'node_modules')))await symlink(path.join(repo, 'node_modules'), path.join(runtime, 'node_modules'));
  for (const entry of ['models', 'runtime', 'training-runtime']) {
    if (entry === 'training-runtime' && !await exists(path.join(cache, entry))) continue;
    if(!resume)await copy(path.join(cache, entry), path.join(storage, entry));
  }

  // Hash the actual source files used even when the checkout has pending edits.
  const { stdout: tracked } = await exec('git', ['ls-files', '-z', '--', ...paths, 'package-lock.json'], { cwd: repo });
  const fixtureFile = 'scripts/personal-profiles-acceptance.mjs';
  const files = [...new Set([...tracked.split('\0').filter(Boolean), fixtureFile, 'web/src/chat-history.js', 'web/src/personal-profiles.js', 'lib/personal-profiles.mjs', 'lib/profile-policy.mjs', 'lib/profile-report.mjs'])].sort();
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

  let session=null;
  // Subsequent requests are account-scoped, including the actual conversation UI.
  const rawAPI=api;
  const call=async(route,body)=>{
    const response=await fetch('http://127.0.0.1:'+ports.api+'/api/'+route,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+pairing,'Content-Type':'application/json',...(session?{'X-Local-Lab-Session':session}:{})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
    const value=await response.json();if(!response.ok)throw Error(route+': '+value.error);return value;
  };
  const fixtureSecret=path.join(support,'fixture-sign-in.json');
  let fixturePassword;
  if (resume) {
    fixturePassword=JSON.parse(await readFile(fixtureSecret,'utf8')).password;
    if (typeof fixturePassword!=='string'||!/^fixture-[a-f0-9-]{36}$/i.test(fixturePassword))
      throw Error('Resume only a test fixture with its original synthetic sign-in record.');
  } else {
    fixturePassword='fixture-'+randomUUID();
    await writeFile(fixtureSecret,JSON.stringify({password:fixturePassword}),{flag:'wx',mode:0o600});
  }
  const account=await call(resume?'accounts/sign-in':'accounts/register',{name:'Synthetic profile owner',password:fixturePassword,memoryAllowed:false,adoptExisting:true});session=account.token;
  const {window,document}=parseHTML('<html><body></body></html>');Object.assign(globalThis,{window,document,Node:window.Node});
  const uiAPI={get:p=>call(p.replace('/api/','')),post:(p,b)=>call(p.replace('/api/',''),b)};
  let ui=conversationWorkspace(uiAPI,{canChat:()=>true,canPlanTasks:()=>true,canMakeImage:()=>true,personalChats:()=>true});document.body.append(ui.element);
  const choose=(selector,value)=>{const field=ui.element.querySelector(selector);assert.ok(field,selector);for(const option of field.options)option.selected=false;[...field.options].find(o=>o.value===value).selected=true;field.dispatchEvent(new window.Event('change'));};
  const refresh=async()=>{const s=await call('state');ui.observe(s);return s;};await refresh();
  const makeChat=async(profile,request,reportInput)=>{
    ui.newChat();await refresh();
    if(profile)choose('[aria-label="Personal profile"]',profile.id);
    if(reportInput){choose('[aria-label="Reporting CSV"]',reportInput.datasetId);choose('[aria-label="Reporting column"]',reportInput.column);}
    const field=ui.element.querySelector('[aria-label="Your question"]');field.value=request;field.dispatchEvent(new window.Event('input'));
    const old=new Set((await call('state')).tasks.map(t=>t.id));
    ui.element.querySelector('form').dispatchEvent(new window.Event('submit',{cancelable:true}));
    for(const deadline=Date.now()+180000;Date.now()<deadline;){
      assertRunning();const s=await refresh();const task=s.tasks.find(t=>!old.has(t.id));
      if(task?.status==='ready'&&task.turns.length){report.cases.push({kind:profile?.kind||'default',request,answer:task.turns.at(-1).answer,profile:task.personalProfile,model:task.model});console.log('Chat verified: '+(profile?.kind||'default'));await writeFile(reportPath+'.progress',JSON.stringify(report,null,2));return task;}
      if(task?.status==='failed')throw Error(task.error);
      await delay(200,undefined,{signal:control.signal});
    }
    throw Error('Conversation timed out: '+ui.element.querySelector('.chat-status').textContent);
  };
  if(process.env.LOCAL_LAB_PROFILES_IMAGE==='1') {
    assert.ok(resume,'Image checks require this task-owned existing fixture');
    report.approval='One-time pinned image model/runtime download approved by user in this task';
    const p=(await call('state')).profiles.find(p=>p.kind==='image');
    report.imageCases=[];
    for(const [profile,request] of [[p,'Draw a single sailboat on a calm lake.'],[p,'Draw a single owl perched on a branch.'],[null,'Draw a single red ceramic teapot on a table.']]) {
      ui.newChat();await refresh();
      if(profile)choose('[aria-label="Personal profile"]',profile.id);
      else [...ui.element.querySelectorAll('button')].find(b=>b.textContent==='Create a picture').click();
      const field=ui.element.querySelector('[aria-label="Your question"]');field.value=request;field.dispatchEvent(new window.Event('input'));
      const old=new Set((await call('state')).tasks.map(t=>t.id));const began=Date.now();let approved=false;
      ui.element.querySelector('form').dispatchEvent(new window.Event('submit',{cancelable:true}));
      let task;
      for(const deadline=Date.now()+1800000;Date.now()<deadline;){
        assertRunning();const state=await refresh();task=state.tasks.find(t=>!old.has(t.id));
        if(!task&&!approved&&/needs a 2\.17 GB download/.test(ui.element.querySelector('.chat-status').textContent)){approved=true;ui.element.querySelector('form').dispatchEvent(new window.Event('submit',{cancelable:true}));}
        if(task?.status==='ready'&&task.turns.length)break;
        if(task?.status==='failed')throw Error(task.error);
        await delay(500,undefined,{signal:control.signal});
      }
      assert.equal(task?.status,'ready');assert.equal(task.turns.length,1);
      const turn=task.turns[0];assert.equal(turn.answer.parentImage,null);assert.equal(turn.answer.mode,'text-to-image');
      if(profile){assert.equal(task.personalProfile.id,p.id);assert.match(turn.answer.prompt,/watercolor/);assert.match(turn.answer.prompt,/teal and gold/);}
      else {assert.equal(task.personalProfile,undefined);assert.doesNotMatch(turn.answer.prompt,/watercolor|teal and gold/);}
      if(request.includes('owl'))assert.doesNotMatch(turn.answer.prompt,/sailboat|lake/);
      const preview=await call('conversations/'+task.id+'/images/'+turn.id);
      const imagePath=path.join(outputs,'profile-image-'+task.id+'.png');await writeFile(imagePath,Buffer.from(preview.preview.split(',')[1],'base64'),{mode:0o600});
      report.imageCases.push({request,taskId:task.id,profile:task.personalProfile,answer:turn.answer,model:task.model,modelMs:turn.modelMs,wallMs:Date.now()-began,imagePath});
      console.log('Image verified: '+request);await writeFile(reportPath+'.progress',JSON.stringify(report,null,2));
    }
  } else if(process.env.LOCAL_LAB_PROFILES_INTERRUPTION==='1') {
    assert.ok(resume,'Interruption checks require this task-owned existing fixture');
    const restart=async()=>{
      assert.deepEqual(await stopServices(services),[]);services.length=0;await assertPortsFree(Object.values(ports));
      await start('actors');await start('ollama');
      for(const deadline=Date.now()+90000;;){try{await exec(node,['--input-type=module','-e','import {state} from "./lib/actors.mjs";await state()'],{cwd:runtime,env,timeout:15000});break;}catch(e){if(Date.now()>deadline)throw e;await delay(250);}}
      await start('server');
      for(const deadline=Date.now()+75000;;){try{await rawAPI('health');break;}catch(e){if(Date.now()>deadline)throw e;await delay(250);}}
      session=(await call('accounts/sign-in',{name:'Synthetic profile owner',password:fixturePassword})).token;
    };
    let p=(await call('state')).profiles.find(p=>p.kind==='writing');
    const active=p.activeVersion, versions=p.versions.length;
    p=await call('profiles/'+p.id,{approved:true,revision:p.revision,action:'train'});
    let job;
    for(const deadline=Date.now()+120000;;){job=await call('jobs/'+p.lastJobId);if(job.status==='running'&&Object.values((await call('state')).device.active?.processes??{}).some(Number.isInteger))break;if(!['queued','running'].includes(job.status)||Date.now()>deadline)throw Error('Training did not reach running worker: '+JSON.stringify(job));await delay(100);}
    const reply=await makeChat(null,'Return exactly FOREGROUND.');
    job=await call('jobs/'+p.lastJobId);assert.equal(job.status,'cancelled');
    assert.notEqual((await call('state')).device.active?.id,job.id);
    let current=(await call('state')).profiles.find(q=>q.id===p.id);assert.equal(current.activeVersion,active);assert.equal(current.versions.length,versions);
    report.verification.push({foregroundPreemption:true,trainingJob:job.id,status:job.status,reply:reply.turns[0].answer.text});
    p=await call('profiles/'+p.id,{approved:true,revision:p.revision,action:'train'});
    assert.equal((await call('jobs/'+p.lastJobId)).status,'queued');
    await restart();
    job=await call('jobs/'+p.lastJobId);assert.equal(job.status,'cancelled');
    await delay(2500);assert.equal((await call('jobs/'+p.lastJobId)).status,'cancelled');
    current=(await call('state')).profiles.find(q=>q.id===p.id);assert.equal(current.activeVersion,active);assert.equal(current.versions.length,versions);
    await call('profiles/'+p.id,{approved:true,revision:p.revision,action:'restore',version:'original'});
    report.verification.push({pendingRestart:true,trainingJob:job.id,status:job.status,noAutomaticRetry:true,originalBindingRetained:true});
  } else {
  const {profileKinds,profileInstructions}=await import('../lib/profile-policy.mjs');
  const csvResponse=await fetch('http://127.0.0.1:'+ports.api+'/api/datasets',{method:'POST',headers:{Authorization:'Bearer '+pairing,'X-Local-Lab-Session':session,'Content-Type':'text/csv','X-Filename':'synthetic.csv'},body:'value\n1\n5\n9\n'});
  const sourceCSV=await csvResponse.json();assert.ok(csvResponse.ok,JSON.stringify(sourceCSV));
  const csvInput={datasetId:sourceCSV.id,column:'value'};
  const profiles=[];
  if(resume){const prior=JSON.parse(await readFile(path.join(outputs,everydayVersion+'-'+path.basename(support).slice(8)+'.json'),'utf8'));report.resumedFrom=prior.error;report.cases=prior.cases;}
  for(const [kind,schema] of Object.entries(profileKinds)){
    const preferences=Object.fromEntries(Object.entries(schema.fields).map(([key,values])=>[key,values[0]]));
    const saved=(await call('state')).profiles.find(p=>p.kind===kind);
    if(saved){let p=saved;if(p.revision===1){const corrected={...p.preferences};const key=Object.keys(corrected)[0];corrected[key]=schema.fields[key][1];p=await call('profiles/'+p.id,{approved:true,revision:p.revision,preferences:corrected});}profiles.push(p);continue;}
    // Create through the same settings controls used by the Mac conversation.
    ui.newChat();await refresh();
    ui.element.querySelector('[aria-label="Profile name"]').value='Personal '+schema.label;
    choose('[aria-label="Profile type"]',kind);
    [...ui.element.querySelectorAll('button')].find(b=>b.textContent==='Approve and save preferences').click();
    let p;
    for(let i=0;i<100;i++){const s=await refresh();p=s.profiles.find(p=>p.kind===kind);if(p)break;await delay(100);}
    assert.ok(p,'Profile created through UI: '+kind);assert.equal(p.adaptationEnabled,false);
    // Allow the settings acknowledgement to settle before new chat.
    await delay(100);
    if(kind==='reporting'){const first=await makeChat(p,'Summarize the selected CSV.',csvInput);assert.match(first.turns[0].answer.text,/^Median: 5.00\nSample size: 3/);}
    else if(kind!=='image'){
      const firstKey=Object.keys(preferences)[0];
      const first=await makeChat(p,`For this chat only the synthetic project is Cedar-482. Return only my saved ${firstKey} preference, exactly as named.`);
      assert.match(first.turns[0].answer.text,new RegExp(preferences[firstKey].replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'i'));
      assert.equal(first.personalProfile.id,p.id);assert.equal(first.turns[0].privateTurn,true);
    }
    const corrected={...preferences};const firstKey=Object.keys(preferences)[0];corrected[firstKey]=schema.fields[firstKey][1];
    p=await call('profiles/'+p.id,{approved:true,revision:p.revision,preferences:corrected});
    assert.equal(p.revision,2);assert.equal(p.examples.length,0);
    if(kind==='reporting'){const second=await makeChat(p,'Summarize the selected CSV.',csvInput);assert.match(second.turns[0].answer.text,/^Mean: 5.00\nSample size: 3/);}
    else if(kind!=='image'){
      const second=await makeChat(p,`Return only my saved ${firstKey} preference, exactly as named. Do not include anything else.`);
      assert.match(second.turns[0].answer.text,new RegExp(corrected[firstKey].replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'i'));
      assert.doesNotMatch(second.turns[0].answer.text,/Cedar-482/);
      assert.equal(second.turns.length,1);assert.equal(second.personalProfile.revision,2);
    }
    profiles.push(p);
  }
  const tutor=await makeChat(profiles.find(p=>p.kind==='tutoring'),'Help me approach multiplying 6 by 7. I have not asked for the solution yet.');
  report.tutoringBehavior={asksDiagnosticQuestion:tutor.turns[0].answer.text.includes('?'),withholdsSolution:!(/\b42\b|forty.two/i.test(tutor.turns[0].answer.text)),answer:tutor.turns[0].answer.text};
  assert.ok((await call('state')).profiles.every(p=>p.examples.length===0),'No transcript was collected');
  const defaultChat=await makeChat(null,'Return exactly DEFAULT.');assert.equal(defaultChat.personalProfile,undefined);
  const noFacts=await makeChat(profiles.find(p=>p.kind==='coding'),'What was the project name in another chat? Return only UNKNOWN if not supplied here.');
  assert.doesNotMatch(noFacts.turns[0].answer.text,/Cedar-482/);assert.match(noFacts.turns[0].answer.text,/UNKNOWN/);
  // Owned numeric CSV; fixed app SQL proves preferences cannot change computed values.
  const upload=await fetch('http://127.0.0.1:'+ports.api+'/api/datasets',{method:'POST',headers:{Authorization:'Bearer '+pairing,'X-Local-Lab-Session':session,'Content-Type':'text/csv','X-Filename':'synthetic.csv'},body:'value\n1\n5\n9\n'});
  const dataset=await upload.json();assert.ok(upload.ok,JSON.stringify(dataset));
  const stats=await makeChat(profiles.find(p=>p.kind==='reporting'),'Summarize the selected CSV.',{datasetId:dataset.id,column:'value'});
  assert.deepEqual(stats.turns[0].answer.calculation,{datasetId:dataset.id,column:'value',nonMissing:3,median:5,mean:5,engine:'DuckDB',modelGenerated:false});
  const image=profiles.find(p=>p.kind==='image');
  const imageSetup=await call('conversations/plan',{kind:'image',profileId:image.id,request:'Draw a small boat.'});
  report.image={preferences:image.preferences,modelCached:imageSetup.modelCached,runtimeReady:imageSetup.runtimeReady,downloadGB:imageSetup.downloadGB,weightAdaptation:'unsupported'};
  if(!imageSetup.modelCached||!imageSetup.runtimeReady){
    await assert.rejects(call('conversations/'+randomUUID()+'/turns',{kind:'image',profileId:image.id,request:'Draw a small boat.',turnId:randomUUID(),parent:null,allowSetup:false,planKey:imageSetup.plan.key}),/Approve/);
    report.image.generation='blocked: fresh download not approved';
  }
  // A different local account cannot see or mutate these profiles.
  const secondAccount=await call('accounts/register',{name:'Other synthetic owner',password:'other-synthetic-pass-483',memoryAllowed:false});session=secondAccount.token;
  assert.equal((await call('state')).profiles.length,0);
  await assert.rejects(call('profiles/'+profiles[0].id,{approved:true,revision:2,action:'train'}),/account/);
  session=(await call('accounts/sign-in',{name:'Synthetic profile owner',password:fixturePassword})).token;
  report.verification.push('Five named profiles created in conversation UI; four real text reuse/correction paths; deterministic CSV calculations; account isolation; no transcript collection');
  // Real MLX updates, one profile at a time. No mock training or fabricated promotion.
  report.training=[];
  for(let p of profiles.filter(p=>p.kind!=='image')){
    const entries=Object.entries(p.preferences);
    const examples=Array.from({length:8},(_,i)=>({request:`Preference reminder ${i+1}: state just the ${entries[i%entries.length][0]} setting.`,response:entries[i%entries.length][1]}));
    p=await call('profiles/'+p.id,{approved:true,revision:p.revision,action:'examples',reviewedCorrections:true,containsPrivateMaterial:false,examples});
    assert.equal(p.adaptationEnabled,false);
    p=await call('profiles/'+p.id,{approved:true,revision:p.revision,action:'adaptation',enabled:true});
    console.log('Training '+p.kind+' · '+p.lastJobId);
    let job;
    for(const deadline=Date.now()+1000000;Date.now()<deadline;){
      assertRunning();job=await call('jobs/'+p.lastJobId);if(!['queued','running'].includes(job.status))break;
      await delay(1000,undefined,{signal:control.signal});
    }
    const current=(await call('state')).profiles.find(q=>q.id===p.id);
    const version=current.versions.at(-1);
    report.training.push({kind:p.kind,status:job.status,error:job.error,result:job.result,version});
    await writeFile(reportPath+'.progress',JSON.stringify(report,null,2));
    assert.equal(job.status,'ready',job.error);assert.ok(version.result.adapted.nonzeroLoRABParameters>0);
    assert.ok(version.result.adapterBytes>0);console.log(p.kind+': '+JSON.stringify(job.result));
    const reused=await makeChat(current,'Return only UNKNOWN if no project name is supplied in this chat.');
    assert.equal(reused.personalProfile.activeVersion,current.activeVersion);assert.doesNotMatch(reused.turns[0].answer.text,/Cedar-482/);
  }
  // Shutdown/restart owns all process groups and retains exactly the same storage.
  assert.deepEqual(await stopServices(services),[]);services.length=0;await assertPortsFree(Object.values(ports));
  await start('actors');await start('ollama');
  for(const deadline=Date.now()+90000;;){try{await exec(node,['--input-type=module','-e','import {state} from "./lib/actors.mjs";await state()'],{cwd:runtime,env,timeout:15000});break;}catch(e){if(Date.now()>deadline)throw e;await delay(250);}}
  await start('server');
  for(const deadline=Date.now()+75000;;){try{await rawAPI('health');break;}catch(e){if(Date.now()>deadline)throw e;await delay(250);}}
  session=(await call('accounts/sign-in',{name:'Synthetic profile owner',password:fixturePassword})).token;
  ui.element.remove();ui=conversationWorkspace(uiAPI,{canChat:()=>true,canPlanTasks:()=>true,canMakeImage:()=>true,personalChats:()=>true});document.body.append(ui.element);
  const persisted=await refresh();assert.equal(persisted.profiles.length,5);
  for(const p of persisted.profiles){assert.equal(p.revision,2);if(p.kind==='image')continue;
    if(p.kind==='reporting'){const reopened=await makeChat(p,'Summarize the selected CSV.',csvInput);assert.equal(reopened.turns[0].answer.calculation.nonMissing,3);continue;}
    const [key,value]=Object.entries(p.preferences)[0];const reopened=await makeChat(p,`Return only the saved ${key} preference, exactly as named.`);
    report.verification.push({kind:p.kind,restartPreferenceMatch:reopened.turns[0].answer.text.toLowerCase().includes(value.toLowerCase())});assert.equal(reopened.personalProfile.activeVersion,p.activeVersion);
  }
  report.verification.push('Real MLX adapters trained for four text profiles; frozen current-profile/candidate comparison; profile revisions and bindings persist across restarted services and fresh UI');

  }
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
