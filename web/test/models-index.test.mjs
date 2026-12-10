import test from 'node:test';
import assert from 'node:assert/strict';
import {buildModelsIndex, filterModelsIndex, groupByDate, dateGroupFor, modelKeyFor, lastUsedLabel} from '../src/models-index.js';
import {chatRows} from '../src/chat-history.js';
import {queueSummary} from '../src/activity-state.js';

const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h).getTime();
const NOW = at(2026, 12, 10, 15);
const chat = (id, request, extra = {}) => ({id, kind:'conversation', recipeKind:'general', request, createdAt:extra.createdAt ?? 1, turns:[], ...extra});
const adapter = sha => ({binding:{adapter:{path:'/private/run/' + sha, files:{'adapters.safetensors':{sha256:sha}}}}});

test('models come from saved tools, monthly reports, profiles and shared tuned weights; recent lists every chat', () => {
  const snapshot = {
    tasks: [
      {id:'email-tool', request:'Answer support email', completedAt:at(2026,12,1), toolResult:{recipeKind:'email', request:'Answer support email', createdAt:at(2026,12,1)}},
      {id:'sales-tool', request:'Weekly sales', completedAt:at(2026,11,2), toolResult:{name:'Sales reporting', request:'Weekly sales', createdAt:at(2026,11,2)}},
      {id:'run', kind:'trend', trendResult:{reusedToolId:'hours', completedAt:at(2026,12,9)}},
      chat('quick', 'What is a monad?', {createdAt:at(2026,12,10,9)}),
      chat('tuned-1', 'Reply like me', {createdAt:at(2026,12,3), prepared:adapter('abc')}),
      chat('tuned-2', 'Second reply chat', {createdAt:at(2026,12,8), prepared:adapter('abc')}),
      chat('writer-chat', 'Draft a post', {createdAt:at(2026,12,7), personalProfile:{id:'writer', name:'Writer'}}),
      chat('ghost-chat', 'Old profile chat', {createdAt:at(2026,10,1), personalProfile:{id:'gone', name:'Retired voice'}}),
    ],
    jobs: [{id:'j', taskId:'email-tool', kind:'tool-run', status:'ready', createdAt:at(2026,12,5), finishedAt:at(2026,12,5)}],
    trendTools: [{id:'hours', title:'Hours by month', rangeMode:'file', createdAt:at(2026,11,20)}],
    profiles: [{id:'writer', name:'Writer', kind:'writing'}, {id:'unused', name:'Images', kind:'image'}],
    profileKinds: {writing:{label:'Writing'}},
  };
  const rows = chatRows(snapshot);
  assert.equal(rows.find(row => row.id === 'tuned-1').modelKey, 'adapter:abc');
  const {models, recent} = buildModelsIndex(snapshot, rows);
  assert.deepEqual(recent.map(row => row.id), rows.map(row => row.id), 'every chat, in the chat list order');
  assert.deepEqual(Object.fromEntries(recent.map(row => [row.id, row.modelName ?? null])), {
    quick: null, 'tuned-1': 'Reply like me', 'tuned-2': 'Reply like me', 'writer-chat': 'Writer', 'ghost-chat': 'Retired voice',
  }, 'rows that belong to a model carry its name');
  const byKey = Object.fromEntries(models.map(model => [model.key, model]));
  assert.deepEqual(Object.keys(byKey).sort(), ['adapter:abc','profile:gone','profile:unused','profile:writer','report:hours','tool:email-tool','tool:sales-tool']);
  assert.equal(byKey['tool:email-tool'].name, 'Email replies');
  assert.equal(byKey['tool:email-tool'].kindLabel, 'Reusable tool');
  assert.equal(byKey['tool:email-tool'].lastUsed, at(2026,12,5), 'a later tool run counts as use');
  assert.deepEqual(byKey['tool:email-tool'].open, {type:'task', id:'email-tool'});
  assert.equal(byKey['report:hours'].lastUsed, at(2026,12,9), 'a reuse of the report counts as use');
  assert.deepEqual(byKey['report:hours'].open, {type:'trend', id:'hours'});
  assert.equal(byKey['adapter:abc'].name, 'Reply like me', 'named after the chat that started it');
  assert.deepEqual(byKey['adapter:abc'].chats.map(row => row.id), ['tuned-2','tuned-1'], 'newest chat first');
  assert.equal(byKey['adapter:abc'].chatCount, 2);
  assert.equal(byKey['profile:writer'].description, 'Writing preferences');
  assert.deepEqual(byKey['profile:writer'].chats.map(row => row.id), ['writer-chat']);
  assert.equal(byKey['profile:gone'].name, 'Retired voice');
  assert.equal(byKey['profile:unused'].lastUsed, null);
  assert.equal(models[0].key, 'report:hours', 'most recently used first');
  assert.equal(models.at(-1).key, 'profile:unused', 'never-used models last');
});

test('model keys ignore chats without a bound profile or adapter', () => {
  assert.equal(modelKeyFor(chat('a','x')), null);
  assert.equal(modelKeyFor({...chat('a','x'), prepared:{binding:{base:{}}}}), null);
  assert.equal(modelKeyFor(null), null);
  assert.equal(buildModelsIndex(undefined, []).models.length, 0);
});

test('search keeps models whose name matches with all chats, otherwise only matching chats', () => {
  const rows = [
    {id:'a', title:'Invoice follow-up', search:'invoice follow-up', at:3, modelKey:'profile:p'},
    {id:'b', title:'Lunch plans', search:'lunch plans', at:2, modelKey:'profile:p'},
    {id:'c', title:'Invoice totals', search:'invoice totals', at:1, modelKey:null},
  ];
  const index = buildModelsIndex({profiles:[{id:'p', name:'Writer'}, {id:'q', name:'Images'}]}, rows);
  const invoices = filterModelsIndex(index, 'INVOICE');
  assert.deepEqual(invoices.models.map(model => [model.key, model.chats.map(row => row.id)]), [['profile:p', ['a']]]);
  assert.deepEqual(invoices.recent.map(row => [row.id, row.modelName ?? null]), [['a', 'Writer'], ['c', null]]);
  const named = filterModelsIndex(index, 'writer');
  assert.deepEqual(named.models.map(model => [model.key, model.chats.length]), [['profile:p', 2]]);
  assert.equal(named.recent.length, 0, 'a model name match does not pull its chats into Recent');
  assert.equal(filterModelsIndex(index, '  '), index);
});

test('recent chats group by local calendar day: Today, Yesterday, Previous 7 days, Older', () => {
  assert.equal(dateGroupFor(at(2026,12,10,0), NOW), 'today');
  assert.equal(dateGroupFor(NOW + 60000, NOW), 'today', 'a clock skewed into the future stays today');
  assert.equal(dateGroupFor(at(2026,12,9,23), NOW), 'yesterday');
  assert.equal(dateGroupFor(at(2026,12,9,0), NOW), 'yesterday');
  assert.equal(dateGroupFor(at(2026,12,3,1), NOW), 'week');
  assert.equal(dateGroupFor(at(2026,12,2,23), NOW), 'older');
  assert.equal(dateGroupFor(0, NOW), 'older', 'unknown times are older, not today');
  const rows = [at(2026,12,10,10), at(2026,12,10,8), at(2026,12,9), at(2026,12,5), at(2025,1,1)].map((time, i) => ({id:String(i), at:time}));
  assert.deepEqual(groupByDate(rows, NOW).map(group => [group.label, group.rows.map(row => row.id)]),
    [['Today',['0','1']], ['Yesterday',['2']], ['Previous 7 days',['3']], ['Older',['4']]]);
  assert.deepEqual(groupByDate([{id:'x', at:at(2026,12,9)}], NOW).map(group => group.id), ['yesterday'], 'empty groups are omitted');
  assert.equal(lastUsedLabel(null, NOW), 'Not used yet');
  assert.equal(lastUsedLabel(at(2026,12,10,1), NOW), 'Used today');
  assert.equal(lastUsedLabel(at(2026,12,9), NOW), 'Used yesterday');
  assert.match(lastUsedLabel(at(2026,11,2), NOW), /^Last used /);
});

test('the Mac chip queue counts only saved running and waiting jobs', () => {
  const empty = queueSummary({});
  assert.deepEqual([empty.running, empty.queued, empty.label, empty.jobs], [0, 0, '', []]);
  const summary = queueSummary({jobs:[
    {id:'q', kind:'tool-build', status:'queued', createdAt:1},
    {id:'r', kind:'conversation-turn', status:'running', createdAt:2, stage:'Writing a reply'},
    {id:'d', kind:'install', status:'ready', createdAt:3},
    {id:'r2', kind:'install', status:'running', createdAt:4},
  ]});
  assert.equal(summary.label, '2 jobs running · 1 waiting');
  assert.deepEqual(summary.jobs.map(job => [job.id, job.label, job.status]),
    [['r','Writing a reply','running'], ['r2','Model download','running'], ['q','Creating a tool','queued']]);
  assert.equal(queueSummary({jobs:[{id:'one', status:'running'}]}).label, '1 job running');
});
