#!/usr/bin/env node
// Simulate what Local Lab offers on each Mac, from the MacBook Neo up to the
// largest Mac Studio, using the same rule the app uses (lib/mac-capability.mjs).
// Nothing here reads this computer, downloads a model or runs inference: each
// Mac is a set of declared facts (test/fixtures/mac-profiles.mjs).
//
//   npm run simulate:macs                    today's reviewed models
//   npm run simulate:macs -- --candidates    also the bigger placeholder models,
//                                            with planning numbers (not measured)
//   npm run simulate:macs -- --json          machine-readable output
import {catalog, placeholderCatalog, recommendModels} from '../lib/model-catalog.mjs';
import {promotePlaceholder, tuningBasesFor} from '../lib/model-tiers.mjs';
import {starterPick} from '../lib/model-fit.mjs';
import {tuningTier} from '../lib/tuning-tiers.mjs';
import {CHAT_MEMORY_SHARE, TUNING_MEMORY_SHARE} from '../lib/mac-capability.mjs';
import {REAL_MACS, CANDIDATE_FIXTURES} from '../test/fixtures/mac-profiles.mjs';

const args = new Set(process.argv.slice(2));
const withCandidates = args.has('--candidates');
const models = withCandidates
  ? [...catalog, ...placeholderCatalog.map(entry => promotePlaceholder(entry, {...CANDIDATE_FIXTURES[entry.id],
      digest: '0'.repeat(64), license: 'planning-fixture', verifiedOn: '2000-01-01'}))]
  : catalog;
const env = machine => ({machine, runtimes: {ollama: {ready: true}}, models: [], catalog: models});

const rows = REAL_MACS.map(({name, machine}) => {
  const general = recommendModels({request: 'Summarize my notes'}, env(machine));
  const code = recommendModels({request: 'Explain this Python function'}, env(machine));
  const starter = starterPick(machine, models);
  const tuning = tuningTier(machine);
  return {
    mac: name,
    chatModels: general.candidates.filter(c => c.compatible).map(c => c.id),
    starter: starter ? `${starter.modelId} (${starter.fit})` : 'none',
    codeModel: code.selected?.id ?? 'none',
    tuning: tuning.tier === 'none' ? 'none' : tuning.tier === 'standard' ? 'full recipe' : 'lighter recipe',
    tuningBases: tuningBasesFor(machine).map(base => base.id.split('/').pop()),
  };
});

if (args.has('--json')) {
  console.log(JSON.stringify({withCandidates, chatMemoryShare: CHAT_MEMORY_SHARE, tuningMemoryShare: TUNING_MEMORY_SHARE, rows}, null, 2));
} else {
  console.log(`Simulated Macs, about half their memory free. Memory shares are estimates (chat ${CHAT_MEMORY_SHARE}, tuning ${TUNING_MEMORY_SHARE}), not measurements.`);
  if (withCandidates) console.log('Bigger models use planning numbers, not verified measurements.');
  console.log('');
  const header = ['Mac', 'Chat models that run now', 'Starter pick', 'Code pick', 'Tuning'];
  const table = rows.map(r => [r.mac, r.chatModels.join(', ') || 'none', r.starter, r.codeModel, r.tuning]);
  const widths = header.map((h, i) => Math.max(h.length, ...table.map(row => row[i].length)));
  const line = row => row.map((cell, i) => cell.padEnd(widths[i])).join('  ');
  console.log(line(header));
  console.log(widths.map(w => '-'.repeat(w)).join('  '));
  for (const row of table) console.log(line(row));
}
