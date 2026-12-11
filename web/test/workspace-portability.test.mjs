import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { accountWorkspace } from '../src/accounts.js';
import { LocalAPI, LOOPBACK } from '../src/api.js';

test('Account & storage creates a user-clicked encrypted download and restores to the current session', async t => {
  const { document, window } = parseHTML('<html><body></body></html>');
  Object.assign(globalThis,{ document, window, Node:window.Node });
  t.after(() => { delete globalThis.document; delete globalThis.window; delete globalThis.Node; });
  const passphrase = 'fixture archive passphrase', calls = [];
  const api = new LocalAPI({ origin: LOOPBACK, fetcher: async (url, options) => {
    calls.push(url);
    assert.equal(options.headers['X-Local-Lab-Session'],'local session');
    assert.equal(url.includes(passphrase),false);
    assert.equal(JSON.stringify(options.headers).includes(passphrase),false);
    if (url.endsWith('/export-scope'))
      return Response.json({ exclusions: ['model-memory', 'named-models'] });
    if (url.endsWith('/export')) {
      assert.deepEqual(JSON.parse(options.body),{passphrase, exclusions:['model-memory', 'named-models']});
      return new Response('encrypted fixture bytes',{headers:{'content-type':'application/vnd.local-lab.workspace'}});
    }
    let result = {};
    if (url.endsWith('/restore')) {
      assert.equal(await options.body.text(),JSON.stringify(passphrase) + '\n' + 'selected encrypted file');
      result = { chats:2,files:4,adapters:1,models:[{id:'fixture model'}],memoryAllowed:false };
    }
    return new Response(JSON.stringify(result),{headers:{'content-type':'application/json'}});
  }});
  api.token = 'paired'; api.session = 'local session';
  const panel = accountWorkspace(api,{}), account = {id:'local',name:'Destination',memoryAllowed:true};
  document.body.append(panel.element);
  panel.render({hasAccounts:true,account});
  const [save,restore] = document.querySelectorAll('form');
  const [secret,confirmation] = save.querySelectorAll('input');
  const status = document.querySelector('section [role=status]');
  assert.match(panel.element.textContent,/1 GiB/);
  secret.value = passphrase; confirmation.value = 'mismatched phrase';
  await save.onsubmit({ preventDefault() {} });
  assert.equal(calls.length,0);
  confirmation.value = passphrase;
  await save.onsubmit({ preventDefault() {} });
  assert.deepEqual(calls.map(url=>new URL(url).pathname),['/api/workspace/export-scope']);
  assert.match(save.textContent, /Named-model names/);
  assert.match(save.textContent, /Model-only notes/);
  assert.match(save.textContent, /Ordinary settings with a verified, unaffected scope are included/);
  assert.match(save.textContent, /all restored chats that support memory/);
  assert.equal(status.querySelector('a'), null);
  assert.match(save.querySelector('button[type=submit]').textContent, /Prepare partial/);
  await save.onsubmit({ preventDefault() {} });
  const link = status.querySelector('a');
  assert.equal(link.getAttribute('download'),'Local Lab Workspace.locallab');
  assert.match(link.getAttribute('href'),/^blob:/);
  assert.equal(secret.value,'');
  const input = restore.querySelector('[type=file]');
  assert.equal(input.getAttribute('accept'),'.locallab');
  Object.defineProperty(input,'files',{value:[new File(['selected encrypted file'],'workspace.locallab')]});
  restore.querySelector('[type=password]').value = passphrase;
  await restore.onsubmit({ preventDefault() {} });
  assert.match(status.textContent,/Restored 2 chats, 4 files and 1 tuned model version\./);
  assert.equal(account.memoryAllowed,false);
  assert.equal(status.querySelector('a'),null);
  panel.render(null);
  assert.deepEqual(calls.map(url=>new URL(url).pathname),['/api/workspace/export-scope','/api/workspace/export','/api/workspace/restore','/api/state']);
});
