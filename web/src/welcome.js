// First run (redesign phase 7): a calm welcome on the new-chat landing for
// someone who just installed Local Lab: what it checks about this Mac (readings from
// /api/health), and the first download explained with its size and an
// explicit Download button. It suggests one starter model for this Mac's
// memory, with its fit label and why (lib/model-fit.mjs). Nothing downloads on its own. The main composer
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
    { key: 'disk', label: 'Disk space', value: disk ? disk + ' free' : 'Not reported yet', ok: Boolean(disk) },
    // The job queue that runs every model on this Mac. Its own error says what to start.
    { key: 'runtime', label: 'Local engine', value: ready ? 'Ready' : (runtimes.terse?.error || 'Not ready yet'), ok: ready },
  ];
}

// The plain fit label of a model on this Mac (lib/model-fit.mjs), as text only.
const FIT_KINDS = new Set(['fits', 'tight', 'too-big', 'unsupported']);
export function fitBadge(item, { className = 'fit-badge' } = {}) {
  if (!item || !FIT_KINDS.has(item.fit) || typeof item.label !== 'string') return null;
  return el('span', { class: className, 'data-fit': item.fit, title: typeof item.reason === 'string' ? item.reason : null }, item.label);
}

/**
 * What the first-model box says, from /api/health: starter is health.starter
 * (lib/model-fit.mjs starterPick), offer is health.chatSetup and setupJob the
 * latest job that sets the starter up. Pure, so it can be checked without a page.
 * action: 'chat' (reviewed chat download), 'catalog' (approved catalog
 * install), or null when there is nothing to download.
 */
export function starterView({ starter = null, offer = null, setupJob = null, catalogFit = [], chatReady, chatReadyModel = null, chatSetupError = null } = {}) {
  const running = active(setupJob);
  const failed = ['failed', 'interrupted'].includes(setupJob?.status);
  const cancelled = setupJob?.status === 'cancelled';
  const again = failed || cancelled || (offer?.runtime === 'ollama' && setupJob?.status === 'ready');
  // Chat setup checked the actual selected runtime and pinned artifact. The
  // catalog's Ollama display entry can have a different disk or memory budget.
  if (chatReady === true && !offer && !running) {
    const readyName = typeof chatReadyModel?.id === 'string' ? chatReadyModel.id.split('/').pop() : null;
    return { headline: '', why: '', text: (readyName || 'The text model') + ' is ready on this Mac.',
      note: '', action: null, button: '', running: false, showStarter: false };
  }
  const chosenOllama = offer?.runtime === 'ollama';
  const chat = chosenOllama || !starter || starter.setup === 'chat';
  const sizeGB = chat ? offer?.downloadGB : starter.downloadGB;
  const displayedGB = chosenOllama ? Math.ceil(offer.byteLimit / 1e7) / 100 : sizeGB;
  const size = Number.isFinite(displayedGB) && displayedGB > 0 ? displayedGB.toFixed(2) + ' GB' : null;
  const name = (chosenOllama ? offer.name : starter?.name) || String(offer?.modelId || '').split('/').pop() || 'the text model';
  const needed = chat ? Boolean(offer) : !starter.installed;
  // Older companions send no chatReady: no offer then meant the model was ready.
  const ready = chat ? !offer && chatReady !== false : starter.installed;
  const headline = !chosenOllama && starter ? starter.headline + '.' : '';
  const why = chosenOllama ? '' : starter?.why || '';
  const blocked = (Array.isArray(catalogFit) ? catalogFit : []).find(item => ['too-big', 'unsupported'].includes(item?.fit) && typeof item.reason === 'string');
  let text, note;
  if (running) {
    text = 'Downloading ' + name + (size ? ' (' + size + ')' : '') + '.';
    note = progressText(setupJob);
  } else if (needed) {
    text = name + ' runs offline on this Mac after download.';
    note = failed ? 'Download stopped: ' + (setupJob.error || 'no details were reported.')
      : cancelled ? 'Download stopped.' : 'Local Lab asks before downloading.';
  } else if (!starter && blocked) {
    text = 'No reviewed model runs on this Mac yet.'; note = chatSetupError || blocked.reason;
  } else if (ready) {
    text = (starter ? name : 'The text model') + ' is ready on this Mac.'; note = '';
  } else {
    text = (starter ? name : 'The text model') + ' cannot be set up right now.';
    note = String(chatSetupError || '') || (starter?.fit === 'tight' ? 'Close other apps, then check again. ' + starter.reason : '');
  }
  return { headline, why, text, note, action: running || !needed ? null : chat ? 'chat' : 'catalog',
    button: again ? 'Try download again' + (size ? ' · ' + size : '') : (chat ? 'Download' : 'Set up ' + name) + (size ? ' · ' + size : ''),
    running, showStarter: Boolean(starter) && !chosenOllama };
}

/**
 * The welcome panel. update({health, offer, setupJob}) re-renders it:
 * offer is /api/health chatSetup ({modelId, revision, downloadGB}) or null
 * when the text model is already on this Mac; health.starter is the one
 * suggested model for this Mac with its fit label; setupJob is the latest job
 * that sets that model up. onDownload(offer) approves the chat download,
 * onSetupStarter(starter) the approved catalog install of a larger starter;
 * onStop(job) stops it; onSkip() dismisses the welcome.
 */
export function welcomePanel({ onDownload = async () => {}, onSetupStarter = async () => {}, onStop = async () => {}, onSkip = () => {} } = {}) {
  const checksTitle = el('h2', { class: 'welcome-subtitle', id: 'welcome-checks-title' }, 'This Mac');
  const checks = el('ul', { class: 'welcome-checks', role: 'list', 'aria-labelledby': checksTitle.id });
  const starterHeadline = el('p', { class: 'welcome-starter' });
  const starterFit = el('p', { class: 'welcome-starter-fit' });
  const starterWhy = el('p', { class: 'welcome-starter-why muted' });
  const downloadText = el('p', { class: 'welcome-download-text' });
  const downloadNote = el('p', { class: 'welcome-download-note muted' });
  const download = el('button', { type: 'button', class: 'secondary welcome-download' });
  const stop = el('button', { type: 'button', class: 'text-button welcome-stop', hidden: true }, 'Stop download');
  const status = el('p', { class: 'welcome-status', role: 'status' });
  const downloadBox = el('section', { class: 'welcome-download-box', 'aria-labelledby': 'welcome-download-title' },
    el('h2', { class: 'welcome-subtitle', id: 'welcome-download-title' }, 'Your first model'), starterHeadline, starterFit, starterWhy, downloadText, downloadNote,
    el('div', { class: 'welcome-actions' }, download, stop), status);
  const skip = el('button', { type: 'button', class: 'text-button welcome-skip' }, 'Skip intro');
  const element = el('section', { class: 'welcome', 'aria-label': 'Welcome to Local Lab' },
    el('div', { class: 'welcome-grid' }, el('section', { class: 'welcome-checks-box', 'aria-labelledby': checksTitle.id }, checksTitle, checks), downloadBox), skip);
  let current = { health: null, offer: null, setupJob: null }, busy = false;
  function view() {
    const { health, offer, setupJob } = current;
    return starterView({ starter: health?.starter, offer, setupJob, catalogFit: health?.catalogFit,
      chatReady: health?.chatReady, chatReadyModel: health?.chatReadyModel, chatSetupError: health?.chatSetupError });
  }
  function render() {
    const { health } = current;
    checks.replaceChildren(...macChecks(health).map(item => el('li', { 'data-check': item.key, 'data-ok': String(item.ok) },
      el('span', { class: 'welcome-check-label' }, item.label), el('span', { class: 'welcome-check-value' }, item.value))));
    const starter = health?.starter || null;
    const state = view();
    starterHeadline.textContent = state.headline;
    starterHeadline.hidden = !state.headline;
    const badge = state.showStarter ? fitBadge(starter) : null;
    starterFit.replaceChildren(...(badge ? [badge] : []));
    starterFit.hidden = !badge;
    starterWhy.textContent = state.why;
    starterWhy.hidden = !state.why;
    downloadText.textContent = state.text;
    downloadNote.textContent = state.note;
    downloadNote.hidden = !downloadNote.textContent;
    download.hidden = !state.action;
    download.textContent = state.button;
    download.disabled = busy;
    const running = state.running;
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
  // Use the action actually displayed, including verified readiness.
  download.addEventListener('click', () => {
    const { action } = view();
    if (action === 'catalog') return act(() => onSetupStarter(current.health.starter), 'Download started. You can keep writing.');
    if (action === 'chat') return act(() => onDownload(current.offer, current.setupJob), 'Download started. You can keep writing.');
  });
  stop.addEventListener('click', () => act(() => onStop(current.setupJob), 'Stopping the download…'));
  skip.addEventListener('click', () => onSkip());
  function update(next = {}) { current = { ...current, ...next }; render(); }
  render();
  return { element, update };
}
