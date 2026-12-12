import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {recommendModels, catalog, catalogModel} from '../lib/model-catalog.mjs';
import {modelFit, starterPick, catalogFit, preferredForChat, modelName, FIT_LABELS} from '../lib/model-fit.mjs';
import {starterView} from '../web/src/welcome.js';

// Declared, simulated Apple silicon profiles (not measurements of these Macs).
// Typical available memory is 70% of total: macOS and a few apps hold the rest.
const SIZES = [8, 16, 18, 24, 32, 36, 48, 64, 96, 128];
const mac = (memoryGB, extra = {}) => ({platform:'darwin', arch:'arm64', memoryGB,
  availableMemoryGB:Math.round(memoryGB * 0.7 * 10) / 10, freeDiskGB:200, ...extra});
const env = (machine, extra = {}) => ({machine, runtimes:{ollama:{ready:true}}, models:[], ...extra});
const QWEN = catalogModel('qwen3:4b'), CODER = catalogModel('qwen2.5-coder:1.5b');
const REQUESTS = [{request:'Summarize my notes'}, {request:'Explain this Python function'},
  {request:'Summarize a document', inputKind:'document'}, {request:'Summarize text', preferences:{priority:'speed'}},
  {request:'Summarize text', preferences:{priority:'quality'}}];

test('fit labels per reviewed model across simulated Mac sizes', () => {
  const expected = {
    8:  {'qwen3:4b':'tight', 'qwen2.5-coder:1.5b':'fits'},
    16: {'qwen3:4b':'fits', 'qwen2.5-coder:1.5b':'fits'},
  };
  for (const size of SIZES) {
    const want = expected[size] ?? {'qwen3:4b':'fits', 'qwen2.5-coder:1.5b':'fits'};
    for (const model of catalog) {
      const fit = modelFit(model, mac(size));
      assert.equal(fit.fit, want[model.id], `${model.id} on ${size} GB`);
      assert.equal(fit.label, FIT_LABELS[fit.fit]);
      assert.match(fit.reason, /\d+ GB/);
    }
  }
  assert.equal(FIT_LABELS.fits, 'Runs well on this Mac');
  assert.equal(FIT_LABELS.tight, 'Will run, but close other apps');
  assert.equal(FIT_LABELS['too-big'], 'Too big for this Mac');
});

test('fit labels for low memory, low available memory, low disk and unsupported machines', () => {
  assert.deepEqual(modelFit(QWEN, mac(4)), {fit:'too-big', label:'Too big for this Mac', reason:'Needs a Mac with at least 8 GB of memory; this one has 4 GB.'});
  assert.equal(modelFit(QWEN, mac(32, {availableMemoryGB:3})).fit, 'tight');
  assert.match(modelFit(QWEN, mac(32, {availableMemoryGB:3})).reason, /free now/);
  assert.equal(modelFit(CODER, mac(32, {availableMemoryGB:3})).fit, 'fits');
  const lowDisk = mac(32, {freeDiskGB:4});
  assert.equal(modelFit(QWEN, lowDisk).fit, 'too-big');
  assert.match(modelFit(QWEN, lowDisk).reason, /free on disk to download/);
  assert.equal(modelFit(CODER, lowDisk).fit, 'fits');
  // An installed model needs no download space.
  assert.equal(modelFit(QWEN, lowDisk, {installed:true}).fit, 'fits');
  for (const machine of [mac(64, {arch:'x64'}), mac(64, {platform:'linux'}), mac(64, {platform:'win32', arch:'x64'})])
    for (const model of catalog) assert.equal(modelFit(model, machine).fit, 'unsupported');
  // Falls back to free memory when the reclaimable estimate is missing.
  assert.equal(modelFit(QWEN, {...mac(16), availableMemoryGB:undefined, freeMemoryGB:2}).fit, 'tight');
});

test('starter pick per simulated Mac uses the reviewed catalog', () => {
  for (const size of SIZES) {
    const starter = starterPick(mac(size), catalog);
    assert.equal(starter.modelId, 'qwen3:4b', size + ' GB');
    assert.equal(starter.setup, 'chat');
    assert.equal(starter.fit, size === 8 ? 'tight' : 'fits');
    assert.equal(starter.headline, 'We suggest Qwen3 4B for this Mac');
    assert.equal('tier' in starter, false, 'no fixed memory tier');
    if (starter.fit === 'fits') assert.match(starter.why, new RegExp(`runs well on a Mac with ${size} GB of memory`));
  }
  assert.equal(starterPick(mac(32, {freeDiskGB:4}), catalog), null);
  assert.equal(starterPick(mac(64, {arch:'x64'}), catalog), null);
  assert.equal(starterPick(mac(4), catalog), null);
  assert.equal(starterPick(mac(32, {availableMemoryGB:3}), catalog).fit, 'tight');
  const installed = starterPick(mac(32, {freeDiskGB:4}), catalog, [{id:QWEN.id, digest:'sha256:' + QWEN.digest}]);
  assert.equal(installed.installed, true);
  assert.equal(installed.downloadGB, 0);
  assert.equal(modelName(QWEN), 'Qwen3 4B');
  assert.equal(modelName({id:'qwen3:14b'}), 'Qwen3 14B');
});

test('recommendModels never selects a model that is too big for the simulated Mac', () => {
  const profiles = [...SIZES.map(size => mac(size)), mac(4), mac(32, {availableMemoryGB:3}), mac(32, {freeDiskGB:4}),
    mac(8, {availableMemoryGB:2}), mac(64, {arch:'x64'}), mac(64, {platform:'linux'})];
  for (const machine of profiles) for (const input of REQUESTS) {
    const report = recommendModels(input, env(machine));
    for (const candidate of report.candidates) {
      assert.ok(['fits', 'tight', 'too-big', 'unsupported'].includes(candidate.fit));
      assert.equal(candidate.fitLabel, FIT_LABELS[candidate.fit]);
      if (['too-big', 'unsupported'].includes(candidate.fit)) assert.equal(candidate.compatible, false);
    }
    if (report.selected) {
      assert.ok(report.selected.compatible);
      assert.ok(['fits', 'tight'].includes(report.selected.fit), `${report.selected.id} on ${machine.memoryGB} GB`);
    }
  }
  assert.equal(recommendModels(REQUESTS[0], env(mac(8))).selected.id, 'qwen2.5-coder:1.5b');
  assert.equal(recommendModels(REQUESTS[0], env(mac(16))).selected.id, 'qwen3:4b');
  assert.equal(recommendModels(REQUESTS[0], env(mac(64, {arch:'x64'}))).selected, null);
});

// Hypothetical larger entries, NOT reviewed artifacts: they show that a bigger
// tier is a data-only catalog addition once its manifest has been verified.
// Marked verified (as a promoted entry would be) so the capability rule applies; the
// sizes are invented fixtures, not measurements.
const hypothetical = [
  {...QWEN, id:'example-general:8b', name:'Example 8B', starterSetup:undefined, paramsB:8, digest:'0'.repeat(64), downloadGB:5.2, memoryBudgetGB:10, diskBudgetGB:10, minSystemMemoryGB:16},
  {...QWEN, id:'example-general:14b', name:'Example 14B', starterSetup:undefined, paramsB:14, digest:'1'.repeat(64), downloadGB:9.3, memoryBudgetGB:14, diskBudgetGB:14, minSystemMemoryGB:24},
  {...QWEN, id:'example-general:32b', name:'Example 32B', starterSetup:undefined, paramsB:32, digest:'2'.repeat(64), downloadGB:20, memoryBudgetGB:26, diskBudgetGB:26, minSystemMemoryGB:48},
  {...CODER, id:'example-coder:7b', name:'Example Coder 7B', paramsB:7, digest:'3'.repeat(64), downloadGB:4.7, memoryBudgetGB:9, diskBudgetGB:9, minSystemMemoryGB:16},
];
const bigger = [...catalog, ...hypothetical];

test('bigger simulated Macs prefer bigger reviewed models when memory allows', () => {
  // No fixed tiers: each model's declared minimum memory and working budget
  // decide (lib/mac-capability.mjs). A model is preferred when its budget fits
  // in 62.5% of the Mac's memory (an estimate), and it must also fit what is
  // free right now to run well.
  const starters = {8:'qwen3:4b', 16:'example-general:8b', 18:'example-general:8b', 24:'example-general:14b', 32:'example-general:14b',
    36:'example-general:14b', 48:'example-general:32b', 64:'example-general:32b', 96:'example-general:32b', 128:'example-general:32b'};
  const general = {...starters, 8:'qwen2.5-coder:1.5b'};
  const code = {8:'qwen2.5-coder:1.5b'};
  for (const size of SIZES) {
    const starter = starterPick(mac(size), bigger);
    assert.equal(starter.modelId, starters[size], 'starter on ' + size + ' GB');
    assert.equal(starter.setup, starter.modelId === 'qwen3:4b' ? 'chat' : 'catalog');
    assert.equal(recommendModels(REQUESTS[0], env(mac(size), {catalog:bigger})).selected.id, general[size], 'general on ' + size + ' GB');
    assert.equal(recommendModels(REQUESTS[1], env(mac(size), {catalog:bigger})).selected.id, code[size] ?? 'example-coder:7b', 'code on ' + size + ' GB');
    // Speed keeps the small model however big the Mac is.
    assert.equal(recommendModels(REQUESTS[3], env(mac(size), {catalog:bigger})).selected.id, 'qwen2.5-coder:1.5b');
    // Every pick needs no more memory than the Mac has.
    const picked = bigger.find(model => model.id === starter.modelId);
    assert.ok(picked.minSystemMemoryGB <= size, 'starter fits ' + size + ' GB');
  }
  // The same model is preferred or not by the Mac's memory alone, not a size class.
  const big32 = hypothetical.find(model => model.id === 'example-general:32b');
  assert.deepEqual(SIZES.map(size => preferredForChat(big32, mac(size))), SIZES.map(size => size >= 48));
  // Any memory size is treated by the same arithmetic: 42 GB has room for the
  // 32B's working budget but not its 48 GB minimum, so it gets the 14B.
  assert.equal(starterPick(mac(42), bigger).modelId, 'example-general:14b');
  // Little free memory right now steps the starter down to one that runs well.
  assert.equal(starterPick(mac(64, {availableMemoryGB:16}), bigger).modelId, 'example-general:14b');
  // Low disk rules out the big downloads.
  assert.equal(starterPick(mac(64, {freeDiskGB:12}), bigger).modelId, 'example-general:8b');
  // Labels stay truthful about memory; offered says whether this Mac has the model's minimum memory.
  const fit16 = catalogFit(mac(16), bigger);
  assert.deepEqual(Object.fromEntries(fit16.map(item => [item.id, item.fit])), {'qwen3:4b':'fits', 'qwen2.5-coder:1.5b':'fits', 'example-general:8b':'fits',
    'example-general:14b':'too-big', 'example-general:32b':'too-big', 'example-coder:7b':'fits'});
  assert.deepEqual(fit16.filter(item => item.offered).map(item => item.id), ['qwen3:4b', 'qwen2.5-coder:1.5b', 'example-general:8b', 'example-coder:7b']);
});

test('first-launch view makes one suggestion with one setup action', () => {
  const starter = starterPick(mac(16), catalog);
  const offer = {modelId:'mlx-community/Qwen3-4B-4bit', revision:'r', downloadGB:2.3};
  const view = starterView({starter, offer});
  assert.equal(view.headline, 'We suggest Qwen3 4B for this Mac.');
  assert.match(view.why, /runs well/);
  assert.equal(view.action, 'chat');
  assert.equal(view.button, 'Download · 2.30 GB');
  assert.equal(starterView({starter, offer:null, chatReady:true}).text, 'The text model is ready on this Mac.');
  assert.equal(starterView({starter, offer:null, chatReady:true}).action, null);
  assert.match(starterView({starter, offer:null, chatReady:false, chatSetupError:'Needs 5 GB available'}).note, /Needs 5 GB/);
  assert.equal(starterView({starter, offer, setupJob:{status:'running', stage:'Downloading', progress:{completed:1, total:4}}}).note, 'Downloading · 25%');
  const larger = starterPick(mac(32), bigger);
  const catalogView = starterView({starter:larger, offer});
  assert.equal(catalogView.action, 'catalog');
  assert.equal(catalogView.button, 'Set up Example 14B · 9.30 GB');
  assert.equal(starterView({starter:{...larger, installed:true}, offer}).action, null);
  const none = starterView({starter:null, offer:null, catalogFit:catalogFit(mac(64, {arch:'x64'}), catalog)});
  assert.equal(none.text, 'No reviewed model runs on this Mac yet.');
  assert.match(none.note, /Apple silicon/);
  assert.equal(none.action, null);
});

test('welcome uses verified chat readiness even if the separate catalog install cannot fit', () => {
  const machine = mac(8, { freeDiskGB: 1, availableMemoryGB: 5.5 });
  const starter = starterPick(machine, catalog);
  const fit = catalogFit(machine, catalog);
  assert.equal(starter, null);
  assert.equal(fit[0].fit, 'too-big');
  const chatReadyModel = { id: 'mlx-community/Qwen3-4B-4bit', runtime: 'mlx' };
  const ready = starterView({ starter, catalogFit: fit, chatReady: true, chatReadyModel });
  assert.match(ready.text, /^Qwen3-4B-4bit is ready/);
  assert.equal(ready.action, null);
  assert.equal(ready.showStarter, false);
  // A cached, usable model also avoids a second optional catalog download.
  const suggestion = starterPick(mac(32), bigger);
  assert.equal(suggestion.setup, 'catalog');
  assert.equal(starterView({ starter: suggestion, chatReady: true, chatReadyModel }).action, null);
  assert.match(starterView({ starter, catalogFit: fit, chatReady: false }).text, /No reviewed model runs/);
});


test('8 GiB fallback exposes the exact Ollama artifact and requires a matching explicit approval', async () => {
  const {chatSetupStatus, approveChatSetup} = await import('../lib/chat-setup.mjs');
  const {modelBytes, reviewedManifest} = await import('../lib/model-download.mjs');
  const machine = mac(8, {availableMemoryGB:4, freeDiskGB:4});
  const missing = async () => ({modelCached:false, runtimeReady:false, setupDownloadBytes:0});
  const status = await chatSetupStatus(env(machine), missing);
  const {name, downloadGB, ...receipt} = status.offer;
  assert.deepEqual(receipt, {runtime:'ollama', modelId:CODER.id, digest:CODER.digest, byteLimit:modelBytes(reviewedManifest(CODER))});
  assert.equal(downloadGB, receipt.byteLimit / 1e9);
  assert.match(name, /Qwen.*Coder.*1.5B/);
  const starter = starterPick(machine, catalog), fit = catalogFit(machine, catalog);
  assert.equal(starter, null, 'the general-only catalog suggestion has no compatible model');
  const shown = starterView({starter, offer:status.offer, chatReady:status.ready, catalogFit:fit});
  assert.equal(shown.action, 'chat');
  assert.equal(shown.button, 'Download · 0.99 GB');
  assert.match(shown.text, /Qwen.*Coder.*offline/);
  const queued = [];
  const enqueue = async () => assert.fail('Ollama must use the durable Welcome admission');
  const enqueueWelcome = async (candidate, retryJobId) => {
    queued.push({candidate, retryJobId});
    return {id:'fixture-install'};
  };
  for (const invalid of [null, {revision:'old'}, {...receipt,byteLimit:receipt.byteLimit + 1}, {...receipt,digest:'wrong'},
    {...receipt,modelId:QWEN.id}, {...receipt,runtime:'mlx'}, {...receipt,retryJobId:'invalid'}])
    await assert.rejects(approveChatSetup(invalid, status.offer, enqueue, enqueueWelcome), /availability changed/);
  assert.deepEqual(queued, []);
  assert.equal((await approveChatSetup(receipt, status.offer, enqueue, enqueueWelcome)).id, 'fixture-install');
  assert.equal(queued[0].candidate.byteLimit, receipt.byteLimit);
  const retryJobId = crypto.randomUUID();
  await approveChatSetup({...receipt,retryJobId}, status.offer, enqueue, enqueueWelcome);
  assert.equal(queued[1].retryJobId, retryJobId);
  const cached = await chatSetupStatus(env(machine, {models:[{id:CODER.id,digest:CODER.digest}]}), missing);
  assert.equal(cached.ready, true);
  assert.equal(cached.model.runtime, 'ollama');
  assert.equal(cached.offer, null);
  assert.equal(starterView({chatReady:cached.ready,chatReadyModel:cached.model,catalogFit:fit}).action, null);
  const blocked = await chatSetupStatus(env({...machine,availableMemoryGB:1}), missing);
  assert.equal(blocked.offer, null);
  assert.ok(blocked.error);
});


test('Welcome admits once per artifact and explicit terminal retry through the real actors', () => {
  const fixture = fileURLToPath(new URL('./fixtures/welcome-download-admission.mjs', import.meta.url));
  const result = spawnSync(process.execPath, ['--experimental-test-module-mocks', fixture], {encoding:'utf8',timeout:15000});
  const details = result.stderr?.split(String.fromCharCode(10)).filter(line => !line.startsWith('data:'));
  assert.equal(result.status, 0, details?.join(String.fromCharCode(10)));
});
