import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {catalog, catalogEntries, placeholderCatalog, catalogModel, installableEntry, manifestFile, recommendModels} from '../lib/model-catalog.mjs';
import {MEMORY_TIERS, memoryTier, isVerifiedEntry, offeredForChat, promotePlaceholder, REQUIRED_VERIFIED_FIELDS,
  tuningBases, tuningBasesFor, isVerifiedTuningBase, WEIGHT_TUNING_HARDWARE} from '../lib/model-tiers.mjs';
import {starterPick, catalogFit} from '../lib/model-fit.mjs';
import {reviewedManifest} from '../lib/model-download.mjs';
import {selectTextSetup} from '../lib/conversation-model.mjs';
import {trainingModel} from '../lib/tool-artifacts.mjs';

// Declared, simulated Apple silicon profiles (not measurements of these Macs).
const PROFILES = [8, 16, 24, 32, 48, 64, 128];
const mac = (memoryGB, extra = {}) => ({platform:'darwin', arch:'arm64', memoryGB,
  availableMemoryGB:Math.round(memoryGB * 0.7 * 10) / 10, freeDiskGB:200, ...extra});
const env = (machine, extra = {}) => ({machine, runtimes:{ollama:{ready:true}}, models:[], ...extra});
const REQUESTS = [{request:'Summarize my notes'}, {request:'Explain this Python function'},
  {request:'Summarize a document', inputKind:'document'}, {request:'Summarize text', preferences:{priority:'speed'}},
  {request:'Summarize text', preferences:{priority:'quality'}}];
const PLACEHOLDER_IDS = placeholderCatalog.map(entry => entry.id);
const placeholder = id => placeholderCatalog.find(entry => entry.id === id);
const sorted = list => [...list].sort();

test('tiers are ordered, cover every Mac and keep today\'s offers up to 24 GB', () => {
  assert.deepEqual(MEMORY_TIERS.map(tier => tier.id), ['8gb', '16gb', '24gb', '32gb', '48gb', '64gb-plus']);
  for (let i = 1; i < MEMORY_TIERS.length; i++) {
    assert.ok(MEMORY_TIERS[i].minMemoryGB > MEMORY_TIERS[i - 1].minMemoryGB);
    assert.ok(MEMORY_TIERS[i].chat.maxParamsB >= MEMORY_TIERS[i - 1].chat.maxParamsB);
    assert.ok(MEMORY_TIERS[i].tune.maxParamsB >= MEMORY_TIERS[i - 1].tune.maxParamsB);
  }
  assert.deepEqual([4, 8, 18, 24, 36, 48, 96, 128, NaN].map(size => memoryTier(size).id),
    ['8gb', '8gb', '16gb', '24gb', '32gb', '48gb', '64gb-plus', '64gb-plus', '8gb']);
  // Up to 24 GB the chat cap is the 4B size the app offers today; tuning starts at 24 GB as the existing gate does.
  for (const size of [8, 16, 24]) assert.equal(memoryTier(size).chat.maxParamsB, 4);
  assert.deepEqual([8, 16, 24].map(size => memoryTier(size).tune.maxParamsB), [0, 0, 4]);
  assert.throws(() => { MEMORY_TIERS[0].chat.maxParamsB = 99; });
});

test('placeholders are clearly marked and never in the catalog', () => {
  assert.deepEqual(PLACEHOLDER_IDS, ['qwen3:8b', 'qwen3:14b', 'qwen2.5-coder:7b', 'qwen3:30b-a3b']);
  for (const entry of placeholderCatalog) {
    assert.equal(entry.verified, false, entry.id);
    assert.equal(entry.placeholder, true, entry.id);
    for (const key of ['digest', 'downloadGB', 'memoryBudgetGB', 'diskBudgetGB', 'minSystemMemoryGB', 'license', 'verifiedOn'])
      assert.equal(entry[key], null, `${entry.id} ${key} stays unknown until verified`);
    assert.match(entry.reason, /^Placeholder:/);
    assert.equal(isVerifiedEntry(entry), false);
    assert.equal(installableEntry(entry), false);
    assert.equal(manifestFile(entry), null, `${entry.id} has no reviewed manifest`);
    assert.equal(existsSync(new URL('../lib/manifests/' + entry.id.replace(':', '-') + '.json', import.meta.url)), false);
    assert.throws(() => catalogModel(entry.id), /reviewed catalog model/);
    assert.throws(() => reviewedManifest(entry), /not been verified/);
    assert.throws(() => entry.verified = true);
  }
  assert.deepEqual(catalog.map(model => model.id), ['qwen3:4b', 'qwen2.5-coder:1.5b']);
  for (const id of PLACEHOLDER_IDS) assert.ok(!catalog.some(model => model.id === id));
  // Every entry marked verified in source actually loads: a half-done promotion fails here instead of vanishing.
  for (const entry of catalogEntries.filter(isVerifiedEntry)) assert.ok(catalog.includes(entry), entry.id + ' manifest must match its digest');
});

test('fail closed: unverified, forged or half-filled entries are never offered or downloaded', () => {
  const qwen = catalogModel('qwen3:4b');
  const forged = [
    ...placeholderCatalog,
    {...placeholder('qwen3:8b'), digest:'a'.repeat(64), downloadGB:5, memoryBudgetGB:9, diskBudgetGB:9, minSystemMemoryGB:16, license:'x', verifiedOn:'2026-12-01'},
    {...qwen, id:'missing-flag:8b', verified:undefined, paramsB:8},
    {...qwen, id:'flag-and-placeholder:8b', placeholder:true, paramsB:8},
    {...qwen, id:'no-digest:8b', digest:null, paramsB:8},
    {...qwen, id:'no-size:8b', downloadGB:null, paramsB:8},
    {...qwen, id:'no-params:8b', paramsB:undefined},
  ];
  for (const entry of forged) {
    assert.equal(isVerifiedEntry(entry), false, entry.id);
    assert.equal(offeredForChat(entry, mac(128)), false, entry.id);
    assert.throws(() => reviewedManifest(entry), /not been verified|Review setup again/, entry.id);
  }
  const everything = [...catalog, ...forged];
  for (const size of PROFILES) {
    const machine = mac(size);
    for (const input of REQUESTS) {
      const report = recommendModels(input, env(machine, {catalog:everything}));
      assert.deepEqual(report.candidates.map(c => c.id).sort(), catalog.map(m => m.id).sort(), `${size} GB`);
      // The app behaves exactly as it does without any placeholder listed.
      assert.deepEqual(report, recommendModels(input, env(machine, {catalog})), `${size} GB ${input.request}`);
    }
    assert.deepEqual(starterPick(machine, everything), starterPick(machine, catalog));
    assert.deepEqual(catalogFit(machine, everything), catalogFit(machine, catalog));
    assert.deepEqual(catalogFit(machine, catalogEntries).map(item => item.id), catalog.map(m => m.id));
  }
  // An installed copy pulled outside the app still is not recommended.
  const pulled = [{id:'qwen3:8b', digest:'sha256:' + 'b'.repeat(64)}];
  assert.equal(recommendModels(REQUESTS[0], env(mac(64), {catalog:catalogEntries, models:pulled})).candidates.some(c => c.id === 'qwen3:8b'), false);
  assert.equal(recommendModels(REQUESTS[0], env(mac(64), {catalog:'not a list'})).selected, null);
});

// Fixture values standing in for what verification on a Mac would fill in.
// The digests hash a fixture manifest; none of these are real measurements.
const fixtureManifest = id => Buffer.from(JSON.stringify({fixture:id}));
const fixtureDigest = id => createHash('sha256').update(fixtureManifest(id)).digest('hex');
const VERIFIED_FIXTURES = {
  'qwen3:8b': {downloadGB:5.2, memoryBudgetGB:10, diskBudgetGB:10, minSystemMemoryGB:16},
  'qwen3:14b': {downloadGB:9.3, memoryBudgetGB:14, diskBudgetGB:14, minSystemMemoryGB:24},
  'qwen2.5-coder:7b': {downloadGB:4.7, memoryBudgetGB:9, diskBudgetGB:9, minSystemMemoryGB:16},
  'qwen3:30b-a3b': {downloadGB:19, memoryBudgetGB:24, diskBudgetGB:24, minSystemMemoryGB:48},
};
const promote = id => promotePlaceholder(placeholder(id), {...VERIFIED_FIXTURES[id], digest:fixtureDigest(id),
  license:'Apache-2.0', verifiedOn:'2026-12-11'});

test('promotion needs every verified field and a matching manifest', () => {
  assert.throws(() => promotePlaceholder(placeholder('qwen3:14b'), {}), /verify and fill digest, downloadGB, memoryBudgetGB, diskBudgetGB, minSystemMemoryGB, license, verifiedOn/);
  assert.throws(() => promotePlaceholder(placeholder('qwen3:14b'), {...VERIFIED_FIXTURES['qwen3:14b'], digest:'not-a-digest', license:'Apache-2.0', verifiedOn:'2026-12-11'}), /Cannot promote/);
  assert.deepEqual(REQUIRED_VERIFIED_FIELDS.filter(key => !(key in placeholder('qwen3:14b'))), []);
  const promoted = promote('qwen3:14b');
  assert.equal(promoted.verified, true);
  assert.equal('placeholder' in promoted, false);
  assert.equal(isVerifiedEntry(promoted), true);
  // Without its manifest in lib/manifests/ it still cannot join the catalog or download.
  assert.equal(installableEntry(promoted), false);
  assert.throws(() => reviewedManifest(promoted), /no reviewed manifest yet/);
  assert.equal(installableEntry(promoted, () => fixtureManifest('qwen3:14b')), true);
  assert.equal(installableEntry(promoted, () => Buffer.from('tampered')), false);
});

test('a promoted entry is offered on 32 GB and larger simulated Macs, not 16 GB', () => {
  const big = promote('qwen3:14b');
  const withBig = [...catalog, big];
  for (const size of PROFILES) {
    const report = recommendModels(REQUESTS[0], env(mac(size), {catalog:withBig}));
    const candidate = report.candidates.find(c => c.id === 'qwen3:14b');
    const offered = size >= 32;
    assert.equal(candidate.compatible, offered, `${size} GB`);
    assert.equal(report.selected.id === 'qwen3:14b', offered, `${size} GB selected ${report.selected.id}`);
    assert.equal(starterPick(mac(size), withBig).modelId === 'qwen3:14b', offered, `${size} GB starter`);
    if (size === 16) assert.match(candidate.reasons.join(' '), /Insufficient total memory/);
    if (size === 24) assert.match(candidate.reasons.join(' '), /memory tier/);
  }
  assert.equal(starterPick(mac(16), withBig).modelId, 'qwen3:4b');
  assert.equal(starterPick(mac(32), withBig).setup, 'catalog');
  assert.equal(catalogFit(mac(16), withBig).find(item => item.id === 'qwen3:14b').offered, false);
  assert.equal(catalogFit(mac(32), withBig).find(item => item.id === 'qwen3:14b').offered, true);
});

test('simulated Macs: which models each would be offered once every candidate is verified', () => {
  const all = [...catalog, ...PLACEHOLDER_IDS.map(promote)];
  const offered = size => recommendModels(REQUESTS[0], env(mac(size), {catalog:all})).candidates.filter(c => c.compatible).map(c => c.id);
  const expected = {
    // 8 GB: Qwen3 4B needs 6 GB free and a typical 8 GB Mac has about 5.6 GB, so only the 1.5B coder runs.
    8: ['qwen2.5-coder:1.5b'],
    16: ['qwen2.5-coder:1.5b', 'qwen3:4b'],
    24: ['qwen2.5-coder:1.5b', 'qwen3:4b'],
    32: ['qwen2.5-coder:1.5b', 'qwen2.5-coder:7b', 'qwen3:14b', 'qwen3:4b', 'qwen3:8b'],
    48: ['qwen2.5-coder:1.5b', 'qwen2.5-coder:7b', 'qwen3:14b', 'qwen3:4b', 'qwen3:8b'],
    64: ['qwen2.5-coder:1.5b', 'qwen2.5-coder:7b', 'qwen3:14b', 'qwen3:30b-a3b', 'qwen3:4b', 'qwen3:8b'],
    128: ['qwen2.5-coder:1.5b', 'qwen2.5-coder:7b', 'qwen3:14b', 'qwen3:30b-a3b', 'qwen3:4b', 'qwen3:8b'],
  };
  const starters = {8:'qwen3:4b', 16:'qwen3:4b', 24:'qwen3:4b', 32:'qwen3:14b', 48:'qwen3:14b', 64:'qwen3:30b-a3b', 128:'qwen3:30b-a3b'};
  const coders = {8:'qwen2.5-coder:1.5b', 16:'qwen2.5-coder:1.5b', 24:'qwen2.5-coder:1.5b', 32:'qwen2.5-coder:7b', 48:'qwen2.5-coder:7b', 64:'qwen2.5-coder:7b', 128:'qwen2.5-coder:7b'};
  for (const size of PROFILES) {
    assert.deepEqual(sorted(offered(size)), expected[size], `${size} GB offered`);
    assert.equal(starterPick(mac(size), all).modelId, starters[size], `${size} GB starter`);
    assert.equal(recommendModels(REQUESTS[1], env(mac(size), {catalog:all})).selected.id, coders[size], `${size} GB code`);
    // Speed still keeps the small model however big the Mac is.
    assert.equal(recommendModels(REQUESTS[3], env(mac(size), {catalog:all})).selected.id, 'qwen2.5-coder:1.5b');
  }
  // Not Apple silicon: nothing, verified or not.
  assert.equal(recommendModels(REQUESTS[0], env(mac(128, {arch:'x64'}), {catalog:all})).selected, null);
  // Today, with only placeholders, every profile gets exactly the current two models.
  for (const size of PROFILES)
    assert.ok(recommendModels(REQUESTS[0], env(mac(size), {catalog:catalogEntries})).candidates.every(c => catalog.some(m => m.id === c.id)));
});

test('tuning tiers: only the reviewed 4B base is offered, from 24 GB, until a bigger base is verified', () => {
  assert.deepEqual(WEIGHT_TUNING_HARDWARE, {memoryGB:24, availableGB:8, diskGB:8});
  assert.deepEqual(tuningBases.filter(isVerifiedTuningBase).map(base => [base.id, base.revision]), [[trainingModel.repository, trainingModel.revision]]);
  for (const base of tuningBases.filter(base => base.placeholder)) {
    assert.equal(base.verified, false);
    assert.equal(base.revision, null);
    assert.equal(isVerifiedTuningBase(base), false);
  }
  const ids = size => tuningBasesFor(mac(size)).map(base => base.id);
  assert.deepEqual(PROFILES.map(size => ids(size).length), [0, 0, 1, 1, 1, 1, 1]);
  assert.deepEqual(tuningBasesFor(mac(128, {arch:'x64'})), []);
  // A verified 8B base (fixture revision and gate) would be offered from 32 GB.
  const base8 = {...tuningBases.find(base => base.paramsB === 8), revision:'c'.repeat(40), license:'Apache-2.0',
    verified:true, placeholder:undefined, hardware:{memoryGB:32, availableGB:14, diskGB:12}};
  const withBase = [...tuningBases, base8];
  assert.deepEqual(PROFILES.map(size => tuningBasesFor(mac(size), withBase).some(base => base.paramsB === 8)),
    [false, false, false, true, true, true, true]);
});

test('weight-tuning gate in conversation setup is unchanged and comes from the tier module', () => {
  const setup = {modelCached:false, runtimeReady:false, setupDownloadBytes:180_000_000};
  const run = machine => selectTextSetup('general', 'Fine-tune a model on my examples', undefined, env(machine), setup);
  assert.equal(run(mac(16, {availableMemoryGB:12})).error,
    'Weight tuning needs 24 GB of memory, 8 GB available and 8 GB free on disk. You can start a regular local chat with less.');
  const ok = run(mac(32, {availableMemoryGB:16}));
  assert.equal(ok.error, null);
  assert.deepEqual(ok.hardware, {memoryGB:24, availableGB:8, diskGB:8});
});
