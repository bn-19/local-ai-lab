import { credential, remember, protectedReturnAvailable } from './account-return.js';
import { element as el } from './dashboard.js';
import { storageInventoryView } from './model-inventory.js';
import { googleAccountControl } from './google-account.js';

function archiveControls(api, onRestored) {
  let downloadURL, disposed = false, awaitingSave = false;
  const section = el('section');
  const status = el('p', { role: 'status' });
  function clearDownload() {
    if (downloadURL) URL.revokeObjectURL(downloadURL);
    downloadURL = null;
    awaitingSave = false;
    status.replaceChildren();
  }
  function offerFile(message = '') {
    const link = el('a', { href: downloadURL, download: 'Local Lab Workspace.locallab',
      onClick: () => { awaitingSave = true; } }, 'Save encrypted workspace…');
    status.replaceChildren(message, link);
  }
  function nativeSave(event) {
    if (disposed || !downloadURL || !awaitingSave) return;
    awaitingSave = false;
    if (event.detail === 'saved') {
      clearDownload(); status.textContent = 'Encrypted workspace saved.';
    } else {
      offerFile(event.detail === 'cancelled' ? 'Save cancelled. ' : 'The file could not be saved. ');
    }
  }
  const host = globalThis.window?.localLabNativeCapabilities?.workspaceFileSave ? window : null;
  host?.addEventListener('local-lab-workspace-file', nativeSave);
  const count = (n, noun) => n + ' ' + noun + (n === 1 ? '' : 's');
  function action(saving) {
    const form = el('form', { class: 'account-form' });
    const secret = el('input', { type: 'password', required: true, minlength: 12, maxlength: 1024,
      autocomplete: saving ? 'new-password' : 'off' });
    const confirm = el('input', { type: 'password', required: true, autocomplete: 'new-password' });
    const file = el('input', { type: 'file', accept: '.locallab', required: true });
    const submit = el('button', { type: 'submit', class: 'secondary' }, saving ? 'Prepare encrypted file' : 'Restore into this account');
    if (!saving) form.append(el('label', {}, 'Workspace archive', file));
    form.append(el('label', {}, 'Archive passphrase (12 or more characters)', secret));
    if (saving) form.append(el('label', {}, 'Confirm passphrase', confirm));
    else form.append(el('p', {}, 'Restore adds saved work and applies the archive’s account and model memory settings. Open a restored chat to review any required model download.'));
    form.append(submit);
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled) return;
      clearDownload();
      if (saving && secret.value !== confirm.value) {
        status.textContent = 'The archive passphrases must match.';
        return;
      }
      submit.disabled = true;
      status.textContent = saving ? 'Encrypting your workspace…' : 'Restoring your workspace…';
      try {
        if (saving) {
          const blob = await api.exportWorkspace(secret.value);
          if (disposed) return;
          downloadURL = URL.createObjectURL(blob);
          offerFile();
        } else {
          const selected = file.files?.[0];
          if (!selected) throw Error('Choose a Local Lab workspace file.');
          if (selected.size > 1024 ** 3) throw Error('Choose an archive up to 1 GiB.');
          const result = await api.restoreWorkspace(selected, secret.value);
          if (disposed) return;
          onRestored(result);
          status.textContent = result.alreadyImported ? 'This archive is already in your account.'
            : `Restored ${count(result.chats, 'chat')}, ${count(result.files, 'file')} and ${count(result.adapters, 'tuned adapter')}.` +
              (result.releasedAdapters ? ' Previously released adapters: ' + result.releasedAdapters + '.' : '') +
              (result.models.length ? ' Referenced models include ' + result.models.map(model => model.id).join(', ') + '.' : '');
          file.value = '';
        }
      } catch (error) {
        if (!disposed) status.textContent = error.message;
      } finally {
        secret.value = confirm.value = '';
        submit.disabled = false;
      }
    };
    return el('details', {}, el('summary', {}, saving ? 'Save a workspace archive' : 'Open a workspace archive'), form);
  }
  section.append(el('h2', {}, 'Encrypted workspace'),
    el('p', {}, 'This encrypted file includes all your chats, including private chats, plus settings, attachments and tuned adapters. The file limit is 1 GiB. Shared base models travel as download references. Keep your passphrase to open the file again.'),
    action(true), action(false), status);
  return { element: section, dispose() { disposed = true; host?.removeEventListener('local-lab-workspace-file', nativeSave); clearDownload(); } };
}

export function accountWorkspace(api, { authenticated, signedOut }) {
  const content = el('div', { class: 'account-workspace' });
  let status, google, archive;
  function render(next) {
    google?.dispose();
    archive?.dispose();
    archive = null;
    status = next;
    content.replaceChildren();
    if (!status) return;
    google = api.googleConfigured || (status.account && api.googleLinkAvailable === false)
      ? googleAccountControl(api, status.account, authenticated) : null;
    if (status.account) {
      const allow = el('input', {
        type: 'checkbox',
        checked: status.account.memoryAllowed,
        id: 'account-memory',
      });
      allow.checked = status.account.memoryAllowed === true;
      allow.addEventListener('change', async () => {
        allow.disabled = true;
        try {
          status.account = await api.post('/api/accounts/memory', { allowed: allow.checked });
        } catch (error) {
          allow.checked = status.account.memoryAllowed;
          content.append(el('p', { role: 'alert' }, error.message));
        } finally {
          allow.disabled = false;
        }
      });
      const inventory = el('div', {}, storageInventoryView(api));
      if (api.sameOrigin) archive = archiveControls(api, result => {
        status.account.memoryAllowed = allow.checked = result.memoryAllowed;
        inventory.replaceChildren(storageInventoryView(api));
        void api.get('/api/state').catch(() => {});
      });
      content.append(
        el('h1', {}, status.account.name),
        el('p', {}, 'Local account on this Mac'),
        el(
          'button',
          {
            type: 'button',
            class: 'secondary',
            onClick: async (event) => {
              const button = event.currentTarget;
              button.disabled = true;
              try {
                await api.post('/api/accounts/sign-out');
                try {
                  await credential('clear');
                } finally {
                  signedOut();
                }
              } catch (error) {
                button.disabled = false;
                content.append(el('p', { role: 'alert' }, error.message));
              }
            },
          },
          'Sign out',
        ),
        ...(google ? [google.element] : []),
        el('h2', {}, 'Cross-chat memory'),
        el(
          'label',
          { class: 'checkbox-field' },
          allow,
          'Allow models to use relevant earlier messages and saved notes from my chats.',
        ),
        el('p', {}, 'Each model has its own setting in Chat settings. Private chats and messages sent with memory off stay out of cross-chat recall.'),
        ...(archive ? [archive.element] : []),
        el('h2', {}, 'Model storage'),
        inventory,
      );
      const recovery = el('button', { type: 'button' }, 'Create a recovery code');
      const recoveryPassword=el('input',{type:'password',autocomplete:'current-password','aria-label':'Current password for recovery code'});
      recovery.addEventListener('click', async () => {
        if(recovery.disabled)return;
        recovery.disabled=true;
        try {
          const result = await api.post('/api/accounts/recovery',{password:recoveryPassword.value});
          recoveryPassword.value='';
          content.append(
            el(
              'p',
              {},
              'Keep this code somewhere safe. It works once and replaces any earlier recovery code.',
            ),
            el('code', {}, result.recoveryCode),
          );
        } catch (error) {
          content.append(el('p', { role: 'alert' }, error.message));
        }
        finally { recovery.disabled=false; }
      });
      if (protectedReturnAvailable())
        content.append(
          el(
            'button',
            {
              type: 'button',
              onClick: async (event) => {
                const button = event.currentTarget;
                button.disabled = true;
                try {
                  await remember(api);
                  button.textContent = 'Signed in on this Mac';
                } catch (error) {
                  content.append(el('p', { role: 'alert' }, error.message));
                  button.disabled = false;
                }
              },
            },
            'Keep me signed in on this Mac',
          ),
        );
      content.append(el('label',{},'Current password to create or replace a recovery code',recoveryPassword),recovery);
      const remove = el('button', { type: 'button' }, 'Delete account');
      const confirmName = el('input', { 'aria-label': 'Account name to delete', autocomplete: 'off' });
      const password = el('input', {
        type: 'password',
        'aria-label': 'Password to delete account',
        autocomplete: 'current-password',
      });
      const confirm = el('button', { type: 'submit' }, 'Permanently delete account');
      const warning = el('p', { role: 'status' });
      const deletion = el(
        'form',
        { hidden: true },
        el(
          'p',
          {},
          'Delete all this account’s chats, files and model references? Type your account name and password. Shared models stay available for other accounts.',
        ),
        confirmName,
        password,
        confirm,
        warning,
      );
      remove.addEventListener('click', () => {
        deletion.hidden = false;
      });
      deletion.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (confirm.disabled) return;
        confirm.disabled = true;
        try {
          await api.post('/api/accounts/delete', {
            confirmName: confirmName.value,
            password: password.value,
          });
          try { await credential('clear'); } finally { signedOut(); }
        } catch (error) {
          warning.textContent = error.message;
          confirm.disabled = false;
        }
      });
      content.append(remove, deletion);
      return;
    }
    content.append(el('h1', {}, status.hasAccounts ? 'Your local account' : 'Account & storage'));
    const form = el('form', { class: 'account-form' });
    content.append(form);
    function credentials(create) {
      const name = el('input', {
        id: 'account-name',
        required: true,
        maxlength: 64,
        autocomplete: 'username',
      });
      const password = el('input', {
        id: 'account-password',
        required: true,
        type: 'password',
        maxlength: 256,
        ...(create ? { minlength: 8 } : {}),
        autocomplete: create ? 'new-password' : 'current-password',
      });
      const submit = el(
        'button',
        { type: 'submit', class: 'primary' },
        create ? 'Create account' : 'Sign in',
      );
      const message = el('p', { role: 'status' });
      const adopt = el('input', { type: 'checkbox', required: true });
      const allow = el('input', { type: 'checkbox', checked: true, id: 'signup-memory' });
      allow.checked = true;
      form.replaceChildren(
        el('label', { for: name.id }, 'Account name'),
        name,
        el('label', { for: password.id }, create ? 'Password (8 or more characters)' : 'Password'),
        password,
      );
      if (create && !status.hasAccounts)
        form.append(
          el(
            'label',
            { class: 'checkbox-field' },
            adopt,
            'Keep the existing chats, tools and files on this Mac in my account.',
          ),
        );
      if (create)
        form.append(
          el(
            'label',
            { class: 'checkbox-field' },
            allow,
            'Allow the same model to recall relevant messages from my other chats. Private chats are excluded.',
          ),
        );
      const keep = el('input', { type: 'checkbox' });
      if (protectedReturnAvailable())
        form.append(el('label', { class: 'checkbox-field' }, keep, 'Keep me signed in on this Mac'));
      form.append(submit, message);
      if (!create)
        form.append(
          el(
            'button',
            {
              type: 'button',
              onClick: () => {
                const code = el('input', { 'aria-label': 'Recovery code', autocomplete: 'off' });
                form.replaceChildren(
                  el('label', {}, 'Account name', name),
                  el('label', {}, 'Recovery code', code),
                  el('label', {}, 'New password', password),
                  submit,
                  message,
                );
                submit.textContent = 'Recover account';
                form.onsubmit = async (event) => {
                  event.preventDefault();
                  if (submit.disabled) return;
                  submit.disabled = true;
                  try {
                    const result = await api.post('/api/accounts/recover', {
                      name: name.value,
                      recoveryCode: code.value,
                      password: password.value,
                    });
                    code.value = password.value = '';
                    await credential('clear');
                    api.acceptAccount(result.token);
                    authenticated({ hasAccounts: true, account: result.account });
                  } catch (error) {
                    message.textContent = error.message;
                  } finally {
                    submit.disabled = false;
                  }
                };
              },
            },
            'Use a recovery code',
          ),
        );
      if (status.hasAccounts)
        form.append(
          el(
            'button',
            { type: 'button', class: 'text-button', onClick: () => credentials(!create) },
            create ? 'Use an existing account' : 'Create another account',
          ),
        );
      form.onsubmit = async (event) => {
        event.preventDefault();
        if (submit.disabled) return;
        submit.disabled = true;
        try {
          const result = await api.post(create ? '/api/accounts/register' : '/api/accounts/sign-in', {
            name: name.value,
            password: password.value,
            ...(create
              ? { adoptExisting: adopt.checked === true, memoryAllowed: allow.checked === true }
              : {}),
          });
          password.value = '';
          api.acceptAccount(result.token);
          if (keep.checked)
            try {
              await remember(api);
            } catch (error) {
              message.textContent = error.message;
            }
          authenticated({ hasAccounts: true, account: result.account });
        } catch (error) {
          message.textContent = error.message;
        } finally {
          submit.disabled = false;
        }
      };
    }
    credentials(!status.hasAccounts);
    if (google) content.append(google.element);
    if (!status.hasAccounts) content.append(el('h2', {}, 'Model storage'), storageInventoryView(api));
  }
  return { element: content, render };
}
