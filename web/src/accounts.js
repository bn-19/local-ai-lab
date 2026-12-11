import { archiveExclusions, checkedArchiveScope } from './archive-scope.js';
import { credential, remember, protectedReturnAvailable } from './account-return.js';
import { element as el } from './dashboard.js';
import { storageInventoryView } from './model-inventory.js';
import { googleAccountControl } from './google-account.js';

function archiveControls(api, onRestored, { level = 2 } = {}) {
  let downloadURL, disposed = false, awaitingSave = false;
  const section = el('section', { class: 'account-group' });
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
    const form = el('form', { class: saving ? 'account-form archive-save-form' : 'account-form' });
    const secret = el('input', { type: 'password', required: true, minlength: 12, maxlength: 1024,
      autocomplete: saving ? 'new-password' : 'off' });
    const confirm = el('input', { type: 'password', required: true, autocomplete: 'new-password' });
    const file = el('input', { type: 'file', accept: '.locallab', required: true });
    const submit = el('button', { type: 'submit', class: 'secondary' }, saving ? 'Prepare encrypted file' : 'Restore into this account');
    let reviewedScope, reviewing = false;
    const reviewStatus = el('p', { role: 'status' });
    const scope = el('section', { class: 'archive-scope', hidden: true });
    const fields = el('div', { class: 'archive-passphrases', hidden: saving },
      el('label', {}, 'Archive passphrase (12 or more characters)', secret),
      saving ? el('label', {}, 'Confirm passphrase', confirm) :
        el('p', {}, 'Restore adds supported saved work and applies the archive’s account and model memory settings. Open a restored chat to review any required model download.'),
      submit);
    function resetReview() {
      reviewedScope = undefined;
      fields.hidden = saving;
      next.hidden = true;
      scope.hidden = true;
      review.hidden = false;
      review.textContent = 'Review archive contents';
      reviewStatus.textContent = '';
      secret.value = confirm.value = '';
    }
    async function reviewContents() {
      if (reviewing || disposed) return;
      reviewing = true;
      review.disabled = true;
      clearDownload();
      resetReview();
      reviewStatus.textContent = 'Checking archive contents…';
      try {
        const preview = await api.get('/api/workspace/export-scope');
        if (disposed) return;
        reviewedScope = checkedArchiveScope(preview.exclusions);
        const omitted = reviewedScope.length > 0;
        scope.replaceChildren(
          el('h4', {}, omitted ? 'Partial archive' : 'Workspace archive'),
          el('p', {}, 'Includes saved chats (including private chats), supported attachments and saved results, and supported account memory and settings.'),
          el('p', {}, 'Local sign-in, pairing tokens and downloaded base model files stay on this Mac.'),
          omitted ? el('h5', {}, 'Also stays on this Mac') : null,
          omitted ? el('ul', {}, ...reviewedScope.map(key => el('li', {}, archiveExclusions[key]))) : null);
        scope.hidden = false;
        next.hidden = false;
        review.textContent = 'Review contents again';
        reviewStatus.textContent = 'Archive contents are ready to review.';
        submit.textContent = omitted ? 'Prepare partial encrypted file' : 'Prepare encrypted file';
      } catch (error) {
        if (disposed) return;
        resetReview();
        if (error.status === 404) {
          // Older companions have no scope preview. Keep their original save
          // path and explicitly report that this app cannot verify its scope.
          reviewedScope = [];
          scope.replaceChildren(el('h4', {}, 'Archive preview unavailable'),
            el('p', {}, 'This older companion can prepare an encrypted workspace file. It cannot list which data will transfer before saving.'));
          scope.hidden = next.hidden = false;
          submit.textContent = 'Prepare encrypted file';
          review.hidden = true;
        } else reviewStatus.textContent = error.message;
      } finally {
        reviewing = false;
        review.disabled = false;
      }
    }
    const review = el('button', { type:'button', class:'secondary', onClick:reviewContents }, 'Review archive contents');
    const next = el('button', { type:'button', class:'secondary', hidden:true, onClick:()=>{
      if (!reviewedScope || reviewing) return;
      fields.hidden = false;
      next.hidden = true;
      secret.focus();
    } }, 'Continue to passphrase');
    if (saving) form.append(review, reviewStatus, scope, next, fields);
    else form.append(el('label', {}, 'Workspace archive', file), fields);
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled || (saving && (reviewing || !reviewedScope || fields.hidden))) return;
      clearDownload();
      if (saving && secret.value !== confirm.value) {
        status.textContent = 'The archive passphrases must match.';
        return;
      }
      submit.disabled = review.disabled = true;
      status.textContent = saving ? 'Encrypting your workspace…' : 'Restoring your workspace…';
      try {
        if (saving) {
          const blob = await api.exportWorkspace(secret.value, reviewedScope);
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
            : `Restored ${count(result.chats, 'chat')}, ${count(result.files, 'file')} and ${count(result.adapters, 'tuned model version')}.` +
              (result.releasedAdapters ? ' Previously released adapters: ' + result.releasedAdapters + '.' : '') +
              (result.models.length ? ' Referenced models include ' + result.models.map(model => model.id).join(', ') + '.' : '') +
              (result.exclusions?.length ? ' This was a partial archive. ' + result.exclusions.map(key => archiveExclusions[key]).join(' ') : '');
          file.value = '';
        }
      } catch (error) {
        if (!disposed) {
          status.textContent = error.message;
          if (saving && error.status === 409) {
            resetReview();
            review.focus();
          }
        }
      } finally {
        secret.value = confirm.value = '';
        submit.disabled = review.disabled = false;
      }
    };
    return el('details', {}, el('summary', {}, saving ? 'Save a workspace archive' : 'Open a workspace archive'), form);
  }
  section.append(el('h' + level, { class: 'account-group-title' }, 'Encrypted workspace'),
    el('p', { class: 'settings-note' }, 'Back up saved chats, including private chats, and supported attachments and settings. Local Lab lists any exclusions before you create a partial archive. The file limit is 1 GiB. Keep your passphrase to open the file again.'),
    action(true), action(false), status);
  return { element: section, dispose() { disposed = true; host?.removeEventListener('local-lab-workspace-file', nativeSave); clearDownload(); } };
}

export function accountWorkspace(api, { authenticated, signedOut }) {
  const content = el('div', { class: 'account-workspace' });
  let status, google, archive, placement = 'page';
  // Page placement uses h1 and h2. Inside Settings (dialog h2, panel h3) every
  // heading is built two levels lower, so the outline stays in order.
  const level = page => Math.min(6, page + (placement === 'settings' ? 2 : 0));
  const heading = page => 'h' + level(page);
  // A titled group: Profile, Memory, Security, Model storage, Danger zone.
  const group = (title, ...children) => el('section', { class: 'account-group' }, el(heading(2), { class: 'account-group-title' }, title), ...children);
  function render(next) {
    google?.dispose();
    archive?.dispose();
    archive = null;
    status = next;
    content.replaceChildren();
    if (!status) return;
    google = api.googleConfigured || (status.account && api.googleLinkAvailable === false)
      ? googleAccountControl(api, status.account, authenticated, { level: level(2) }) : null;
    if (status.account) {
      const allow = el('input', { type: 'checkbox', id: 'account-memory' });
      allow.checked = status.account.memoryAllowed === true;
      const memoryGroup = group('Memory', el('label', { class: 'checkbox-field' }, allow,
        'Allow models to use relevant earlier messages and saved notes from my chats.'),
      el('p', { class: 'settings-note' }, 'Each model has its own setting in a chat’s Context and settings. Private chats and messages sent with memory off stay out of cross-chat recall.'));
      allow.addEventListener('change', async () => {
        allow.disabled = true;
        try {
          status.account = await api.post('/api/accounts/memory', { allowed: allow.checked });
        } catch (error) {
          allow.checked = status.account.memoryAllowed;
          memoryGroup.append(el('p', { role: 'alert' }, error.message));
        } finally {
          allow.disabled = false;
        }
      });
      const inventory = el('div', {}, storageInventoryView(api, { level: level(3) }));
      if (api.sameOrigin) archive = archiveControls(api, result => {
        status.account.memoryAllowed = allow.checked = result.memoryAllowed;
        inventory.replaceChildren(storageInventoryView(api, { level: level(3) }));
        void api.get('/api/state').catch(() => {});
      }, { level: level(2) });
      const signOut = el('button', { type: 'button', class: 'secondary', onClick: async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
          await api.post('/api/accounts/sign-out');
          try { await credential('clear'); } finally { signedOut(); }
        } catch (error) {
          button.disabled = false;
          profile.append(el('p', { role: 'alert' }, error.message));
        }
      } }, 'Sign out');
      const profile = group('Profile',
        el('div', { class: 'account-row' },
          el('div', {}, el('strong', { class: 'account-name' }, status.account.name), el('p', { class: 'settings-note' }, 'Local account on this Mac')),
          signOut));
      if (protectedReturnAvailable()) {
        const keep = el('button', { type: 'button', class: 'secondary', onClick: async (event) => {
          const button = event.currentTarget;
          button.disabled = true;
          try {
            await remember(api);
            button.textContent = 'Signed in on this Mac';
          } catch (error) {
            profile.append(el('p', { role: 'alert' }, error.message));
            button.disabled = false;
          }
        } }, 'Keep me signed in on this Mac');
        profile.append(el('div', { class: 'account-row' }, el('p', { class: 'settings-note' }, 'Reopen this account on this Mac without typing your password.'), keep));
      }
      if (google) profile.append(google.element);
      const recovery = el('button', { type: 'button', class: 'secondary' }, 'Create a recovery code');
      const recoveryPassword = el('input', { type: 'password', id: 'recovery-password', autocomplete: 'current-password', 'aria-label': 'Current password for recovery code' });
      const security = group('Security',
        el('p', { class: 'settings-note' }, 'A recovery code lets you set a new password if you forget this one. Creating a code replaces any earlier code.'),
        el('label', { class: 'account-label', for: recoveryPassword.id }, 'Current password'),
        el('div', { class: 'account-inline' }, recoveryPassword, recovery));
      recovery.addEventListener('click', async () => {
        if (recovery.disabled) return;
        recovery.disabled = true;
        try {
          const result = await api.post('/api/accounts/recovery', { password: recoveryPassword.value });
          recoveryPassword.value = '';
          security.append(
            el('p', {}, 'Keep this code somewhere safe. It works once and replaces any earlier recovery code.'),
            el('code', { class: 'recovery-code' }, result.recoveryCode),
          );
        } catch (error) {
          security.append(el('p', { role: 'alert' }, error.message));
        } finally { recovery.disabled = false; }
      });
      const remove = el('button', { type: 'button', class: 'secondary danger' }, 'Delete account');
      const confirmName = el('input', { 'aria-label': 'Account name to delete', autocomplete: 'off', placeholder: 'Account name' });
      const password = el('input', {
        type: 'password',
        'aria-label': 'Password to delete account',
        autocomplete: 'current-password',
        placeholder: 'Password',
      });
      const confirm = el('button', { type: 'submit', class: 'danger' }, 'Permanently delete account');
      const warning = el('p', { role: 'status' });
      const deletion = el(
        'form',
        { hidden: true, class: 'account-form account-deletion' },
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
        confirmName.focus();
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
      if (placement !== 'settings') content.append(el('h1', {}, status.account.name), el('p', {}, 'Local account on this Mac'));
      content.append(profile, memoryGroup, security,
        ...(archive ? [archive.element] : []),
        group('Model storage', inventory),
        group('Danger zone',
          el('div', { class: 'account-row' },
            el('p', { class: 'settings-note' }, 'Deleting your account removes its chats, files and model references from this Mac.'),
            remove),
          deletion));
      content.dataset.signedIn = 'true';
      return;
    }
    delete content.dataset.signedIn;
    if (placement !== 'settings') content.append(el('h1', {}, status.hasAccounts ? 'Your local account' : 'Account & storage'));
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
    if (!status.hasAccounts) content.append(group('Model storage', storageInventoryView(api, { level: level(3) })));
  }
  function setPlacement(next) {
    if (next === placement) return;
    placement = next;
    if (status !== undefined) render(status);
  }
  return { element: content, render, setPlacement, placement: () => placement };
}
