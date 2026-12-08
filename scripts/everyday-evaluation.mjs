import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { everydayCases, scoreEverydayTurn } from '../test/fixtures/everyday-conversations.mjs';
import { isCompleteModelQualificationMeasurement, MODEL_QUALIFICATION_VERSION } from '../lib/model-qualification.mjs';

async function until(label, probe, signal, timeout = 600_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const value = await probe();
    if (value) return value;
    await delay(250, undefined, { signal });
  }
  throw Error('Timed out waiting for ' + label);
}

const receipt = job => ({
  id: job.id, kind: job.kind, status: job.status, transport: job.transport,
  attempt: job.attempt, createdAt: job.createdAt, notBefore: job.notBefore,
  startedAt: job.startedAt, finishedAt: job.finishedAt,
  queueMs: job.startedAt - job.createdAt, deviceMs: job.finishedAt - job.startedAt,
  ...(job.error ? { error: job.error } : {}),
});

export async function evaluateEveryday({ api, storage, report, signal }) {
  const verify = (label, passed) => report.verification.push({ label, passed: Boolean(passed) });
  const waitJob = id => until(id, async () => {
    const job = await api('jobs/' + id);
    return ['queued', 'running'].includes(job.status) ? null : job;
  }, signal);

  async function checkQualification(chat) {
    const scheduled = await until('the automatic qualification job', async () =>
      (await api('state')).jobs.find(job => job.kind === 'model-check' && job.taskId === chat.chatId), signal, 15_000);
    const measured = await waitJob(scheduled.id);
    report.qualification = { automatic: { ...receipt(measured), result: measured.result } };
    verify('Automatic qualification became eligible after the first reply and its idle delay',
      measured.notBefore >= measured.createdAt + 15_000 && measured.createdAt >= chat.turns[0].job.finishedAt &&
      measured.startedAt >= measured.notBefore);
    verify('The immediate foreground revision finished before qualification reserved the Device',
      chat.turns[1]?.job?.finishedAt <= measured.startedAt);
    assert.equal(measured.status, 'ready', measured.error);
    const scores = measured.result.scores;
    verify('Current criteria measured each ready candidate from scratch',
      scores.length && scores.every(score => score.reused === false) && measured.result.unavailable.length === 0 &&
      measured.result.version === MODEL_QUALIFICATION_VERSION);
    const again = await api('conversations/' + chat.chatId + '/model-checks', {});
    const cached = await waitJob(again.jobId);
    report.qualification.repeat = { ...receipt(cached), result: cached.result };
    verify('Explicit recheck reused the same completed scores and timestamps',
      cached.status === 'ready' && cached.result.unavailable.length === 0 &&
      isDeepStrictEqual(cached.result.scores, scores.map(score => ({ ...score, reused: true }))));

    const records = [];
    for (const file of (await readdir(path.join(storage, 'model-checks'))).sort()) {
      const record = JSON.parse(await readFile(path.join(storage, 'model-checks', file), 'utf8'));
      assert.ok(isCompleteModelQualificationMeasurement(record, { model: record.identity, capability: 'general-text' }));
      records.push(record);
    }
    report.qualification.measurements = records;
    verify('Each reported score matches a validated full on-disk measurement',
      records.length === scores.length && scores.every(score => records.some(record =>
        record.identity.modelId === score.modelId && record.identity.runtime === score.runtime &&
        record.passed === score.passed && record.total === score.total && record.completedAt === score.completedAt)));
  }

  for (const scenario of everydayCases) {
    const chat = { id: scenario.id, chatId: randomUUID(), turns: [] };
    report.cases.push(chat);
    let parent = null, previous = '';
    try {
      const setup = await api('conversations/plan', { request: scenario.turns[0].request });
      chat.selection = { kind: setup.kind, model: setup.model, reason: setup.selectionBasis,
        modelCached: setup.modelCached, runtimeReady: setup.runtimeReady, downloadGB: setup.downloadGB, modelCheck: setup.plan?.modelCheck };
      assert.ok(!setup.error, setup.error);
      assert.equal(setup.kind, 'general', 'Ordinary conversation routing changed');
      assert.equal(setup.plan.modelCheck.capability, 'general-text');
      assert.ok(setup.modelCached && setup.runtimeReady && setup.downloadGB === 0, 'The plan requires setup in this fixture');
      for (const spec of scenario.turns) {
        const turnId = randomUUID();
        const observed = { turnId, parent, request: spec.request };
        chat.turns.push(observed);
        const start = performance.now();
        const submitted = await api('conversations/' + chat.chatId + '/turns', {
          kind: setup.kind, turnId, parent, request: spec.request, allowSetup: false,
          ...(parent ? {} : { planKey: setup.plan.key, useModelMemory: false }),
        });
        const job = await waitJob(submitted.jobId);
        observed.job = receipt(job);
        assert.equal(job.status, 'ready', job.error);
        const task = await api('tasks/' + chat.chatId);
        observed.wallMs = Math.round(performance.now() - start);
        const delivered = task.turns.at(-1);
        assert.equal(delivered.id, turnId);
        assert.equal(task.turns.length, chat.turns.length);
        assert.deepEqual(task.model, setup.model, 'Saved selection drifted');
        assert.equal(task.useModelMemory, false);
        assert.equal(task.prepared.selected, 'baseline');
        const binding = task.prepared.binding;
        if (setup.model.runtime === 'mlx') {
          assert.equal(binding.base.repository, setup.model.id);
          assert.equal(binding.base.revision, setup.model.revision);
          assert.equal(binding.adapter, null);
        }
        const bound = binding?.fingerprint ?? task.model.digest;
        assert.ok(bound, 'Missing immutable model binding');
        if (parent) assert.equal(bound, chat.binding, 'The revision changed the prepared binding');
        else {
          chat.binding = bound;
          chat.weightSha256 = binding?.base.files['model.safetensors'].sha256;
          chat.runtimeIdentity = binding?.harness.runtimeIdentity;
        }
        Object.assign(observed, { output: delivered.answer.text, modelMs: delivered.modelMs,
          ...scoreEverydayTurn(spec, delivered.answer.text, previous) });
        previous = observed.output;
        parent = turnId;
      }
    } catch (error) {
      signal.throwIfAborted();
      chat.error = error.message;
      for (const spec of scenario.turns.slice(chat.turns.length))
        chat.turns.push({ request: spec.request, skipped: 'Conversation did not produce the prerequisite turn or setup' });
    }
    chat.passed = !chat.error && chat.turns.every(turn => turn.passed);
    console.log(chat.id + ' · ' + chat.turns.filter(turn => turn.passed).length + '/' + scenario.turns.length + ' turns' +
      (chat.error ? ' · ' + chat.error : ''));
    if (!report.qualification && chat.turns[0]?.output) {
      try { await checkQualification(chat); }
      catch (error) {
        signal.throwIfAborted();
        report.qualification ??= {};
        report.qualification.error = error.message;
      }
    }
  }

  const state = await until('the Device to return to idle', async () => {
    const snapshot = await api('state');
    const d = snapshot.device;
    return !d.active && !d.activeReport && d.queue.length === 0 ? snapshot : null;
  }, signal);
  const history = state.device.history.map(({ id, attempt, kind, status, startedAt, finishedAt }) =>
    ({ id, attempt, kind, status, startedAt, finishedAt }));
  report.device = { active: state.device.active, activeReport: state.device.activeReport,
    queued: state.device.queue.length, history };
  const jobs = [...report.cases.flatMap(chat => chat.turns.map(turn => turn.job)),
    report.qualification?.automatic, report.qualification?.repeat];
  verify('All conversations and checks completed under exclusive local Device reservations',
    jobs.length === history.length && jobs.every(job => job?.status === 'ready' && job.transport === 'local-durable' &&
      history.some(slot => slot.id === job.id && slot.attempt && slot.attempt === job.attempt && slot.status === job.status)) &&
    history.every((slot, index) => slot.startedAt <= slot.finishedAt && (!index || history[index - 1].finishedAt <= slot.startedAt)));
  const first = report.cases[0].selection?.modelCheck;
  verify('Fresh selection had no cached scores', first?.pending && first.version === MODEL_QUALIFICATION_VERSION && first.scores.length === 0);
  const scores = report.qualification?.automatic?.result?.scores;
  verify('Later independent conversations used current measured selection',
    scores?.length && report.cases.slice(1).every(({ selection }) => {
      const checks = selection?.modelCheck;
      if (checks?.version !== MODEL_QUALIFICATION_VERSION || checks.pending) return false;
      const measured = checks.scores.find(score => score.modelId === selection.model.id && score.runtime === selection.model.runtime);
      return measured && scores.some(score => score.completedAt === measured.completedAt && score.modelId === measured.modelId) &&
        measured.passed / measured.total === Math.max(...checks.scores.map(score => score.passed / score.total));
    }));
  const turns = report.cases.flatMap(chat => chat.turns);
  const summary = list => ({ passed: list.filter(turn => turn.passed).length, total: list.length });
  report.quality = { cases: summary(report.cases), turns: summary(turns), initial: summary(report.cases.map(chat => chat.turns[0])),
    revisions: summary(report.cases.flatMap(chat => chat.turns.slice(1))),
    unscored: turns.filter(turn => turn.passed === undefined).length };
}
