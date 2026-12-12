import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {catalog, catalogEntries, placeholderCatalog, catalogModel, installableEntry, manifestFile, recommendModels} from '../lib/model-catalog.mjs';
import {isVerifiedEntry, offeredForChat, promotePlaceholder, REQUIRED_VERIFIED_FIELDS,
  tuningBases, tuningBasesFor, isVerifiedTuningBase, WEIGHT_TUNING_HARDWARE} from '../lib/model-tiers.mjs';
import * as modelTiers from '../lib/model-tiers.mjs';
import * as macCapability from '../lib/mac-capability.mjs';
import {CHAT_MEMORY_SHARE, chatBudgetGB, memoryGBOf, meetsChatMinimum, tuningNeeds, canTune} from '../lib/mac-capability.mjs';
import {macFacts, REAL_MACS, CANDIDATE_FIXTURES} from './fixtures/mac-profiles.mjs';
import {tuningTier, tuningBudget, minimumMemoryGB, minimumRequirements, MINIMUM_PEAK_BYTES} from '../lib/tuning-tiers.mjs';
import {starterPick, catalogFit} from '../lib/model-fit.mjs';
import {reviewedManifest} from '../lib/model-download.mjs';
import {selectTextSetup} from '../lib/conversation-model.mjs';
import {trainingModel, smallTrainingModel} from '../lib/tool-artifacts.mjs';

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

test('one rule from each Mac\'s specs: no fixed memory tiers', () => {
  assert.equal('MEMORY_TIERS' in modelTiers, false);
  assert.equal('memoryTier' in modelTiers, false);
  // The chat share is an estimate; tuning has no share or bracket at all.
  assert.equal(CHAT_MEMORY_SHARE, 0.625);
  assert.equal('TUNING_MEMORY_SHARE' in macCapability, false);
  assert.deepEqual([8, 16, 24, 32, 48, 64].map(size => chatBudgetGB(mac(size))), [5, 10, 15, 20, 30, 40]);
  // Exact bytes win over a rounded reading; unknown memory is planned as the smallest Mac.
  assert.equal(memoryGBOf({memoryGB:16, memoryBytes:18 * 2 ** 30}), 18);
  assert.equal(memoryGBOf({}), null);
  assert.equal(meetsChatMinimum(8, {}), true);
  assert.equal(meetsChatMinimum(16, {}), false);
  for (const bad of [null, undefined, 0, -1, NaN, '8']) assert.equal(meetsChatMinimum(bad, mac(128)), false, String(bad));
  // Tuning: a peak is allowed when the idle tuning budget (lib/tuning-tiers.mjs) holds it.
  const GiB = 2 ** 30, peak = MINIMUM_PEAK_BYTES / GiB;
  assert.deepEqual(tuningNeeds(peak), minimumRequirements());
  assert.equal(tuningNeeds(peak).memoryGB, minimumMemoryGB());
  assert.equal(tuningNeeds(0), null);
  for (let size = 4; size <= 512; size++) {
    const facts = {platform:'darwin', arch:'arm64', memoryBytes:size * GiB};
    assert.equal(canTune(peak, facts), peak * GiB <= tuningBudget(facts).bestCaseBytes, size + ' GB');
    // Same answer as the tuner itself, and more memory never takes tuning away.
    assert.equal(canTune(peak, facts), tuningTier({...facts, availableMemoryBytes:size * GiB, freeDiskBytes:1e12}).tier === 'fitted', size + ' GB');
    if (canTune(peak, facts)) assert.ok(canTune(peak, {...facts, memoryBytes:(size + 1) * GiB}), size + ' GB');
    // A peak is allowed exactly when the Mac has at least its derived memory need.
    for (const p of [peak, 6, 8, 20]) assert.equal(canTune(p, facts), size >= tuningNeeds(p).memoryGB, size + ' GB, ' + p);
  }
  // The smallest reviewed base (Qwen3 1.7B) fits an 8 GB Mac's idle budget; a 6 GB machine has no room.
  assert.equal(canTune(peak, macFacts(8, 4, 100)), true);
  assert.equal(canTune(peak, macFacts(6, 3, 100)), false);
  assert.equal(canTune(peak, macFacts(16, 8, 100)), true);
  assert.equal(canTune(peak, macFacts(64, 32, 100, {platform:'darwin', arch:'x64'})), false);
  // Every model's offer moves with memory alone: more memory never takes a model away.
  const entry = catalogModel('qwen3:4b');
  for (let size = 4; size <= 512; size += 2) {
    if (offeredForChat(entry, mac(size))) assert.ok(offeredForChat(entry, mac(size + 2)), size + ' GB');
  }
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
const VERIFIED_FIXTURES = CANDIDATE_FIXTURES;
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

test('a promoted entry is offered on every Mac with its verified minimum memory, and on no smaller one', () => {
  const big = promote('qwen3:14b');
  const withBig = [...catalog, big];
  for (const size of PROFILES) {
    const report = recommendModels(REQUESTS[0], env(mac(size), {catalog:withBig}));
    const candidate = report.candidates.find(c => c.id === 'qwen3:14b');
    const offered = size >= big.minSystemMemoryGB;
    assert.equal(candidate.compatible, offered, `${size} GB`);
    assert.equal(report.selected.id === 'qwen3:14b', offered, `${size} GB selected ${report.selected.id}`);
    assert.equal(starterPick(mac(size), withBig).modelId === 'qwen3:14b', offered, `${size} GB starter`);
    if (!offered) assert.match(candidate.reasons.join(' '), /Insufficient total memory/);
  }
  assert.equal(starterPick(mac(16), withBig).modelId, 'qwen3:4b');
  assert.equal(starterPick(mac(24), withBig).setup, 'catalog');
  assert.equal(catalogFit(mac(16), withBig).find(item => item.id === 'qwen3:14b').offered, false);
  assert.equal(catalogFit(mac(24), withBig).find(item => item.id === 'qwen3:14b').offered, true);
  // If verification measures a bigger need, the same rule moves it up with no other change.
  const measured = promotePlaceholder(placeholder('qwen3:14b'), {...VERIFIED_FIXTURES['qwen3:14b'], minSystemMemoryGB:32,
    digest:fixtureDigest('qwen3:14b'), license:'Apache-2.0', verifiedOn:'2026-12-11'});
  assert.deepEqual(PROFILES.map(size => offeredForChat(measured, mac(size))), PROFILES.map(size => size >= 32));
});

test('simulated Macs: which models each would be offered once every candidate is verified', () => {
  const all = [...catalog, ...PLACEHOLDER_IDS.map(promote)];
  const offered = size => recommendModels(REQUESTS[0], env(mac(size), {catalog:all})).candidates.filter(c => c.compatible).map(c => c.id);
  const expected = {
    // 8 GB: Qwen3 4B needs 6 GB free and a typical 8 GB Mac has about 5.6 GB, so only the 1.5B coder runs.
    8: ['qwen2.5-coder:1.5b'],
    16: ['qwen2.5-coder:1.5b', 'qwen2.5-coder:7b', 'qwen3:4b', 'qwen3:8b'],
    24: ['qwen2.5-coder:1.5b', 'qwen2.5-coder:7b', 'qwen3:14b', 'qwen3:4b', 'qwen3:8b'],
    32: ['qwen2.5-coder:1.5b', 'qwen2.5-coder:7b', 'qwen3:14b', 'qwen3:4b', 'qwen3:8b'],
    48: ['qwen2.5-coder:1.5b', 'qwen2.5-coder:7b', 'qwen3:14b', 'qwen3:30b-a3b', 'qwen3:4b', 'qwen3:8b'],
    64: ['qwen2.5-coder:1.5b', 'qwen2.5-coder:7b', 'qwen3:14b', 'qwen3:30b-a3b', 'qwen3:4b', 'qwen3:8b'],
    128: ['qwen2.5-coder:1.5b', 'qwen2.5-coder:7b', 'qwen3:14b', 'qwen3:30b-a3b', 'qwen3:4b', 'qwen3:8b'],
  };
  const starters = {8:'qwen3:4b', 16:'qwen3:8b', 24:'qwen3:14b', 32:'qwen3:14b', 48:'qwen3:30b-a3b', 64:'qwen3:30b-a3b', 128:'qwen3:30b-a3b'};
  const coders = {8:'qwen2.5-coder:1.5b', 16:'qwen2.5-coder:7b', 24:'qwen2.5-coder:7b', 32:'qwen2.5-coder:7b', 48:'qwen2.5-coder:7b', 64:'qwen2.5-coder:7b', 128:'qwen2.5-coder:7b'};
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

test('tuning bases: the reviewed 4B and 1.7B bases are offered wherever their estimated peaks fit, until a bigger base is verified', () => {
  // The separate sales recipe keeps its own gate.
  assert.deepEqual(WEIGHT_TUNING_HARDWARE, {memoryGB:24, availableGB:8, diskGB:8});
  assert.deepEqual(tuningBases.filter(isVerifiedTuningBase).map(base => [base.id, base.revision]), [[trainingModel.repository, trainingModel.revision], [smallTrainingModel.repository, smallTrainingModel.revision]]);
  for (const base of tuningBases.filter(base => base.placeholder)) {
    assert.equal(base.verified, false);
    assert.equal(base.revision, null);
    assert.equal(isVerifiedTuningBase(base), false);
  }
  // Each base's peak is its smallest settings'. The 1.7B fits the 8 GB profile; the 4B starts at 16 GB.
  const sim = size => macFacts(size, size / 2, 100);
  const ids = size => tuningBasesFor(sim(size)).map(base => base.id);
  assert.deepEqual(PROFILES.map(size => ids(size)), PROFILES.map(size => size === 8
    ? [smallTrainingModel.repository] : [trainingModel.repository, smallTrainingModel.repository]));
  assert.deepEqual(PROFILES.map(size => ids(size).length > 0), PROFILES.map(size => tuningTier(sim(size)).tier !== 'none'));
  assert.deepEqual(tuningBasesFor(macFacts(128, 64, 100, {platform:'darwin', arch:'x64'})), []);
  // A verified 8B base with a fixture peak of 12 GB (not measured) would be offered where the idle budget holds 12 GB.
  const base8 = {...tuningBases.find(base => base.paramsB === 8), revision:'c'.repeat(40), license:'Apache-2.0',
    verified:true, placeholder:undefined, peakGB:12};
  const withBase = [...tuningBases, base8];
  assert.deepEqual(PROFILES.map(size => tuningBasesFor(sim(size), withBase).some(base => base.paramsB === 8)),
    PROFILES.map(size => size >= tuningNeeds(12).memoryGB));
  assert.deepEqual(PROFILES.map(size => tuningBasesFor(sim(size), withBase).some(base => base.paramsB === 8)),
    [false, false, true, true, true, true, true]);
  assert.equal(isVerifiedTuningBase({...base8, peakGB:null}), false);
});

test('weight tuning in conversation setup follows the Mac\'s specs', () => {
  const setup = {modelCached:false, runtimeReady:false, setupDownloadBytes:180_000_000};
  const run = machine => selectTextSetup('general', 'Fine-tune a model on my examples', undefined, env(machine), setup);
  const needs = machine => {
    const tier = tuningTier(machine), req = tier.requirements ?? minimumRequirements();
    return {memoryGB:req.memoryGB, availableGB:req.availableMemoryGB, diskGB:req.freeDiskGB};
  };
  // An 8 GB Mac now gets the smaller reviewed base, sized to its readings.
  const small = run(macFacts(8, 5, 100));
  assert.equal(small.error, null);
  assert.equal(small.model.id, smallTrainingModel.repository);
  assert.equal(small.tuning.tier, 'fitted');
  assert.match(small.tuning.summary, /^Tuning Qwen3 1\.7B on this 8 GB Mac/);
  assert.deepEqual(small.hardware, needs(macFacts(8, 5, 100)));
  // Below that, no reviewed base fits, and chat still works.
  assert.match(run(macFacts(6, 3, 100)).error, /about 8 GB in all \(an estimate\)\. This Mac has 6 GB\. You can still chat/);
  for (const [size, free] of [[16, 8], [32, 16], [128, 64]]) {
    const result = run(macFacts(size, free, 100));
    assert.equal(result.error, null, size + ' GB');
    // No brackets: the settings are fitted to this Mac's readings.
    assert.equal(result.tuning.tier, 'fitted', size + ' GB');
    assert.equal(result.tuning.summary, tuningTier(macFacts(size, free, 100)).summary);
    assert.deepEqual(result.hardware, needs(macFacts(size, free, 100)));
  }
});

test('real Mac configurations, MacBook Neo to Mac Studio: what each is offered today', () => {
  const runsNow = machine => recommendModels(REQUESTS[0], env(machine)).candidates.filter(c => c.compatible).map(c => c.id).sort();
  for (const {name, memoryGB, machine} of REAL_MACS) {
    const tier = tuningTier(machine).tier;
    const starter = starterPick(machine, catalog);
    assert.equal(starter.modelId, 'qwen3:4b', name);
    if (memoryGB <= 8) {
      // An 8 GB Mac (MacBook Neo, base Airs): chat with the small models; the 4B is suggested but tight.
      // Tuning uses the smaller reviewed base (Qwen3 1.7B), and waits for about 4.2 GB free (an estimate).
      assert.equal(starter.fit, 'tight', name);
      assert.deepEqual(runsNow(machine), ['qwen2.5-coder:1.5b'], name);
      assert.equal(tier, 'fitted', name);
      assert.equal(tuningTier(machine).base.name, 'Qwen3 1.7B', name);
    } else {
      assert.equal(starter.fit, 'fits', name);
      assert.deepEqual(runsNow(machine), ['qwen2.5-coder:1.5b', 'qwen3:4b'], name);
      // Settings are fitted to this Mac's readings, not picked by memory bracket.
      assert.equal(tier, 'fitted', name);
    }
    assert.ok(starter.why.length > 0 && !/tier/i.test(starter.why), name);
  }
  // The rule has no upper limit: a 512 GB Mac works like any other.
  assert.ok(REAL_MACS.some(profile => profile.memoryGB === 512));
  assert.ok(REAL_MACS.some(profile => /MacBook Neo/.test(profile.name)));
});
