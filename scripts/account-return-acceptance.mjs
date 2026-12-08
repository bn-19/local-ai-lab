// Isolated account lifecycle API acceptance. No model inference or browser launches.
// Usage: node scripts/account-return-acceptance.mjs /private/tmp
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const repo = fileURLToPath(new URL('../', import.meta.url));
const installed = process.argv[2];
if (!installed || !path.isAbsolute(installed))
  throw Error('Supply an absolute installed Runtime path with the reviewed Qwen model.');
const { runtimePorts } = await import('../lib/runtime-ports.mjs');
const ports = runtimePorts({});
// Binding first prevents accidentally exercising an already-running personal service.
for (const port of Object.values(ports)) {
  const socket = createServer();
  await new Promise((resolve, reject) => socket.once('error', reject).listen(port, '127.0.0.1', resolve));
  await new Promise((resolve) => socket.close(resolve));
}
const temp = await realpath(await mkdtemp(path.join(tmpdir(), 'local-lab-personal-')));
const root = path.join(temp, '.local-lab'),
  children = new Set(),
  logs = new Map();
const secret = randomBytes(32).toString('hex');
const env = {
  ...process.env,
  LOCAL_LAB_RELAY_ENABLED: '0',
  OLLAMA_NO_CLOUD: '1',
  PORT: String(ports.api),
  OLLAMA_HOST: '127.0.0.1:' + ports.ollama,
  OLLAMA_MODELS: path.join(root, 'models'),
  OLLAMA_NUM_PARALLEL: '1',
  OLLAMA_KEEP_ALIVE: '0',
  TERSE_ACTOR_PORT: String(ports.actors),
  TERSE_ACTOR_URL: 'http://127.0.0.1:' + ports.actors + '/v1/projects/local/actors',
  TERSE_API_KEY: secret,
  TERSE_ACTOR_SECRET: secret,
  DURABLE_ACTORS_SECRET: secret,
  DURABLE_ACTORS_DATA_DIR: path.join(temp, '.durable-actors'),
  XDG_CACHE_HOME: path.join(root, 'cache'),
  PATH: path.join(repo, 'node_modules', '.bin') + ':' + process.env.PATH,
};
delete env.LOCAL_LAB_DEVELOPMENT_PORT_PROFILE;
delete env.LOCAL_LAB_DEVELOPMENT_SUPPORT;
delete env.LOCAL_LAB_ORIGIN;
function start(name, command, args) {
  const child = spawn(command, args, { cwd: temp, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  logs.set(name, '');
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => logs.set(name, (logs.get(name) + chunk).slice(-5000)));
  return child;
}
async function stop(child) {
  if (!child || !children.has(child)) return;
  function signal(value) {
    try {
      process.kill(-child.pid, value);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
  function alive() {
    try {
      process.kill(-child.pid, 0);
      return true;
    } catch (error) {
      if (error.code === 'ESRCH') return false;
      throw error;
    }
  }
  signal('SIGTERM');
  for (let i = 0; i < 100 && alive(); i++) await delay(100);
  if (alive()) {
    signal('SIGKILL');
    for (let i = 0; i < 30 && alive(); i++) await delay(100);
  }
  assert.equal(alive(), false, 'task-owned process group stopped');
  children.delete(child);
}
async function waitFor(description, probe, seconds = 60) {
  const until = Date.now() + seconds * 1000;
  let error;
  while (Date.now() < until) {
    try {
      const result = await probe();
      if (result) return result;
    } catch (last) {
      error = last;
    }
    await delay(200);
  }
  throw Error(description + ' timed out' + (error ? ': ' + error.message : ''));
}
const base = 'http://127.0.0.1:' + ports.api;
let pairing, server, actors;
function startActors() {
  return start('actors', path.join(repo, 'node_modules/.bin/bun'), [
    path.join(repo, 'node_modules/terse-cli/dist/index.js'),
    'actor',
    'dev',
  ]);
}
async function readyActors() {
  process.env.TERSE_ACTOR_URL = env.TERSE_ACTOR_URL;
  process.env.TERSE_API_KEY = secret;
  const { createActorStub } = await import('terse-sdk/actors');
  const project = createActorStub('Project', 'analytics', [{ name: 'read', result: 'value' }]);
  await waitFor('durable Project actor', async () => typeof (await project.read()) === 'string', 90);
}
function startServer() {
  return start('server', process.execPath, [path.join(repo, 'server.mjs')]);
}
async function api(route, session, body, expected) {
  const response = await fetch(base + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: 'Bearer ' + pairing,
      ...(session ? { 'X-Local-Lab-Session': session } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30000),
  });
  const value = await response.json();
  if (expected) assert.equal(response.status, expected, route + ' ' + JSON.stringify(value));
  else assert.ok(response.ok, route + ' ' + JSON.stringify(value));
  return value;
}
async function ready() {
  await waitFor('paired local server', async () => {
    pairing = (await readFile(path.join(root, 'pairing-token'), 'utf8')).trim();
    const h = await api('/api/health');
    return h.runtimes.terse?.ready && h.models.some((m) => m.id === 'qwen3:4b');
  });
}
let cleaning;
function cleanup() {
  return (cleaning ??= (async () => {
    for (const child of [...children].reverse()) await stop(child);
    await rm(temp, { recursive: true, force: true });
  })());
}
for (const name of ['SIGINT', 'SIGTERM'])
  process.once(name, () => {
    void cleanup().finally(() => process.exit(130));
  });

try {
  await mkdir(root, { mode: 0o700 });
  await writeFile(path.join(root, 'actor-secret'), secret, { mode: 0o600 });
  for (const name of ['src', 'scripts', 'node_modules', 'package.json', 'tsconfig.json'])
    await symlink(path.join(repo, name), path.join(temp, name));
  actors = startActors();
  await readyActors();
  server = startServer();
  await waitFor('server', async () => {
    pairing = (await readFile(path.join(root, 'pairing-token'), 'utf8')).trim();
    return (await api('/api/health')).runtimes.terse?.ready;
  });
  const a = await api('/api/accounts/register', null, {
    name: 'Delete fixture',
    password: 'test-password',
    adoptExisting: true,
  });
  const b = await api('/api/accounts/register', null, { name: 'Keep fixture', password: 'other-password' });
  const { credential } = await api('/api/accounts/remember', a.token, {});
  await api('/api/accounts/recovery', a.token, { password: 'wrong' }, 401);
  const recovery = await api('/api/accounts/recovery', a.token, { password: 'test-password' });
  const { createActorStub } = await import('terse-sdk/actors');
  const projectFor = (id) =>
    createActorStub('Project', id, [
      { name: 'put', result: 'value' },
      { name: 'read', result: 'value' },
    ]);
  const shared = path.join(root, 'models', 'qwen3-4b-mlx');
  await mkdir(shared, { recursive: true });
  await writeFile(path.join(shared, 'fixture'), 'shared-weight');
  const chatIds = [];
  for (const account of [a, b]) {
    const id = randomUUID();
    chatIds.push(id);
    await projectFor(account.account.id).put(
      'task:' + id,
      JSON.stringify({
        id,
        kind: 'conversation',
        recipeKind: 'general',
        model: { runtime: 'mlx' },
        turns: [],
      }),
    );
  }
  await api('/api/accounts/last-chat', a.token, { chatId: chatIds[0] });
  await api('/api/accounts/last-chat', b.token, { chatId: chatIds[0] }, 400);
  const jobId = randomUUID();
  const job = { id: jobId, accountId: a.account.id, kind: 'conversation-turn', status: 'running' };
  await projectFor(a.account.id).put('job:' + jobId, JSON.stringify(job));
  const held = await api(
    '/api/accounts/delete',
    a.token,
    { confirmName: 'Delete fixture', password: 'test-password' },
    400,
  );
  assert.match(held.error, /jobs/);
  await projectFor(a.account.id).put('job:' + jobId, JSON.stringify({ ...job, status: 'ready' }));
  const privateText = 'PRIVATE-RUN-ELDER-8831';
  const failedId = randomUUID(),
    tunedId = randomUUID(),
    sharedRunId=randomUUID(),
    otherJob = randomUUID();
  for (const id of [failedId, tunedId, sharedRunId]) {
    await projectFor(a.account.id).put(
      'job:' + id,
      JSON.stringify({ id, accountId: a.account.id, kind: 'finetune', status: 'failed' }),
    );
    const run = path.join(root, 'finetune', id);
    await mkdir(path.join(run, 'data'), { recursive: true });
    await writeFile(path.join(run, 'data', 'train.jsonl'), privateText);
    await writeFile(path.join(run, 'manifest.json'), JSON.stringify({ privateText }));
  }
  const tunedPath = path.join(root, 'finetune', tunedId, 'adapter');
  await mkdir(tunedPath, { recursive: true });
  await writeFile(path.join(tunedPath, 'adapters.safetensors'), 'synthetic-weight');
  await projectFor(a.account.id).put(
    'fineTune:' + tunedId,
    JSON.stringify({
      model: { repository: 'mlx-community/Qwen3-4B-4bit' },
      adapterPath: path.join(tunedPath, 'adapters.safetensors'),
    }),
  );
  const sharedAdapter=path.join(root,'finetune',sharedRunId,'adapter');await mkdir(sharedAdapter,{recursive:true});
  await writeFile(path.join(sharedAdapter,'adapters.safetensors'),'shared-adapter');
  await writeFile(path.join(root,'finetune',sharedRunId,'run.log'),privateText);
  for(const account of [a,b])await projectFor(account.account.id).put('fineTune:'+sharedRunId,JSON.stringify({model:{repository:'mlx-community/Qwen3-4B-4bit'},adapterPath:path.join(sharedAdapter,'adapters.safetensors')}));
  for (const name of [jobId, jobId + '-a1B2c3', otherJob]) {
    await mkdir(path.join(root, 'reports', name), { recursive: true });
    await writeFile(
      path.join(root, 'reports', name, 'input.json'),
      name === otherJob ? 'OTHER-OWNER' : privateText,
    );
  }
  await projectFor(b.account.id).put(
    'job:' + otherJob,
    JSON.stringify({ id: otherJob, accountId: b.account.id, kind: 'tool-run', status: 'ready' }),
  );
  async function upload(session, text) {
    const r = await fetch(base + '/api/files', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + pairing,
        'X-Local-Lab-Session': session,
        'X-Filename': 'test.txt',
        'Content-Type': 'text/plain',
      },
      body: text,
    });
    assert.equal(r.status, 201);
    return r.json();
  }
  const gone = await upload(a.token, 'disposable private text'),
    kept = await upload(b.token, 'other account text');
  await api('/api/accounts/delete', a.token, { confirmName: 'wrong', password: 'test-password' }, 400);
  await api('/api/accounts/delete', a.token, { confirmName: 'Delete fixture', password: 'incorrect' }, 401);
  await stop(server);
  await stop(actors);
  actors = startActors();
  await readyActors();
  server = startServer();
  await waitFor('restarted server', async () => {
    try {
      return (await api('/api/health')).runtimes.terse?.ready;
    } catch {
      return false;
    }
  });
  const resumed = await api('/api/accounts/resume', null, { credential });
  assert.equal(resumed.account.id, a.account.id);
  assert.equal((await api('/api/accounts/last-chat', resumed.token)).chatId, chatIds[0]);
  const recovered = await api('/api/accounts/recover', null, {
    name: 'Delete fixture',
    recoveryCode: recovery.recoveryCode,
    password: 'new-password',
  });
  await api('/api/accounts/resume', null, { credential }, 401);
  await api(
    '/api/accounts/recover',
    null,
    { name: 'Delete fixture', recoveryCode: recovery.recoveryCode, password: 'new-password' },
    401,
  );
  await writeFile(path.join(root, 'training-runtime-active.json'), '{invalid fixture marker');
  const interrupted = await api(
    '/api/accounts/delete',
    recovered.token,
    { confirmName: 'Delete fixture', password: 'new-password' },
    400,
  );
  assert.match(interrupted.error, /protected/);
  assert.ok(JSON.parse(await projectFor(a.account.id).read()).accountDeletion);
  const blocked = await api('/api/conversations/' + randomUUID() + '/turns', recovered.token, {}, 400);
  assert.match(blocked.error, /deletion is in progress/);
  await rm(path.join(root, 'training-runtime-active.json'));
  await api('/api/accounts/delete', recovered.token, {
    confirmName: 'Delete fixture',
    password: 'new-password',
  });
  await api('/api/state', recovered.token, undefined, 401);
  await assert.rejects(readFile(path.join(root, 'documents', gone.id)), { code: 'ENOENT' });
  assert.equal(await readFile(path.join(root, 'documents', kept.id), 'utf8'), 'other account text');
  const owner = await api('/api/accounts/sign-in', null, {
    name: 'Keep fixture',
    password: 'other-password',
  });
  assert.equal(owner.account.id, b.account.id);
  assert.equal(await readFile(path.join(shared, 'fixture'), 'utf8'), 'shared-weight');
  for (const name of [jobId, jobId + '-a1B2c3'])
    await assert.rejects(readFile(path.join(root, 'reports', name, 'input.json')), { code: 'ENOENT' });
  for (const id of [failedId, tunedId, sharedRunId])
    await assert.rejects(readFile(path.join(root, 'finetune', id, 'data', 'train.jsonl')), {
      code: 'ENOENT',
    });
  await assert.rejects(readFile(path.join(tunedPath, 'adapters.safetensors')), { code: 'ENOENT' });
  assert.equal(await readFile(path.join(root, 'reports', otherJob, 'input.json'), 'utf8'), 'OTHER-OWNER');
  assert.equal(await readFile(path.join(sharedAdapter,'adapters.safetensors'),'utf8'),'shared-adapter');
  for(const file of ['data/train.jsonl','manifest.json','run.log'])await assert.rejects(readFile(path.join(root,'finetune',sharedRunId,file)),{code:'ENOENT'});
  const erased = JSON.parse(await projectFor(a.account.id).read());
  assert.deepEqual(erased, {});
  const keptState = await api('/api/state', owner.token);
  assert.equal(keptState.tasks.length, 1);
  console.log(
    'Real API passed restart, protected return, recovery replay rejection, authenticated deletion, owned file removal and other-account preservation.',
  );
} finally {
  await cleanup();
}
