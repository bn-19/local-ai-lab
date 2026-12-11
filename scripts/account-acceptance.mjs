// Offline acceptance on an Apple Silicon Mac with the reviewed Qwen Ollama model.
// Usage: node scripts/account-acceptance.mjs "/path/to/installed/Runtime"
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
async function turn(id, session, request, parent = null, during) {
  const plan = await api('/api/conversations/plan', session, {
    kind: 'general',
    request,
    ...(parent ? { taskId: id } : {}),
  });
  assert.ok(!plan.error, plan.error);
  assert.equal(plan.model.id, 'qwen3:4b');
  const job = await api('/api/conversations/' + id + '/turns', session, {
    kind: 'general',
    request,
    allowSetup: false,
    parent,
    turnId: randomUUID(),
    ...(parent ? {} : { planKey: plan.plan.key }),
  });
  if (during) await during(job);
  const done = await waitFor(
    'model reply',
    async () => {
      const j = await api('/api/jobs/' + job.jobId, session);
      return ['queued', 'running'].includes(j.status) ? null : j;
    },
    180,
  );
  assert.equal(done.status, 'ready', done.error);
  return api('/api/tasks/' + id, session);
}
async function inspectWorkspace(name, password, question, sourceRequest) {
  const { parseHTML } = createRequire(new URL('../web/package.json', import.meta.url))('linkedom');
  const { window, document } = parseHTML(await (await fetch(base + '/app/')).text());
  Object.assign(globalThis, { document, window, Node: window.Node });
  const submit = (form) => form.dispatchEvent(new window.Event('submit', { cancelable: true }));
  try {
    await import('../web/dist/src/app.js');
    document.getElementById('pair-token').value = pairing;
    submit(document.getElementById('pair-form'));
    await waitFor('account form', () => document.querySelector('.account-form'));
    document.getElementById('account-name').value = name;
    document.getElementById('account-password').value = password;
    submit(document.querySelector('.account-form'));
    await waitFor('signed-in workspace', () => document.getElementById('account-link').textContent === name);
    document.querySelector('[data-view="saved"]').click();
    const findRow = () =>
      [...document.querySelectorAll('#saved-list .task-row')].find(
        (row) => row.querySelector('h3')?.textContent === question,
      );
    (await waitFor('saved conversation in workspace', findRow)).querySelector('button').click();
    await waitFor('recalled answer in workspace', () =>
      /vermilion/i.test(document.querySelector('.chat-answer')?.textContent),
    );
    const details = document.querySelector('.chat-memory-sources');
    assert.ok(details?.textContent.includes(sourceRequest));
    details.querySelector('button').click();
    await waitFor(
      'source chat opens',
      () => document.querySelector('.chat-question')?.textContent === sourceRequest,
    );
    // The account button opens Settings on the Account tab, which hosts the account workspace.
    document.getElementById('account-link').click();
    const inventory = document.querySelector('#settings-account details');
    inventory.open = true;
    inventory.dispatchEvent(new window.Event('toggle'));
    await waitFor('account model storage in bytes', () => inventory.textContent.includes('reclaimable now'));
    assert.match(inventory.textContent, /bytes/);
  } finally {
    document.getElementById('disconnect')?.click();
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.Node;
  }
}
async function settleJobs(sessions) {
  let idleSince;
  await waitFor('fixture device jobs to settle', async () => {
    let idle = true;
    for (const session of sessions) {
      const snapshot = await api('/api/state', session);
      const active = snapshot.jobs.filter((job) => ['queued', 'running'].includes(job.status));
      if (
        active.length ||
        snapshot.device.active ||
        snapshot.device.activeReport ||
        snapshot.device.queue.length
      )
        idle = false;
      for (const job of active)
        if (job.kind === 'model-check') await api('/api/jobs/' + job.id + '/cancel', session, {});
    }
    if (!idle) {
      idleSince = undefined;
      return false;
    }
    idleSince ??= Date.now();
    return Date.now() - idleSince > 1500;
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
  const originalManifest = path.join(
    installed,
    '.local-lab/models/manifests/registry.ollama.ai/library/qwen3/4b',
  );
  const originalHash = createHash('sha256')
    .update(await readFile(originalManifest))
    .digest('hex');
  execFileSync('/bin/cp', ['-cR', path.join(installed, '.local-lab/models'), path.join(root, 'models')]);
  console.log('Using disposable model copies and local-only services.');
  start('ollama', path.join(installed, '.local-lab/runtime/ollama'), ['serve']);
  actors = startActors();
  await readyActors();
  const { createActorStub } = await import('terse-sdk/actors');
  const project = createActorStub('Project', 'analytics', [{ name: 'put', result: 'value' }]);
  const { catalogModel } = await import('../lib/model-catalog.mjs');
  const inheritedId = randomUUID(),
    legacyPrompt = 'The material for my Wrenlace sculpture is titanium.';
  const oldChat = {
    id: inheritedId,
    kind: 'conversation',
    recipeKind: 'general',
    request: legacyPrompt,
    status: 'ready',
    model: catalogModel('qwen3:4b'),
    turns: [
      {
        id: randomUUID(),
        at: 1,
        request: legacyPrompt,
        action: 'respond',
        answer: { kind: 'text', text: 'Understood.' },
      },
    ],
  };
  await project.put('task:' + inheritedId, JSON.stringify(oldChat));
  server = startServer();
  await ready();
  const page = await fetch(base + '/app/');
  assert.ok(page.ok);
  assert.match(await page.text(), /account-view/);
  const id = randomUUID();
  const before = await turn(id, null, 'Reply with exactly the word MAPLE.');
  assert.equal(before.turns.length, 1);
  assert.match(before.turns[0].answer.text, /maple/i);
  console.log('Existing unscoped workspace has a real model reply.');
  const passwordA = randomBytes(16).toString('hex'),
    passwordB = randomBytes(16).toString('hex');
  const a = (
    await api('/api/accounts/register', null, { name: 'Account A', password: passwordA, adoptExisting: true })
  ).token;
  const b = (await api('/api/accounts/register', null, { name: 'Account B', password: passwordB })).token;
  assert.ok((await api('/api/state', a)).tasks.some((task) => task.id === id));
  assert.deepEqual((await api('/api/tasks/' + inheritedId, a)).turns, oldChat.turns);
  await api('/api/tasks/' + inheritedId, b, undefined, 404);
  const claimed = await api('/api/conversations/' + inheritedId + '/turns', b, {}, 400);
  assert.match(claimed.error, /unavailable/);
  assert.equal((await api('/api/state', b)).tasks.length, 0);
  await api('/api/state', null, undefined, 401);
  await api('/api/tasks/' + id, b, undefined, 404);
  await api('/api/accounts/sign-in', null, { name: 'Account A', password: 'wrong password' }, 401);
  const endpoint = '/api/conversations/' + id;
  const legacy = await api(endpoint + '/memory', a);
  assert.equal(legacy.includeEarlierChats, false);
  const legacyQuestion =
    'Which material did I choose for my Wrenlace sculpture? Reply with the material or UNKNOWN.';
  const legacyOff = await turn(randomUUID(), a, legacyQuestion);
  assert.doesNotMatch(legacyOff.turns[0].answer.text, /titanium/i);
  await api(endpoint + '/memory', a, { enabled: true, notes: '', includeEarlierChats: true });
  const legacyOn = await turn(randomUUID(), a, legacyQuestion);
  assert.match(legacyOn.turns[0].answer.text, /titanium/i);
  assert.ok(legacyOn.turns[0].memorySources.some((source) => source.chatId === inheritedId));
  await api(endpoint + '/memory', a, { enabled: true, notes: '', includeEarlierChats: false });
  const source = await turn(
    randomUUID(),
    a,
    'My packaging color preference for the Glasspine project is VERMILION. Acknowledge in one word.',
  );
  const sourceUrl = '/api/conversations/' + source.id;
  const policy = await api(sourceUrl + '/memory', a);
  assert.ok(policy.enabled && policy.accountAllows);
  assert.equal(policy.notes, '');
  const second = await api(sourceUrl + '/new', a, { useModelMemory: true });
  const fresh = await api(sourceUrl + '/new', a, { useModelMemory: false });
  assert.deepEqual(second.model, source.model);
  assert.deepEqual(second.taskPlan, source.taskPlan);
  assert.deepEqual(second.turns, []);
  assert.equal(second.prepared?.taskBrief, undefined);
  const question =
    'Which packaging color did I choose for the Glasspine project? Reply only with the color, or UNKNOWN if unspecified.';
  const recalled = await turn(second.id, a, question, null, async (job) => {
    await api('/api/jobs/' + job.jobId, b, undefined, 404);
    const blocked = await api('/api/models/storage/release', a, {
      artifactId: 'ollama:' + source.model.digest,
    });
    assert.equal(blocked.released, false);
    assert.ok(blocked.retainedBy.length);
  });
  assert.match(recalled.turns[0].answer.text, /vermilion/i);
  assert.equal(recalled.turns[0].memorySources[0].chatId, source.id);
  const clean = await turn(fresh.id, a, question + ' Be brief.');
  assert.doesNotMatch(clean.turns[0].answer.text, /vermilion/i);
  assert.equal(clean.turns[0].memorySources, undefined);
  const privateFact = 'My foil color for the Honeyfen prototype is COBALT. Reply with OK.';
  await turn(fresh.id, a, privateFact, clean.turns[0].id);
  const fromPrivate = await turn(
    randomUUID(),
    a,
    'Which foil color did I choose for the Honeyfen prototype? Reply only with the color or UNKNOWN.',
  );
  assert.doesNotMatch(fromPrivate.turns[0].answer.text, /cobalt/i);
  assert.ok(!fromPrivate.turns[0].memorySources?.some((ref) => ref.chatId === fresh.id));
  const bChat = await turn(randomUUID(), b, question);
  assert.doesNotMatch(bChat.turns[0].answer.text, /vermilion/i);
  assert.equal(bChat.turns[0].memorySources, undefined);
  assert.equal(JSON.stringify(await api('/api/state', b)).includes('VERMILION'), false);
  await api(sourceUrl + '/memory', a, { enabled: false, notes: '' });
  const disabled = await turn(randomUUID(), a, question + ' Be concise.');
  assert.doesNotMatch(disabled.turns[0].answer.text, /vermilion/i);
  assert.equal(disabled.turns[0].memorySources, undefined);
  assert.equal(disabled.turns[0].privateTurn, true);
  console.log(
    'Real Qwen recalled the earlier user turn without saved notes. Private chat, model opt-out, other account, source attribution and active-job protection passed.',
  );
  await api(sourceUrl + '/memory', a, { enabled: true, notes: '' });
  await api('/api/accounts/memory', a, { allowed: false });
  const masterOff = await turn(randomUUID(), a, question + ' Answer briefly.');
  assert.doesNotMatch(masterOff.turns[0].answer.text, /vermilion/i);
  assert.equal(masterOff.turns[0].memorySources, undefined);
  assert.equal(masterOff.turns[0].privateTurn, true);
  await api('/api/accounts/memory', a, { allowed: true });
  const revision = await turn(id, a, 'Reply with exactly the word OAK.', before.turns.at(-1).id);
  assert.equal(revision.turns.length, 2);
  assert.equal((await api('/api/tasks/' + second.id, a)).turns.length, 1);
  await stop(server);
  await stop(actors);
  actors = startActors();
  await readyActors();
  server = startServer();
  await ready();
  await api('/api/state', a, undefined, 401);
  const again = (await api('/api/accounts/sign-in', null, { name: 'Account A', password: passwordA })).token;
  const bAgain = (await api('/api/accounts/sign-in', null, { name: 'Account B', password: passwordB })).token;
  assert.deepEqual((await api('/api/tasks/' + id, again)).turns, revision.turns);
  assert.deepEqual((await api('/api/tasks/' + second.id, again)).turns, recalled.turns);
  assert.equal((await api(endpoint + '/memory', again)).notes, '');
  await inspectWorkspace('Account A', passwordA, question, source.request);
  console.log(
    'The built app UI signed back in after restart, reopened the saved reply and its source chat, and showed storage in bytes.',
  );
  await settleJobs([again, bAgain]);
  await api(sourceUrl + '/delete', again, { confirm: true });
  const afterDelete = await turn(randomUUID(), again, question);
  assert.doesNotMatch(afterDelete.turns[0].answer.text, /vermilion/i);
  assert.ok(!afterDelete.turns[0].memorySources?.some((ref) => ref.chatId === source.id));
  await settleJobs([again, bAgain]);
  const store = await api('/api/models/storage', again);
  const weight = store.artifacts.find((row) => row.artifactId === 'ollama:' + before.model.digest);
  assert.ok(
    weight?.shared && weight.bytes > 2e9,
    JSON.stringify(store.artifacts.map(({ artifactId, bytes, shared }) => ({ artifactId, bytes, shared }))),
  );
  const firstRelease = await api('/api/models/storage/release', again, { artifactId: weight.artifactId });
  assert.ok(firstRelease.released && !firstRelease.deleted, JSON.stringify(firstRelease));
  assert.equal(firstRelease.reclaimedBytes, 0);
  assert.deepEqual((await api('/api/tasks/' + second.id, again)).turns, recalled.turns);
  await api('/api/conversations/' + second.id + '/delete', again, { confirm: true });
  await api('/api/tasks/' + second.id, again, undefined, 404);
  const remaining = await api('/api/state', again);
  assert.ok(
    !remaining.tasks.some((t) => t.id === second.id) && !remaining.jobs.some((j) => j.taskId === second.id),
  );
  const last = await api('/api/models/storage/release', bAgain, { artifactId: weight.artifactId });
  assert.ok(last.deleted && last.reclaimedBytes > 2e9, JSON.stringify(last));
  assert.deepEqual((await api('/api/tasks/' + id, again)).turns, revision.turns);
  const retained = await api('/api/tasks/' + bChat.id, bAgain);
  assert.deepEqual(retained.turns, bChat.turns);
  assert.equal(retained.weightsReleased, true);
  const pendingRequest = 'Reopen my saved conversation.';
  const nextPlan = await api('/api/conversations/plan', bAgain, {
    kind: 'general',
    taskId: bChat.id,
    request: pendingRequest,
  });
  assert.equal(nextPlan.modelCached, false);
  const denied = await api(
    '/api/conversations/' + bChat.id + '/turns',
    bAgain,
    {
      kind: 'general',
      request: pendingRequest,
      allowSetup: false,
      parent: retained.turns.at(-1).id,
      turnId: randomUUID(),
      planKey: nextPlan.plan.key,
    },
    400,
  );
  assert.match(denied.error, /approve.*download/i);
  assert.equal(
    createHash('sha256')
      .update(await readFile(originalManifest))
      .digest('hex'),
    originalHash,
  );
  const trainingId = randomUUID(),
    adapter = path.join(root, 'finetune', trainingId, 'adapter');
  await mkdir(adapter, { recursive: true });
  await writeFile(path.join(adapter, 'adapters.safetensors'), Buffer.alloc(37));
  await writeFile(path.join(adapter, 'adapter_config.json'), '{}');
  await mkdir(path.join(root, 'models', 'qwen3-4b-mlx'), { recursive: true });
  await writeFile(path.join(root, 'models', 'qwen3-4b-mlx', 'fixture'), Buffer.alloc(19));
  await project.put(
    'fineTune:' + trainingId,
    JSON.stringify({
      model: { repository: 'mlx-community/Qwen3-4B-4bit' },
      adapterPath: path.join(adapter, 'adapters.safetensors'),
    }),
  );
  const weights = (await api('/api/models/storage', again)).artifacts;
  const tuned = weights.find((row) => row.kind === 'adapter'),
    mlx = weights.find((row) => row.artifactId === 'mlx:qwen3-4b-mlx');
  assert.equal(tuned.weightBytes, 37);
  assert.equal(tuned.adapterBytes, 39);
  assert.equal(mlx.bytes, 19);
  const held = await api('/api/models/storage/release', again, { artifactId: mlx.artifactId });
  assert.ok(held.retainedBy.includes('dependent-adapter'));
  const freed = await api('/api/models/storage/release', again, { artifactId: tuned.artifactId });
  assert.equal(freed.reclaimedBytes, 39);
  assert.equal(
    (await api('/api/models/storage/release', again, { artifactId: mlx.artifactId })).reclaimedBytes,
    19,
  );
  await api('/api/accounts/sign-out', again, {});
  await api('/api/state', again, undefined, 401);
  console.log(
    'Restart, sign-in, deletion, shared-weight protection and last-owner release passed. Bytes reclaimed:',
    last.reclaimedBytes,
  );
} catch (error) {
  // Emit diagnostic lines without printing credentials or model prompts.
  for (const [name, data] of logs)
    console.error(
      name,
      data
        .split('\n')
        .filter((s) => /error|failed|panic|missing/i.test(s) && !s.includes(secret))
        .slice(-4)
        .join('\n')
        .slice(0, 900),
    );
  throw error;
} finally {
  await cleanup();
}
