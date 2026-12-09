import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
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
  device: { read:async () => '{"queue":[]}' },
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
  generalTurn:assert.fail,
}});

try {
  const { exportWorkspace, restoreWorkspace } = await import('../../lib/workspace-portability.mjs');
  const { checkChatId } = await import('../../lib/account-workspace.mjs');
  const { conversationPlan, queueConversation } = await import('../../lib/conversations.mjs');
  const password = 'only for the synthetic archive';
  const { account:source } = await registerAccount({name:'Fixture source',password,adoptExisting:true});
  const { account:target } = await registerAccount({name:'Fixture destination',password});
  projects.set(source.id, {});
  projects.set(target.id, {});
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
    records()['task:' + backedId] = {
      ...modelFree, id:backedId, model, prepared:{selected:'baseline'},
      turns:[{...modelFree.turns[0], id:crypto.randomUUID()}],
    };
    return exportWorkspace(password);
  });
  try {
    await withAccount(target.id, async () => {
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
  } finally {
    await handle.close();
  }
} finally {
  process.chdir(original);
  await rm(directory, {recursive:true,force:true});
}
