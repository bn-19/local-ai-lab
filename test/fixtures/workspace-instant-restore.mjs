import assert from 'node:assert/strict';
import { mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mock } from 'node:test';
import { accountId, registerAccount, withAccount } from '../../lib/personal-accounts.mjs';
import { trainingModel } from '../../lib/tool-artifacts.mjs';

const original = process.cwd();
const directory = await mkdtemp(path.join(tmpdir(), 'local-lab-instant-restore-'));
process.chdir(directory);

const projects = new Map();
const records = () => projects.get(accountId());
mock.module('../../lib/actors.mjs', {namedExports:{
  state: async () => structuredClone(records()),
  save: async (key, value) => { records()[key] = structuredClone(value); },
  device: { read:async () => '{"queue":[]}', forgetConversation:async () => {} },
  project: {
    async workspaceRestore(action, ticket, receipt, input) {
      const saved = records();
      if (action === 'begin') {
        saved.workspaceImportPending = ticket;
        return 'pending';
      }
      assert.equal(action, 'commit');
      assert.equal(saved.workspaceImportPending, ticket);
      Object.assign(saved, JSON.parse(input), { ['workspaceImport:' + receipt]:true });
      delete saved.workspaceImportPending;
      return 'committed';
    },
    async forgetConversation(id) {
      const snapshot = records();
      delete snapshot['task:' + id];
      snapshot['forgottenChat:' + id] = true;
    },
    async finishInstantConversation(id, input) {
      const { initialTask, job, turn } = JSON.parse(input);
      const key = 'task:' + id, task = records()[key] ?? initialTask;
      assert.equal(job.payload.parent, task.turns.at(-1)?.id ?? null);
      records()[key] = {...task, status:'ready', turns:[...task.turns,turn]};
      records()['job:' + job.id] = job;
      return JSON.stringify(job);
    },
  },
}});
const model = {id:trainingModel.repository, revision:trainingModel.revision, runtime:'mlx', context:8192};
let probes = 0, probeError = true;
mock.module('../../lib/general-conversation.mjs', {namedExports:{
  generalSetup:async (_request, bound) => {
    probes++;
    if (probeError) throw Error('Synthetic model probe failed');
    if (bound) assert.deepEqual(bound, model);
    return {model, modelCached:false, runtimeReady:false, downloadGB:1};
  },
  generalTurn:async (job, task) => {
    assert.equal(job.payload.request, 'Write a synthetic model reply.');
    const { recordUsage } = await import('../../lib/usage-meter.mjs');
    recordUsage(job.id, { inputTokens:100000, outputTokens:10000 });
    return { prepared:task.prepared, action:'respond', modelMs:1, answer:{ kind:'text', text:'Synthetic transcript.' } };
  },
}});

try {
  const { exportWorkspace, restoreWorkspace, workspaceArchiveScope } = await import('../../lib/workspace-portability.mjs');
  const { memoryKey, allowsChatMemory, recalledNotes } = await import('../../lib/chat-settings.mjs');
  const { recallCandidates } = await import('../../lib/history-recall.mjs');
  const { catalog } = await import('../../lib/model-catalog.mjs');
  const { workspaceExportRecords } = await import('../../lib/workspace-records.mjs');
  const { checkChatId, forgetChat } = await import('../../lib/account-workspace.mjs');
  const { conversationPlan, queueConversation, runConversation } = await import('../../lib/conversations.mjs');
  const { usageRoute } = await import('../../lib/usage-meter.mjs');
  const meter = async () => (await usageRoute({ method:'GET', pathname:'/api/usage/cloud-cost', read:async () => records() })).body;
  const generateRecordedReply = async id => {
    const request = 'Write a synthetic model reply.';
    records()['task:' + id] = { id, kind:'conversation', recipeKind:'general', request, createdAt:Date.now(), model,
      useModelMemory:false, prepared:{selected:'baseline'}, status:'ready', turns:[] };
    await runConversation({ id:crypto.randomUUID(), taskId:id, kind:'conversation-turn',
      payload:{ request, parent:null, turnId:crypto.randomUUID(), mode:'respond' } }, new AbortController().signal, async () => {});
    assert.equal((await meter()).periods.allTime.usd, 0.30);
    return records()['task:' + id].turns[0];
  };
  const password = 'only for the synthetic archive';
  const { account:source } = await registerAccount({name:'Fixture source',password,adoptExisting:true});
  const { account:fullTarget } = await registerAccount({name:'Fixture full archive destination',password});
  const { account:target } = await registerAccount({name:'Fixture destination',password});
  const { account:meteredTarget } = await registerAccount({name:'Fixture destination with locally generated reply',password});
  projects.set(meteredTarget.id, {});
  projects.set(source.id, {});
  projects.set(fullTarget.id, {});
  projects.set(target.id, {});
  const { account:restricted } = await registerAccount({name:'Fixture destination with opt-out',password,memoryAllowed:false});
  const { account:scopeRestricted } = await registerAccount({name:'Fixture destination with model opt-out',password});
  projects.set(restricted.id, {});
  projects.set(scopeRestricted.id, {});
  const request = 'Give me a hint: 5x + 3 = 18';
  const id = crypto.randomUUID(), turnId = crypto.randomUUID(), backedId = crypto.randomUUID();
  const turn = {kind:'general', request, turnId, parent:null, allowSetup:false};
  const submit = async (chatId, input) => {
    await checkChatId(chatId);
    return queueConversation(chatId, input, assert.fail);
  };
  const { handle } = await withAccount(source.id, async () => {
    await submit(id, turn);
    await checkChatId(backedId);
    const modelFree = records()['task:' + id];
    modelFree.reviewRestoredModel = true; // Archive written by a build that restored this chat before the fix.
    await generateRecordedReply(backedId);
    const tombstone = crypto.randomUUID();
    records()['model:' + tombstone] = { id: tombstone, status: 'deleted' };
    assert.deepEqual((await workspaceArchiveScope()).exclusions, []);
    return exportWorkspace(password);
  });
  try {
    await withAccount(fullTarget.id, async () => {
      const imported = await restoreWorkspace(handle, password);
      assert.equal(imported.chats, 2);
      assert.equal(imported.files, 0);
      const tasks = Object.values(records()).filter(record => record.kind === 'conversation');
      const restored = tasks.find(task => task.model.runtime === 'none');
      const modelBacked = tasks.find(task => task.model.runtime === 'mlx');
      assert.notEqual(restored.id, id);
      assert.notEqual(restored.turns[0].id, turnId);
      assert.equal(restored.reviewRestoredModel, undefined);
      assert.equal(modelBacked.reviewRestoredModel, true);
      assert.equal(modelBacked.turns[0].answer.text, 'Synthetic transcript.');
      assert.equal(modelBacked.turns[0].usage, undefined);
      assert.equal((await meter()).savings.hasUsage, false, 'restoring into an empty workspace adds no metered usage');

      restored.reviewRestoredModel = true; // Also handle workspaces already imported with a stale flag.
      const hint = 'I subtracted 3 from both sides. Give me the next hint.';
      const next = {...turn, request:hint, parent:restored.turns[0].id, turnId:crypto.randomUUID()};
      await assert.rejects(submit(restored.id, {...next, parent:turnId}), /conversation changed/i);
      assert.deepEqual(await conversationPlan({
        kind:'general', request:hint, taskId:restored.id, instantReplyVersion:1,
      }), {kind:'general', instantReply:true});
      const job = await submit(restored.id, next);
      assert.equal(job.transport, 'local-instant');
      assert.equal((await submit(restored.id, next)).id, job.id);
      const updated = records()['task:' + restored.id];
      assert.match(updated.turns.at(-1).answer.text, /divide both sides by 5/);
      assert.equal(updated.model.runtime, 'none');
      assert.equal(probes, 0);

      const ordinary = {...turn, request:'Draw up a prose summary.', parent:next.turnId, turnId:crypto.randomUUID()};
      await assert.rejects(submit(restored.id, ordinary), /Synthetic model probe failed/);
      probeError = false;
      await assert.rejects(submit(restored.id, ordinary), /Approve the local download/);
      const backedNext = {...next, parent:modelBacked.turns[0].id, turnId:crypto.randomUUID()};
      const backedPlan = await conversationPlan({
        kind:'general', request:hint, taskId:modelBacked.id, instantReplyVersion:1,
      });
      assert.equal(backedPlan.instantReply, undefined);
      assert.deepEqual(backedPlan.model, model);
      await assert.rejects(submit(modelBacked.id, backedNext), /Approve the local download/);
    });
    await withAccount(meteredTarget.id, async () => {
      const localId = crypto.randomUUID();
      const first = await generateRecordedReply(localId);
      const restored = await restoreWorkspace(handle, password);
      assert.equal(restored.chats, 2);
      const imported = Object.values(records()).find(task => task.kind === 'conversation' && task.id !== localId && task.model.runtime === 'mlx');
      assert.deepEqual(imported.turns[0].answer, first.answer);
      assert.notEqual(imported.turns[0].id, first.id);
      assert.equal((await meter()).periods.allTime.usd, 0.30, 'retaining a generated turn alongside a restore does not double-count');
      await forgetChat(imported.id, {confirm:true});
      assert.equal((await meter()).periods.allTime.usd, 0.30);
      await forgetChat(localId, {confirm:true});
      assert.equal((await meter()).savings.hasUsage, false, 'deleting the locally generated turn removes the usage');
    });
  } finally {
    await handle.close();
  }
  const exclusions = ['adapters', 'model-memory', 'named-models'];
  const { openWorkspace, sealWorkspace, fileChunks } = await import('../../lib/workspace-archive.mjs');
  const documentId = crypto.randomUUID(), namedId = crypto.randomUUID(), keptId = crypto.randomUUID();
  const text = 'Synthetic worksheet with a local attachment.';
  const ordinaryScope = memoryKey({ model });
  const knownModel = catalog[0];
  const otherModel = { runtime: 'ollama', id: knownModel.id, digest: knownModel.digest };
  const offScope = memoryKey({ model: otherModel });
  await mkdir('.local-lab/documents', { recursive: true });
  await writeFile('.local-lab/documents/' + documentId, text);
  await writeFile('.local-lab/documents/' + documentId + '.txt', text);
  const namedArchive = await withAccount(source.id, async () => {
    const source = records(), backed = source['task:' + backedId];
    source['document:' + documentId] = { id: documentId, name: 'sample.txt', kind: 'document', bytes: Buffer.byteLength(text) };
    backed.documentId = documentId;
    backed.modelId = namedId;
    backed.prepared = { binding: { adapter: { path: '.local-lab/finetune/missing/adapter' } } };
    source['model:' + namedId] = { id: namedId, name: 'Synthetic named model', kind: 'chat', chatIds: [backedId] };
    source['task:' + keptId] = { ...backed, id: keptId, modelId: undefined, formerModel: { id: namedId, name: 'Kept chat' } };
    source.memory = { items: [
      { id: crypto.randomUUID(), text: 'Ordinary account note', scope: 'global', source: 'user', createdAt: 1 },
      { id: crypto.randomUUID(), text: 'Named note stays local', scope: 'model', modelId: namedId, source: 'user', createdAt: 1 },
    ] };
    const namedScope = memoryKey(backed, namedId);
    source[namedScope] = { enabled: false, notes: 'Excluded named settings' };
    source[ordinaryScope] = { enabled: true, notes: 'Use headings in ordinary chats', includeEarlierChats: true };
    source[offScope] = { enabled: false, notes: '' };
    source['modelMemory:' + 'a'.repeat(64)] = { enabled: false, notes: 'Excluded unproven settings' };
    assert.notEqual(namedScope, ordinaryScope, 'same base weights do not make named and unnamed memory interchangeable');
    const add = (request, extra = {}) => {
      const id = crypto.randomUUID();
      source['task:' + id] = { id, kind: 'conversation', recipeKind: 'general', model, request,
        personalChat: true, useModelMemory: true,
        turns: [{ id: crypto.randomUUID(), request, action: 'respond', memoryScope: ordinaryScope }], ...extra };
      return source['task:' + id];
    };
    const ordinary = add('Blue workbook is in the west cabinet.');
    const oldScopeTurn = { id: crypto.randomUUID(), request: 'Turn from the omitted named scope', memoryScope: namedScope };
    ordinary.turns.push({ id: crypto.randomUUID(), request: 'Historically private turn', privateTurn: true, memoryScope: ordinaryScope },
      oldScopeTurn);
    add('Ordinary chat asking for recall.');
    add('Explicit chat opt-out.', { useModelMemory: false });
    add('Explicit model opt-out.', { model: otherModel });
    add('Ambiguous saved model.', { model: { id: model.id, runtime: model.runtime } });
    source.memory.settings = { useAcrossModels: false };
    const allRestricted = workspaceExportRecords(source, accountId());
    assert.ok(allRestricted.exclusions.includes('model-memory'));
    assert.equal(allRestricted.records['task:' + ordinary.id].useModelMemory, false,
      'workspace-wide About You opt-out cannot widen during a partial restore');
    delete source.memory.settings;

    assert.deepEqual((await workspaceArchiveScope()).exclusions, exclusions);
    await assert.rejects(exportWorkspace(password), /Review and confirm/);
    await assert.rejects(exportWorkspace(password, ['named-models']), /Review and confirm/);
    return exportWorkspace(password, exclusions);
  });
  try {
    const contents = await openWorkspace(namedArchive.handle, password);
    try {
      assert.deepEqual(contents.manifest.exclusions, exclusions);
      assert.equal(contents.files.size, 2);
      assert.equal(contents.manifest.records['model:' + namedId], undefined);
      assert.equal(contents.manifest.records['task:' + backedId].modelId, undefined);
      assert.equal(contents.manifest.records['task:' + backedId].prepared, undefined);
      assert.equal(contents.manifest.records[ordinaryScope].notes, 'Use headings in ordinary chats');
      assert.equal(contents.manifest.records[offScope].enabled, false);
      assert.equal(contents.manifest.records[memoryKey({ model }, namedId)], undefined);
      assert.equal(contents.manifest.records['modelMemory:' + 'a'.repeat(64)], undefined);
    } finally { await contents.plain.close(); }
    await withAccount(target.id, async () => {
      const imported = await restoreWorkspace(namedArchive.handle, password);
      assert.deepEqual(imported.exclusions, exclusions);
      assert.equal(imported.files, 2);
      assert.equal(imported.chats, 8);
      const moved = Object.values(records()).filter(record => record.kind === 'conversation' && record.documentId);
      assert.equal(moved.length, 2, 'both named and kept chats are available with the same remapped attachment');
      assert.equal(moved[0].documentId, moved[1].documentId);
      assert.equal(await readFile('.local-lab/documents/' + moved[0].documentId, 'utf8'), text);
      assert.equal(records().memory.items[0].text, 'Ordinary account note');
      assert.equal(records().memory.items.length, 1);
      for (const chat of moved) {
        assert.equal(chat.useModelMemory, false);
        assert.equal(chat.reviewRestoredModel, true);
        assert.equal(chat.turns[0].privateTurn, true);
        assert.equal(chat.prepared, undefined);
        assert.ok((await conversationPlan({ taskId: chat.id, request: 'Continue this discussion.' })).model);
      }
      const chats = Object.values(records()).filter(record => record.kind === 'conversation');
      const byRequest = request => chats.find(chat => chat.request === request);
      const ordinary = byRequest('Blue workbook is in the west cabinet.');
      const target = byRequest('Ordinary chat asking for recall.');
      const privateChat = byRequest('Explicit chat opt-out.');
      const modelOff = byRequest('Explicit model opt-out.');
      const ambiguous = byRequest('Ambiguous saved model.');
      assert.equal(ordinary.useModelMemory, true);
      assert.equal(allowsChatMemory(records(), ordinary), true);
      assert.equal(recalledNotes(records(), ordinary), 'Use headings in ordinary chats');
      assert.deepEqual(ordinary.turns.map(turn => turn.privateTurn ?? false), [false, true, true]);
      assert.equal(privateChat.useModelMemory, false);
      assert.equal(allowsChatMemory(records(), privateChat), false);
      assert.equal(allowsChatMemory(records(), modelOff), false);
      assert.equal(ambiguous.useModelMemory, false);
      assert.deepEqual(recallCandidates(records(), target).map(item => [item.chatId, item.turnId]), [[ordinary.id, ordinary.turns[0].id]]);
      const before = structuredClone(records());
      const unsupported = await sealWorkspace({ exclusions: ['future-scope'], records: {}, memoryAllowed: true, storage: {}, models: [] }, new Map(), password);
      try { await assert.rejects(restoreWorkspace(unsupported.handle, password), /Unsupported workspace archive scope/); }
      finally { await unsupported.handle.close(); }
      const blocks = [];
      for await (const block of fileChunks(namedArchive.handle, namedArchive.size)) blocks.push(block);
      const damaged = Buffer.concat(blocks);
      damaged[damaged.length - 1] ^= 1;
      await writeFile('bad.locallab', damaged);
      const bad = await open('bad.locallab', 'r');
      try { await assert.rejects(restoreWorkspace(bad, password)); }
      finally { await bad.close(); }
      assert.deepEqual(records(), before, 'rejected inputs made no project changes');
    });
    for (const destination of [restricted, scopeRestricted]) await withAccount(destination.id, async () => {
      records()[ordinaryScope] = { enabled: false, notes: '', includeEarlierChats: false };
      const imported = await restoreWorkspace(namedArchive.handle, password);
      assert.equal(imported.memoryAllowed, destination.memoryAllowed);
      const ordinary = Object.values(records()).find(record => record.request === 'Blue workbook is in the west cabinet.');
      assert.equal(records()[ordinaryScope].enabled, false);
      assert.equal(records()[ordinaryScope].includeEarlierChats, false);
      assert.equal(allowsChatMemory(records(), ordinary), false);
    });
  } finally { await namedArchive.handle.close(); }
} finally {
  process.chdir(original);
  await rm(directory, {recursive:true,force:true});
}
