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
import { runtimePorts, actorRuntimeURL } from '../lib/runtime-ports.mjs';
import { everydayVersion } from '../test/fixtures/everyday-conversations.mjs';
import { evaluateEveryday } from './everyday-evaluation.mjs';

const exec = promisify(execFile);
const repo = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const supplied = process.argv[2];
if (process.platform !== 'darwin' || process.arch !== 'arm64' || !supplied || !path.isAbsolute(supplied) || process.argv.length !== 3)
  throw Error('Usage on an Apple Silicon Mac: node scripts/everyday-acceptance.mjs /absolute/path/to/test-cache/.local-lab');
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
  const fixtureFile = 'test/fixtures/everyday-conversations.mjs';
  const files = [...new Set([...tracked.split('\0').filter(Boolean), fixtureFile, 'scripts/everyday-acceptance.mjs', 'scripts/everyday-evaluation.mjs'])].sort();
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
    const log = await open(path.join(support, kind + '.log'), 'wx', 0o600);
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
  await evaluateEveryday({ api, storage, report, signal: control.signal });
  // A separate actor puts an already-eligible check ahead of a waiting foreground
  // turn in the queue and verifies the foreground still gets the reservation first.
  const actorCheck = await exec(node, ['scripts/actor-checks.mjs'], {
    cwd: runtime, env: { ...env, TERSE_ACTOR_URL: actorRuntimeURL(ports) }, timeout: 60_000, signal: control.signal,
  });
  report.isolatedActorChecks = JSON.parse(actorCheck.stdout);
} catch (error) {
  report.error = error.message;
} finally {
  let cleaned = services.length === 0;
  try {
    if (services.length) {
      const remaining = await stopServices(services);
      await assertPortsFree(Object.values(ports));
      const markersGone = !(await exists(path.join(storage, 'training-runtime-active.json'))) &&
        !(await exists(path.join(storage, 'finetune-active.json')));
      report.cleanup = { remaining, portsFree: true, markersGone, services: services.map(service =>
        ({ kind: service.kind, group: service.pid, closed: service.closed })) };
      cleaned = remaining.length === 0 && markersGone;
    }
    if (cleaned && !report.error) await rm(support, { recursive: true });
    else report.diagnosticFixture = support;
  } catch (error) {
    report.cleanupError = error.message;
    report.diagnosticFixture = support;
  }
  if (report.error || report.qualification?.error || !report.cleanup?.markersGone || !cleaned || report.cleanupError ||
      !report.isolatedActorChecks?.passed || !report.quality || report.quality.unscored || report.verification.some(check => !check.passed)) {
    report.status = 'incomplete';
    process.exitCode = 1;
  } else {
    report.status = 'complete';
    if (report.quality.cases.passed !== report.quality.cases.total ||
        report.qualification.measurements.some(record => record.status !== 'qualified')) process.exitCode = 2;
  }
  report.completedAt = new Date().toISOString();
  await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(report.status + ' · ' + reportPath);
  if (report.error) console.error(report.error);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.removeListener(sig, stop);
}
