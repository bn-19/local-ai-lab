import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseHTML } from 'linkedom';
import { catalogModel, recommendModels } from '../../lib/model-catalog.mjs';
import { modelBytes, requireApproval, reviewedManifest } from '../../lib/model-download.mjs';

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
const response = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const apple = { platform:'darwin', arch:'arm64', memoryGB:24, availableMemoryGB:12, freeDiskGB:9 };
const coder = catalogModel('qwen2.5-coder:1.5b');
const cached = [{ id:coder.id, digest:'sha256:' + coder.digest }];

test('One-time task setup reports current compatibility, cache, and engine with only the reviewed approval', async t => {
  t.mock.timers.enable({ apis:['setTimeout'] });
  const { document, window } = parseHTML(await readFile(new URL('../index.html', import.meta.url), 'utf8'));
  Object.assign(globalThis, { document, window, Node:window.Node });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  Object.defineProperty(window.HTMLSelectElement.prototype, 'value', {
    configurable:true, get() { return this.querySelector('option[selected]')?.value || this.querySelector('option')?.value; },
  });
  const originalFetch = globalThis.fetch;
  let environment = { machine:apple, runtimes:{ ollama:{ ready:false } }, models:cached };
  let delay, delayHealth, saved, checked = 0, installStatus = 'ready', healthError = false;
  const installs = [], jobs = new Map();
  const input = document.getElementById('task');
  const panel = document.getElementById('runtime-panel');
  const submit = () => document.getElementById('task-form').dispatchEvent(new window.Event('submit', { cancelable:true }));
  const click = node => node.dispatchEvent(new window.Event('click'));
  const change = text => { input.value = text; input.dispatchEvent(new window.Event('input')); };
  const editReview = async text => { change(text); submit(); await flush(); };
  const action = () => [...panel.querySelectorAll('button')].find(button => /^Download/.test(button.textContent));
  const setup = () => panel.querySelector('.setup-details');

  globalThis.fetch = async (url, options) => {
    if (url.endsWith('/api/health')) {
      const snapshot = environment;
      if (delayHealth) await delayHealth.promise;
      if (healthError) {
        healthError = false;
        return response({ error:'Synthetic health outage' }, 503);
      }
      return response(snapshot);
    }
    if (url.endsWith('/api/state')) return response({ jobs:[], tasks:[], models:[] });
    if (url.endsWith('/api/models/recommend')) {
      const report = recommendModels(JSON.parse(options.body), environment);
      if (report.selected) {
        const { id, digest, installed } = report.selected;
        report.approval = { recommendationId:'synthetic-review-' + ++checked, model:id, digest,
          byteLimit:installed ? 0 : modelBytes(reviewedManifest(report.selected)) };
      }
      saved = report.approval;
      if (delay) await delay.promise;
      return response(report);
    }
    if (url.endsWith('/api/models/install')) {
      const approval = requireApproval(JSON.parse(options.body), saved);
      assert.ok(approval.byteLimit > 0);
      installs.push(approval);
      const id = 'synthetic-install-' + installs.length;
      jobs.set(id, { id, kind:'install', status:installStatus, payload:{ approval } });
      if (installStatus === 'ready') environment = { ...environment, models:cached };
      return response({ jobId:id });
    }
    if (url.includes('/api/jobs/synthetic-install-')) return response(jobs.get(url.split('/').at(-1)));
    throw Error('Unexpected route ' + url);
  };

  try {
    await import('../src/app.js');
    document.getElementById('pair-token').value = 'fixture';
    document.getElementById('pair-form').dispatchEvent(new window.Event('submit', { cancelable:true }));
    await flush();

    await editReview('Explain this Python function');
    assert.match(panel.querySelector('.runtime-row').textContent, /Installed · Ollama unavailable/);
    assert.doesNotMatch(panel.textContent, /Ready at review/);
    assert.match(panel.textContent, /Start the project-owned Ollama runtime/);
    assert.equal(action(), undefined);
    assert.equal(saved.byteLimit, 0);

    environment = { machine:apple, runtimes:{ ollama:{ ready:true } }, models:cached };
    await editReview('Summarize this Python function');
    assert.match(panel.querySelector('.runtime-row').textContent, /Ready at review · installed/);
    assert.equal(saved.byteLimit, 0);
    assert.equal(action(), undefined);

    environment = { machine:{ ...apple, availableMemoryGB:2, freeDiskGB:0.2 },
      runtimes:{ ollama:{ ready:true } }, models:cached };
    await editReview('Review this Python function');
    assert.ok(setup().hasAttribute('open'), 'blockers are visible when no model is compatible');
    assert.match(setup().textContent, /Insufficient estimated available memory/);
    assert.match(setup().textContent, /Insufficient free disk/);
    assert.equal(action(), undefined);
    assert.equal(saved, undefined);

    environment = { machine:{ platform:'darwin', arch:'arm64' }, runtimes:{ ollama:{ ready:true } }, models:cached };
    await editReview('Fix this Python function');
    assert.match(panel.textContent, /hardware readings incomplete/);
    assert.equal(setup().querySelectorAll('dd')[0].textContent, 'Not reported');
    assert.doesNotMatch(setup().textContent, /— GB|Ready at review/);
    assert.equal(action(), undefined);

    environment = { machine:{ ...apple, memoryGB:8, availableMemoryGB:4, freeDiskGB:4 },
      runtimes:{ ollama:{ ready:true } }, models:[] };
    const stale = 'Debug this Python function';
    delay = Promise.withResolvers();
    change(stale); submit(); await flush();
    change('A different request'); change(stale);
    delay.resolve(); delay = null; await flush();
    assert.equal(panel.hidden, true, 'returning to the old text cannot restore an in-flight review');
    assert.deepEqual(installs, []);

    click(document.getElementById('retry-connection')); await flush();
    await editReview(stale);
    assert.match(panel.textContent, /Compatible · download required/);
    const oldButton = action();
    assert.ok(oldButton);
    await editReview('Write another Python function');
    click(oldButton); await flush();
    assert.deepEqual(installs, [], 'a detached button cannot approve the replacement review');

    const approved = saved;
    const download = action();
    assert.ok(download);
    setup().setAttribute('open', '');
    click(download); await flush();
    assert.deepEqual(installs, [approved], 'explicit click submits the exact receipt');
    assert.equal(approved.byteLimit, modelBytes(reviewedManifest(coder)));
    assert.match(panel.textContent, /Installed · Ollama was ready at review/);
    assert.ok(setup().hasAttribute('open'), 'the same review stays open after a cache refresh');
    assert.equal(action(), undefined);
    click(download); await flush();
    assert.deepEqual(installs, [approved], 'the removed download control cannot replay a completed installation');

    const refresh = async () => { click(document.getElementById('retry-connection')); await flush(); };
    await t.test('an incomplete cache refresh cannot revive a completed offer', async () => {
      environment = { ...environment, models:undefined };
      await refresh();
      assert.ok(!action());
      environment = { ...environment, models:[{ id:coder.id, digest:'different-artifact' }] };
      await refresh();
      assert.ok(!action(), 'a different digest cannot validate the old review');
      assert.match(document.getElementById('create-button').textContent, /Review setup/);
    });
    const offerEnvironment = { machine:{ ...apple, memoryGB:8, availableMemoryGB:4, freeDiskGB:4 },
      runtimes:{ ollama:{ ready:true } }, models:[] };
    const downEnvironment = { ...offerEnvironment, runtimes:{ ollama:{ ready:false } } };
    const request = 'Debug a Python function for my workshop';

    await t.test('a fresh uncached review takes precedence over the paired inventory', async () => {
      environment = { ...offerEnvironment, models:cached };
      await refresh();
      environment = offerEnvironment;
      await editReview(request);
      assert.equal(saved.byteLimit, 986062089);
      assert.ok(action(), 'the latest exact uncached approval must show Download');
      assert.match(panel.textContent, /Compatible · download required/);
      assert.deepEqual(installs, [approved]);
    });

    await t.test('a newer unavailable runtime invalidates the old offer and its button', async () => {
      environment = offerEnvironment;
      await refresh();
      await editReview(request);
      const before = action();
      assert.ok(before);
      const previous = saved;
      delayHealth = Promise.withResolvers();
      environment = downEnvironment;
      const refreshing = refresh();
      const disabledWhilePending = !action() || action().disabled;
      if (action()) click(action());
      await flush();
      assert.deepEqual(installs, [approved], 'a health request in progress cannot approve a download');
      delayHealth.resolve(); delayHealth = null;
      await refreshing; await flush();
      assert.ok(!action(), 'a newer unavailable engine withdraws the old download');
      assert.equal(disabledWhilePending, true);
      click(before); await flush();
      assert.deepEqual(installs, [approved]);
      assert.match(document.getElementById('create-button').textContent, /Review setup/);

      environment = offerEnvironment;
      await refresh();
      assert.ok(!action(), 'health alone cannot restore a withdrawn receipt');
      await editReview(request);
      assert.notDeepEqual(saved, previous);
      const newest = saved;
      click(action()); await flush();
      assert.deepEqual(installs, [approved, newest], 'only a new explicit click sends the replacement receipt');
    });

    await t.test('read order fences older health and a contradictory refresh during review', async () => {
      environment = downEnvironment;
      delayHealth = Promise.withResolvers();
      const older = refresh();
      const late = delayHealth;
      delayHealth = null;
      environment = offerEnvironment;
      await editReview(request);
      assert.ok(action(), 'a later review can provide a fresh offer before the old health read returns');
      late.resolve(); await older; await flush();
      assert.ok(action(), 'an older health response cannot withdraw the newer review');
      assert.deepEqual(installs.length, 2);

      delay = Promise.withResolvers();
      change(request); submit(); await flush();
      environment = downEnvironment;
      await refresh();
      delay.resolve(); delay = null; await flush();
      assert.ok(!action(), 'an in-flight old recommendation cannot revive an offer after a newer contradiction');
      assert.deepEqual(installs.length, 2);
    });

    await t.test('a completed exact install stays retired when the health refresh fails', async () => {
      environment = offerEnvironment;
      await refresh();
      await editReview(request);
      const receipt = saved;
      for (const status of ['failed', 'cancelled']) {
        installStatus = status;
        assert.ok(action(), status + ' can retry the current reviewed approval');
        click(action()); await flush();
        assert.deepEqual(installs.at(-1), receipt);
      }
      installStatus = 'ready'; healthError = true;
      const complete = action();
      assert.ok(complete);
      click(complete); await flush();
      assert.match(document.getElementById('notice').textContent, /Synthetic health outage|Download finished/);
      const replay = action();
      if (replay) { click(replay); await flush(); }
      click(complete); await flush();
      assert.equal(installs.filter(approval => approval.recommendationId === receipt.recommendationId).length, 3);
      assert.ok(!action(), 'a verified success retires this receipt before waiting for health');
    });

  } finally {
    click(document.getElementById('disconnect'));
    globalThis.fetch = originalFetch;
    delete globalThis.document; delete globalThis.window; delete globalThis.Node;
  }
});
