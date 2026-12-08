import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { googleAccountControl } from '../src/google-account.js';

const tick = () => new Promise(resolve => setImmediate(resolve));

test('account controls confirm the local password and reopen the profile returned by Google', async t => {
  const { document, window } = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, { document, Node: window.Node });
  t.after(() => { delete globalThis.document; delete globalThis.Node; });
  let linked = false, token, reopened;
  const starts = [];
  const api = {
    get: async () => ({ linked, canSignIn: linked }),
    async post(route, body) {
      if (route.endsWith('/start')) { starts.push(body); return { id: 'fixture' }; }
      if (!route.endsWith('/finish')) throw Error('Unexpected Google action');
      if (!linked) { linked = true; return { linked }; }
      return { token: 'fixture-token', account: { id: 'same-local-owner' } };
    },
    acceptAccount(value) { token = value; },
  };
  const profile = googleAccountControl(api, { id: 'same-local-owner' }, assert.fail);
  document.body.append(profile.element); await tick();
  const form = document.querySelector('form');
  form.querySelector('input').value = 'local-password';
  form.dispatchEvent(new window.Event('submit', { cancelable: true }));
  await tick();
  assert.deepEqual(starts[0], { intent: 'link', password: 'local-password' });
  assert.equal(form.querySelector('input').value, '');
  assert.match(profile.element.textContent, /Unlink Google account/);
  profile.dispose(); profile.element.remove();
  const login = googleAccountControl(api, null, result => { reopened = result; });
  document.body.append(login.element); await tick();
  assert.match(login.element.textContent, /Sign in with Google/);
  document.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await tick();
  assert.deepEqual(starts[1], { intent: 'sign-in' });
  assert.equal(token, 'fixture-token');
  assert.equal(reopened.account.id, 'same-local-owner');
  login.dispose();
});
