import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseHTML } from 'linkedom';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
function dom(t, markup = '<!doctype html><html><body></body></html>') {
  const { document, window } = parseHTML(markup);
  Object.assign(globalThis, { document, window, Node: window.Node });
  t.after(() => { delete globalThis.document; delete globalThis.window; delete globalThis.Node; });
  return { document, window };
}
const { dataPanel } = await import('../src/data-panel.js');

test('Settings tabs: every panel is labelled by its tab, General has About and Your data, This Mac names the engine and model', t => {
  const { document } = dom(t, html);
  const tabs = [...document.querySelectorAll('#settings-dialog [role=tab]')];
  assert.ok(tabs.length >= 5);
  for (const tab of tabs) {
    const panel = document.getElementById(tab.getAttribute('aria-controls'));
    assert.ok(panel, tab.id + ' controls a panel');
    assert.equal(panel.getAttribute('role'), 'tabpanel');
    assert.equal(panel.getAttribute('aria-labelledby'), tab.id);
    assert.equal(tab.getAttribute('type'), 'button');
    assert.match(tab.textContent, /^[A-Z][a-z ]+$|^This Mac$/, 'sentence case');
  }
  const general = document.getElementById('settings-panel-general');
  assert.ok(general.querySelector('#settings-data'), 'Your data mounts in General');
  assert.match(general.textContent, /About/);
  const mac = document.getElementById('settings-panel-mac');
  assert.ok(mac.querySelector('#settings-mac-engine'));
  assert.ok(mac.querySelector('#settings-mac-model'));
  assert.doesNotMatch(document.getElementById('settings-dialog').textContent, /\b(LoRA|adapter|runtime)\b/i, 'no jargon in Settings');
});

test('Your data: each way out says whether it can be used now and why not', t => {
  dom(t);
  const opened = [];
  const panel = dataPanel({ onOpenAccount: from => opened.push(['account', from.textContent]), onOpenMemory: () => opened.push(['memory']), onOpenModels: () => opened.push(['models']) });
  document.body.append(panel.element);
  const button = label => [...panel.element.querySelectorAll('button')].find(node => node.textContent.startsWith(label));
  assert.equal(panel.element.querySelector('h4').textContent, 'Your data');
  assert.equal(button('Export').disabled, true, 'nothing works before connecting');
  assert.equal(button('Delete account').disabled, true);
  assert.equal(button('Memory').disabled, true);
  assert.match(panel.element.textContent, /Connect your Mac first/);

  panel.update({ connected: true, sameOrigin: false, signedIn: true, accounts: true });
  assert.equal(button('Export').disabled, true, 'the archive is only made by the local workspace');
  assert.match(panel.element.textContent, /Open the local workspace on your Mac/);
  assert.equal(button('Delete account').disabled, false);
  assert.match(panel.element.textContent, /Relay \(optional coordination\) is off/);

  panel.update({ connected: true, sameOrigin: true, signedIn: false, accounts: false });
  assert.equal(button('Export').disabled, true);
  assert.equal(button('Delete account').disabled, true, 'no account: nothing to delete in one go');
  assert.match(panel.element.textContent, /delete chats one by one/);

  panel.update({ connected: true, sameOrigin: true, signedIn: true, accounts: true });
  assert.equal(button('Export').disabled, false);
  assert.match(panel.element.textContent, /You choose where it goes/);
  button('Export').click(); button('Delete account').click(); button('Memory').click(); button('Models').click();
  assert.deepEqual(opened, [['account', 'Export…'], ['account', 'Delete account and its data…'], ['memory'], ['models']], 'each routes to the existing place that does it');
  // Plain claims: what is not sent, where models come from, what stays.
  assert.match(panel.element.textContent, /Your chats, files and memory are not sent to a cloud service/);
  assert.match(panel.element.textContent, /downloaded from their publisher/);
  assert.doesNotMatch(panel.element.textContent, /Nothing is sent/);
  assert.match(panel.element.textContent, /Downloaded models stay on this Mac/);
  // Each row: label and its description are separate blocks, button apart.
  for (const row of panel.element.querySelectorAll('.data-row')) {
    const text = row.querySelector('.settings-row-text');
    assert.equal(text.children.length, 2, 'a label and a description');
    assert.equal(text.children[0].tagName, 'STRONG');
    assert.equal(text.children[1].tagName, 'SMALL');
    assert.ok(row.querySelector('.settings-row-actions button'));
  }
});
