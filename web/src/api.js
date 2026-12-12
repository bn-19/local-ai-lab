export const LOOPBACK = 'http://127.0.0.1:4173';
const activityListeners = new Set();
let activityClient = null;
let selectedTaskId = null;
export function selectActivityTask(taskId) {
  selectedTaskId = taskId || null;
  publishActivity({ type: 'selection', taskId: selectedTaskId });
}
export function observeLocalActivity(listener) {
  activityListeners.add(listener);
  listener({ type: 'selection', taskId: selectedTaskId });
  if (activityClient?.connected) {
    listener({ type: 'connected' });
    activityClient.startActivity();
  }
  return () => {
    activityListeners.delete(listener);
    if (!activityListeners.size) activityClient?.stopActivity();
  };
}
function publishActivity(event) {
  for (const listener of activityListeners) {
    try { listener(event); } catch { /* A view failure must not interrupt local work. */ }
  }
}
export class LocalAPI {
  constructor({ origin = globalThis.location?.origin, fetcher = globalThis.fetch } = {}) {
    this.loopback = origin==='http://127.0.0.1:4174'?origin:LOOPBACK;
    this.sameOrigin = origin === this.loopback;
    this.fetcher = fetcher.bind(globalThis);
    this.token = '';
    this.session = '';
    this.needsSignIn = false;
    this.connected = false;
    this.controllers = new Set();
    this.activityTimer = null;
    this.activityGeneration = 0;
    this.activityStarted = false;
    this.workspaceGeneration = 0;
    this.workspaceListeners = new Set();
  }
  onWorkspaceChange(listener) {
    this.workspaceListeners.add(listener);
    return () => this.workspaceListeners.delete(listener);
  }
  #workspaceChanged() {
    const generation = ++this.workspaceGeneration;
    for (const listener of this.workspaceListeners) {
      try { listener(); } catch { /* A view failure must not interrupt pairing. */ }
    }
    return generation;
  }
  async pair(token) {
    if (!token.trim()) throw new Error('Enter the pairing token shown by your local companion.');
    this.connected = false;
    this.token = token.trim();
    this.session = '';
    this.needsSignIn = false;
    this.stopActivity();
    const generation = this.#workspaceChanged();
    try {
      const health = await this.request('/api/health');
      if (generation !== this.workspaceGeneration) throw new Error('The local connection changed while pairing.');
      if (!health.machine || !health.runtimes) throw new Error('The companion returned an unsupported health response.');
      this.connected = true;
      this.googleConfigured = this.sameOrigin && health.googleSignIn === true;
      this.googleLinkAvailable = this.sameOrigin && typeof health.googleLinkAvailable === 'boolean' ? health.googleLinkAvailable : undefined;
      this.needsSignIn = Boolean(health.accounts?.hasAccounts && !health.accounts.account);
      if (activityClient && activityClient !== this) activityClient.stopActivity();
      activityClient = this;
      publishActivity({ type: 'connected' });
      this.startActivity();
      return health;
    } catch (error) {
      if (generation === this.workspaceGeneration) this.disconnect();
      throw error;
    }
  }
  acceptAccount(token) {
    const changed = this.session !== token || this.needsSignIn;
    this.session = token; this.needsSignIn = false;
    if (changed) this.#workspaceChanged();
    this.stopActivity();
    this.startActivity();
  }
  disconnect() {
    this.session = ''; this.needsSignIn = false;
    this.stopActivity();
    this.token = ''; this.connected = false;
    this.#workspaceChanged();
    if (activityClient === this) { activityClient = null; selectedTaskId = null; publishActivity({ type: 'disconnected' }); }
    for (const controller of this.controllers) controller.abort();
    this.controllers.clear();
  }
  stopActivity() {
    clearTimeout(this.activityTimer);
    this.activityTimer = null;
    this.activityStarted = false;
    this.activityGeneration++;
  }
  startActivity() {
    if (!this.connected || this.needsSignIn || !activityListeners.size || this.activityStarted) return;
    this.activityStarted = true;
    this.pollInBackground();
  }
  pollInBackground() {
    void this.refreshActivity().catch(() => {}); // The activity listener receives the error.
  }
  async refreshActivity() {
    clearTimeout(this.activityTimer);
    this.activityTimer = null;
    const generation = ++this.activityGeneration;
    let delay = 4000;
    try {
      const state = await this.request('/api/state', { timeout: 10000 });
      if (generation === this.activityGeneration) {
        publishActivity({ type: 'state', state });
        for (const job of state.jobs || []) {
          if (job.status === 'running' || job.status === 'queued') {
            delay = Math.min(delay, job.kind === 'conversation-turn' ? 500 : 1000);
          }
        }
      }
      return state;
    } catch (error) {
      if (generation === this.activityGeneration) publishActivity({ type: 'error', error: error?.message || String(error),
        // network: the companion did not answer (unreachable, timed out or not the
        // companion); otherwise it answered with an error (status is the HTTP code).
        network: error?.network === true, status: error?.status ?? null });
      throw error;
    } finally {
      if (generation === this.activityGeneration && this.connected && activityListeners.size) {
        this.activityTimer = setTimeout(() => this.pollInBackground(), delay);
      }
    }
  }
  async request(path, { method = 'GET', body, headers = {}, timeout = 30000, archive = false } = {}) {
    if (!/^\/api\/[a-zA-Z0-9_/?=&.%:-]+$/.test(path)) throw new Error('Unsupported local API path.');
    if (!this.token) throw new Error('Connect your local companion first.');
    const generation = this.workspaceGeneration;
    const controller = new AbortController(); this.controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await this.fetcher(`${this.loopback}${path}`, {
        method, body, headers: { ...headers, ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
          ...(this.session ? { 'X-Local-Lab-Session': this.session } : {}) },
        signal: controller.signal, cache: 'no-store', credentials: this.sameOrigin ? 'same-origin' : 'omit', redirect: 'error',
        ...(!this.sameOrigin ? { targetAddressSpace: 'loopback' } : {})
      });
      if (archive && response.ok && response.headers.get('content-type') === 'application/vnd.local-lab.workspace')
        return await response.blob();
      if (!response.headers.get('content-type')?.includes('application/json')) throw Object.assign(new Error('Local companion API is unavailable. Start it and try connecting again.'), {network:true, status:response.status});
      const result = await response.json();
      if (response.status === 401 && generation === this.workspaceGeneration && this.connected &&
          !this.needsSignIn && !path.startsWith('/api/accounts/') && path !== '/api/health') {
        this.stopActivity();
        this.session = '';
        this.needsSignIn = true;
        this.#workspaceChanged();
        publishActivity({ type: 'account-locked' });
      }
      if (!response.ok) throw Object.assign(new Error(result.error || `Local request failed (${response.status}).`), {status:response.status});
      return result;
    } catch (error) {
      if (error.name === 'AbortError') throw Object.assign(new Error('The local request stopped or timed out. Check the companion before retrying.'), {network:true});
      if (error instanceof TypeError) throw Object.assign(new Error('Cannot reach the local companion. Check that it is running, this site is allowed, and browser local-network permission is granted.'), {network:true});
      throw error;
    } finally { clearTimeout(timer); this.controllers.delete(controller); }
  }
  get(path) {
    // A newly submitted job should set the next poll from the state we just read.
    if (path === '/api/state' && this.activityStarted) return this.refreshActivity();
    return this.request(path);
  }
  post(path, data = {}) { return this.request(path, { method: 'POST', body: JSON.stringify(data), headers: { 'Content-Type': 'application/json' } }); }
  delete(path, data) { return this.request(path, { method: 'DELETE', ...(data === undefined ? {} : { body: JSON.stringify(data), headers: { 'Content-Type': 'application/json' } }) }); }
  patch(path, data = {}) { return this.request(path, { method: 'PATCH', body: JSON.stringify(data), headers: { 'Content-Type': 'application/json' } }); }
  exportWorkspace(passphrase, exclusions = []) {
    return this.request('/api/workspace/export', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passphrase, ...(exclusions.length ? { exclusions } : {}) }), timeout: 300000, archive: true });
  }
  restoreWorkspace(file, passphrase) {
    return this.request('/api/workspace/restore', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' },
      body: new Blob([JSON.stringify(passphrase), '\n', file]), timeout: 300000 });
  }
  upload(file,{trend=false}={}) { const csv=/\.csv$/i.test(file.name); return this.request(csv?(trend?'/api/trends/datasets':'/api/datasets'):'/api/files', { method: 'POST', body: file, headers: { 'Content-Type': csv?'text/csv':'application/octet-stream', 'X-Filename': encodeURIComponent(file.name) }, timeout: 300000 }); }
}
