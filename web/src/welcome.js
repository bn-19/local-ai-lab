// First run (redesign phase 7): a calm welcome on the new-chat landing for
// someone who just installed Local Lab. No account and no cloud: the promise
// in one line, what Local Lab checks about this Mac (its actual readings from
// /api/health), and the first download explained with its size and an
// explicit Download button. Nothing downloads on its own. The main composer
// sits right under it, so the first action is just asking.
//
// It shows until it is dismissed (remembered on this device) or until there
// is any chat or model; never again after that.
import { element as el } from './dashboard.js';

export const WELCOME_KEY = 'local-lab-welcome-dismissed';
export const WELCOME_GREETING = 'What do you want help with?';
export function welcomeDismissed(storage = globalThis.localStorage) {
  try { return storage?.getItem(WELCOME_KEY) === '1'; } catch { return false; }
}
export function dismissWelcome(storage = globalThis.localStorage) {
  try { storage?.setItem(WELCOME_KEY, '1'); } catch { /* this page only */ }
}
/**
 * Show the welcome? Only while connected, after the first state arrived
 * (no flash for people with chats), with no chat or model yet, and not
 * dismissed.
 */
export function shouldShowWelcome({ connected, state, dismissed }) {
  if (!connected || dismissed || !state || typeof state !== 'object') return false;
  const list = value => Array.isArray(value) ? value : [];
  if (list(state.tasks).some(task => task?.kind === 'conversation')) return false;
  if (list(state.models).length) return false;
  return true;
}

const gb = value => Number.isFinite(value) ? (value >= 10 ? Math.round(value) : Math.round(value * 10) / 10).toLocaleString() + ' GB' : null;
const active = job => ['queued', 'running'].includes(job?.status);
function progressText(job) {
  const total = job?.progress?.total, done = job?.progress?.completed;
  const percent = Number.isFinite(total) && total > 0 && Number.isFinite(done) ? ' · ' + Math.min(100, Math.floor(done / total * 100)) + '%' : '';
  return (String(job?.stage || '').trim() || (job?.status === 'queued' ? 'Waiting to start' : 'Downloading')) + percent;
}

/** What Local Lab checks on this Mac, from /api/health, in plain words. */
export function macChecks(health) {
  const machine = health?.machine || {};
  const runtimes = health?.runtimes || {};
  const memory = gb(machine.memoryGB);
  const disk = gb(machine.freeDiskGB);
  const ready = runtimes.terse?.ready === true;
  return [
    { key: 'memory', label: 'Memory', value: memory ? memory + (Number.isFinite(machine.availableMemoryGB) ? ' · ' + gb(machine.availableMemoryGB) + ' free now' : '') : 'Not reported yet', ok: Boolean(memory) },
    { key: 'disk', label: 'Free disk', value: disk ? disk + ' free' : 'Not reported yet', ok: Boolean(disk) },
    // The job queue that runs every model on this Mac. Its own error says what to start.
    { key: 'runtime', label: 'Local engine', value: ready ? 'Ready' : (runtimes.terse?.error || 'Not ready yet'), ok: ready },
  ];
}

/**
 * The welcome panel. update({health, offer, setupJob}) re-renders it:
 * offer is /api/health chatSetup ({modelId, revision, downloadGB}) or null
 * when the text model is already on this Mac; setupJob is the latest
 * chat-setup job. onDownload() approves the download; onStop(job) stops it;
 * onSkip() dismisses the welcome.
 */
export function welcomePanel({ onDownload = async () => {}, onStop = async () => {}, onSkip = () => {} } = {}) {
  const promise = el('p', { class: 'welcome-promise' }, 'Private, free, no usage limits. Local Lab runs on this Mac: no account and no cloud needed.');
  const checksTitle = el('h2', { class: 'welcome-subtitle', id: 'welcome-checks-title' }, 'Checked on this Mac');
  const checks = el('ul', { class: 'welcome-checks', role: 'list', 'aria-labelledby': checksTitle.id });
  const downloadText = el('p', { class: 'welcome-download-text' });
  const downloadNote = el('p', { class: 'welcome-download-note muted' });
  const download = el('button', { type: 'button', class: 'secondary welcome-download' });
  const stop = el('button', { type: 'button', class: 'text-button welcome-stop', hidden: true }, 'Stop download');
  const status = el('p', { class: 'welcome-status', role: 'status' });
  const downloadBox = el('section', { class: 'welcome-download-box', 'aria-labelledby': 'welcome-download-title' },
    el('h2', { class: 'welcome-subtitle', id: 'welcome-download-title' }, 'Your first model'), downloadText, downloadNote,
    el('div', { class: 'welcome-actions' }, download, stop), status);
  const skip = el('button', { type: 'button', class: 'text-button welcome-skip' }, 'Skip intro');
  const element = el('section', { class: 'welcome', 'aria-label': 'Welcome to Local Lab' },
    promise, el('div', { class: 'welcome-grid' }, el('section', { class: 'welcome-checks-box', 'aria-labelledby': checksTitle.id }, checksTitle, checks), downloadBox), skip);
  let current = { health: null, offer: null, setupJob: null }, busy = false;
  function render() {
    const { health, offer, setupJob } = current;
    checks.replaceChildren(...macChecks(health).map(item => el('li', { 'data-check': item.key, 'data-ok': String(item.ok) },
      el('span', { class: 'welcome-check-label' }, item.label), el('span', { class: 'welcome-check-value' }, item.value))));
    const running = active(setupJob);
    const failed = ['failed', 'interrupted'].includes(setupJob?.status);
    const cancelled = setupJob?.status === 'cancelled';
    const size = Number.isFinite(offer?.downloadGB) ? offer.downloadGB.toFixed(2) + ' GB' : null;
    const name = String(offer?.modelId || '').split('/').pop() || 'the text model';
    if (running) {
      downloadText.textContent = 'Downloading ' + name + (size ? ' (' + size + ')' : '') + '. You can start writing now.';
      downloadNote.textContent = progressText(setupJob);
    } else if (offer) {
      downloadText.textContent = 'Your first answer needs a one-time download: ' + name + (size ? ', ' + size : '') + '. It stays on this Mac and works offline after that.';
      downloadNote.textContent = failed ? 'The last download stopped: ' + (setupJob.error || 'no details were reported.') + ' Nothing is downloaded until you choose Download.'
        : cancelled ? 'You stopped the download. Nothing is downloaded until you choose Download.'
        : 'Nothing is downloaded until you choose Download. You can also just ask below; Local Lab will ask first.';
    } else {
      downloadText.textContent = 'The text model is ready on this Mac. Ask anything below.';
      downloadNote.textContent = 'Local Lab asks before any other download, with its size.';
    }
    download.hidden = running || !offer;
    download.textContent = failed || cancelled ? 'Try download again' + (size ? ' · ' + size : '') : 'Download' + (size ? ' · ' + size : '');
    download.disabled = busy;
    stop.hidden = !running;
    stop.disabled = busy;
  }
  async function act(work, done) {
    if (busy) return;
    busy = true; render(); status.textContent = '';
    try { await work(); status.textContent = done; }
    catch (error) { status.textContent = error.message; }
    finally { busy = false; render(); }
  }
  // The only way the first download starts here: this button, with its size on it.
  download.addEventListener('click', () => act(() => onDownload(current.offer), 'Download started. You can keep writing.'));
  stop.addEventListener('click', () => act(() => onStop(current.setupJob), 'Stopping the download…'));
  skip.addEventListener('click', () => onSkip());
  function update(next = {}) { current = { ...current, ...next }; render(); }
  render();
  return { element, update };
}
