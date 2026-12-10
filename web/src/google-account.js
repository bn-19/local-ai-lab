import { element as el } from './dashboard.js';

export function googleAccountControl(api, account, authenticated, { level = 2 } = {}) {
  const element = el('section', { 'aria-label': 'Google sign-in' });
  const message = el('p', { role: 'status' });
  const route = action => '/api/accounts/google/' + action;
  let closed = false, activeId, timer, version = 0;

  function cancel() {
    version++;
    clearTimeout(timer);
    if (activeId) void api.post(route('cancel'), { id: activeId }).catch(() => {});
    activeId = undefined;
  }
  async function refresh() {
    const status = await api.get(route('status'));
    if (closed) return;
    element.replaceChildren();
    if (!status.linked && api.googleLinkAvailable === false) {
      if (message.textContent) element.append(message);
      return;
    }
    if (!account && !status.canSignIn) {
      element.append(el('p', {}, 'You can link Google after creating your local account.'));
      return;
    }
    const label = account ? status.linked ? 'Unlink Google account' : 'Link Google account' : 'Sign in with Google';
    const submit = el('button', { type: 'submit', class: 'secondary' }, label);
    const form = el('form', { class: 'account-form' });
    const cancelButton = el('button', { type: 'button', class: 'text-button', hidden: true, onClick() {
      cancel(); submit.disabled = false; cancelButton.hidden = true; message.textContent = 'Google sign-in cancelled.';
    } }, 'Cancel Google sign-in');
    const password = el('input', { id: 'google-local-password', type: 'password', autocomplete: 'current-password', maxlength: 256, required: true });
    if (account) {
      element.append(el('h' + level, {}, 'Google sign-in'),
        el('p', {}, status.linked ? 'This profile is linked to Google. Unlinking signs out your other sessions and clears remembered sign-in on this Mac.' : 'Link Google to reopen these chats with your Google account on this Mac.'));
      form.append(el('label', { for: password.id }, 'Confirm your local password'), password);
    }
    form.append(submit, cancelButton);
    element.append(form, message);
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled || closed) return;
      const attempt = ++version;
      submit.disabled = true;
      const localPassword = password.value;
      password.value = '';
      try {
        if (account && status.linked) {
          await api.post(route('unlink'), { password: localPassword });
          if (closed || version !== attempt) return;
          message.textContent = 'Google account unlinked.';
          await refresh();
          return;
        }
        const result = await api.post(route('start'), account ? { intent: 'link', password: localPassword } : { intent: 'sign-in' });
        if (closed || version !== attempt) {
          void api.post(route('cancel'), { id: result.id }).catch(() => {});
          return;
        }
        activeId = result.id;
        cancelButton.hidden = false;
        message.textContent = 'Continue in your default browser, then return to Local Lab.';
        async function poll() {
          if (closed || attempt !== version) return;
          try {
            const result = await api.post(route('finish'), { id: activeId });
            if (closed || attempt !== version) return;
            if (result.pending) { timer = setTimeout(poll, 1000); return; }
            activeId = undefined;
            if (result.token) {
              api.acceptAccount(result.token);
              authenticated({ hasAccounts: true, account: result.account });
            } else {
              message.textContent = 'Google account linked.';
              await refresh();
            }
          } catch (error) {
            if (closed || attempt !== version) return;
            cancel(); submit.disabled = false; cancelButton.hidden = true; message.textContent = error.message;
          }
        }
        await poll();
      } catch (error) {
        if (closed || attempt !== version) return;
        submit.disabled = false; message.textContent = error.message;
      }
    };
  }
  void refresh().catch(error => { if (!closed) { message.textContent = error.message; element.append(message); } });
  return { element, dispose() { closed = true; cancel(); } };
}
