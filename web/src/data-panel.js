// Settings › General › Your data (redesign phase 7): where Local Lab keeps
// things, and the ways out that already exist (no new endpoints): the
// encrypted workspace archive and Delete account ("Delete account and its
// data" here) live in Account, Delete
// all memory in Personalisation, and freeing model storage on Models.
// This panel only explains and routes to them, with their real state.
import { element as el } from './dashboard.js';

/**
 * update({connected, sameOrigin, signedIn, accounts, relayEnabled}) shows
 * which of the actions can be used now and why not otherwise.
 */
export function dataPanel({ onOpenAccount = () => {}, onOpenMemory = () => {}, onOpenModels = () => {} } = {}) {
  const where = el('p', { class: 'settings-note' });
  const relay = el('p', { class: 'settings-note data-relay' });
  const exportNote = el('small', { id: 'data-export-note' });
  const exportButton = el('button', { type: 'button', class: 'secondary', 'aria-describedby': exportNote.id }, 'Back up workspace');
  const deleteNote = el('small', { id: 'data-delete-note' });
  const deleteButton = el('button', { type: 'button', class: 'secondary danger-text', 'aria-describedby': deleteNote.id }, 'Delete account and its data…');
  const memoryButton = el('button', { type: 'button', class: 'secondary' }, 'Manage memory');
  const storageButton = el('button', { type: 'button', class: 'secondary' }, 'Models and storage');
  const row = (action, note) => el('div', { class: 'settings-row data-row' }, action, note);
  const element = el('section', { class: 'settings-section data-panel', 'aria-labelledby': 'settings-data-title' },
    el('h4', { id: 'settings-data-title', class: 'settings-section-title' }, 'Your data'),
    where, relay,
    row(exportButton, exportNote), row(memoryButton), row(storageButton), row(deleteButton, deleteNote));
  exportButton.addEventListener('click', () => onOpenAccount(exportButton));
  deleteButton.addEventListener('click', () => onOpenAccount(deleteButton));
  memoryButton.addEventListener('click', () => onOpenMemory(memoryButton));
  storageButton.addEventListener('click', () => onOpenModels(storageButton));
  function update({ connected = false, sameOrigin = false, signedIn = false, accounts = false, relayEnabled = false } = {}) {
    where.textContent = connected
      ? 'Chats, files, models and memory stay in Local Lab’s folder on your Mac. You approve downloads from model publishers.'
      : 'When you connect, your chats, files, models and memory stay on your Mac, in Local Lab’s own folder.';
    relay.textContent = relayEnabled ? 'Relay is on: it coordinates jobs, but your chats and files are not sent through it.' : 'Relay (optional coordination) is off.';
    relay.hidden = !connected;
    // The archive is made by the local workspace for a signed-in account.
    const canExport = connected && sameOrigin && accounts && signedIn;
    exportNote.textContent = canExport ? 'Save an encrypted archive to a location you choose.'
      : !connected ? 'Connect your Mac first.'
      : !sameOrigin ? 'Open the local workspace on your Mac to save an encrypted archive.'
      : 'Sign in to a local account (Account) to save an encrypted archive.';
    exportButton.disabled = !canExport;
    const canDelete = connected && accounts && signedIn;
    deleteNote.textContent = canDelete ? 'Removes the account, chats, files, memory and model references. Downloaded models stay on this Mac for other accounts.'
      : !connected ? 'Connect your Mac first.'
      : 'Without a local account, delete chats one by one and models on Models.';
    deleteButton.disabled = !canDelete;
    memoryButton.disabled = storageButton.disabled = !connected;
  }
  update();
  return { element, update };
}
