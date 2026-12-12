import { element as el } from './dashboard.js';
import { formatBytes } from './model-page.js';
import { loadingState, errorState } from './states.js';

// Background improvement (redesign phase 6), in the person's words: a quiet
// status line and an Improvement section on a model's page, a small notice in
// the model's chats when a better version took over, and Settings ›
// Improvement. Every figure comes from the companion (features.modelImprovement);
// nothing here claims an improvement the companion did not measure.

const dateLabel = at => Number.isFinite(at) ? new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '';
const plural = (count, one, many = one + 's') => `${count} ${count === 1 ? one : many}`;
// The settings a version trained with. Versions made before settings were
// fitted to each Mac recorded only a recipe name.
const recipeText = recipe => recipe === 'compact' ? 'Lighter recipe'
  : typeof recipe === 'string' && recipe && recipe !== 'standard' ? 'Trained with ' + recipe : null;
// A local judge's held-out verdicts when it decided, otherwise checks passed.
const judged = value => value && Number.isInteger(value.wins) && Number.isInteger(value.losses) && Number.isInteger(value.judged) && value.judged > 0;
const scoreText = (score, previous) => {
  if (score?.method === 'judge' && judged(score.judge))
    return `judged better${previous ? ' than v' + previous : ''} on ${score.judge.wins} of ${score.judge.judged} held-out replies` + (score.judge.losses ? `, worse on ${score.judge.losses}` : '');
  return score && Number.isFinite(score.right) && Number.isFinite(score.total)
    ? `${score.right} of ${score.total} checks right` + (Number.isFinite(score.previousRight) && previous ? ` (v${previous} had ${score.previousRight})` : '') : '';
};

/** One line for a model card or the top of a model page: plain progress when the companion sends it. */
export function improvementLine(status) {
  if (typeof status?.progress?.text === 'string' && status.progress.text) return status.progress.text;
  if (!status || typeof status.label !== 'string') return '';
  return status.label;
}

// What the offer says, by how the model can improve (status.offerPath from
// lib/model-improvement.mjs improvementPath). A model that improves only
// through learned preferences (for example an Ollama chat) is told about the
// style guide, never about weights or versions. The card shows only while
// the account opt-in is off, so it says what happens once it is on, not that
// the model is learning already.
const OFFER_ACCOUNT = 'This setting applies to eligible models in your account on this Mac. Review what they can learn from and when they run before turning it on.';
export function offerWording(path) {
  const title = 'Review background improvement?';
  if (path === 'preferences') return { title, text: 'When background improvement is on, this model keeps a short style guide that it writes on this Mac from replies you mark Good. ' +
    'The guide is used in this model’s chats when memory is on, and you can turn it off at any time. ' + OFFER_ACCOUNT };
  return { title, text: OFFER_ACCOUNT };
}

// A model can suggest the account setting. Reviewing it changes no settings.
function offerCard({ onReviewSettings, onNotNow, path }) {
  const wording = offerWording(path);
  const review = el('button', { type: 'button', class: 'primary', onClick: event => onReviewSettings(event.currentTarget) }, 'Review account settings');
  const notNow = el('button', { type: 'button', class: 'text-button' }, 'Not now');
  const status = el('p', { class: 'improvement-offer-status', role: 'status' });
  const element = el('div', { class: 'improvement-offer', role: 'region', 'aria-label': 'Background improvement' },
    el('p', { class: 'improvement-offer-title' }, el('strong', {}, wording.title)),
    el('p', { class: 'improvement-offer-text' }, wording.text),
    el('div', { class: 'improvement-offer-actions' }, review, notNow), status);
  notNow.addEventListener('click', async () => {
    review.disabled = notNow.disabled = true;
    status.textContent = 'Saving…';
    try { await onNotNow(); }
    catch (error) { status.textContent = error.message; review.disabled = notNow.disabled = false; notNow.focus(); }
  });
  return element;
}

const offerDismissed = 'You can review background improvement in Settings.';

export function improvementOfferCard(api, model, { onAnswered = () => {}, onReviewSettings = () => {} } = {}) {
  if (model?.improvement?.offer !== 'ask') return null;
  const element = offerCard({ onReviewSettings, path: model.improvement.offerPath, onNotNow: async () => {
    const status = await api.post('/api/models/' + model.id + '/improvement/offer', { answer: 'not-now' });
    element.replaceChildren(el('p', { class: 'improvement-offer-status', role: 'status' }, offerDismissed));
    element.dataset.answered = 'not-now';
    onAnswered(status);
  } });
  element.classList.add('chat-improvement-offer');
  element.dataset.modelId = model.id;
  return element;
}

/** What the person taught it, counted. */
export function examplesText(status) {
  const sources = status?.sources || {};
  const parts = [[sources.edited, 'edited by you'], [sources.good, 'marked Good'], [sources.corrected, 'corrected'], [sources.pinned, 'pinned']]
    .filter(([count]) => count > 0).map(([count, label]) => `${count} ${label}`);
  return `Learning from ${plural(status?.examples || 0, 'example')}` + (parts.length ? ' · ' + parts.join(' · ') : '');
}

/**
 * The Improvement section of a model's page: status, versions (Use this
 * version), runs that were not kept and why, Pause/Resume and Improve now.
 * show(model) loads GET /api/models/:id/improvement.
 */
export function improvementSection(api, { onChanged = () => {}, onReviewSettings = () => {} } = {}) {
  const heading = el('h2', { id: 'model-page-improvement-title' }, 'Improvement');
  const line = el('p', { class: 'improvement-line' });
  const reason = el('p', { class: 'improvement-reason muted', hidden: true });
  const lastRun = el('p', { class: 'improvement-last-run muted', hidden: true });
  const offerSlot = el('div', { class: 'improvement-offer-slot', hidden: true });
  const learned = el('p', { class: 'improvement-examples muted' });
  // Training settings are fitted to this Mac's free memory; say which where runs are shown.
  const recipe = el('p', { class: 'improvement-recipe muted', hidden: true });
  const weightProgress = el('p', { class: 'improvement-weight-progress muted', hidden: true });
  const improveNow = el('button', { type: 'button', class: 'secondary' }, 'Improve now');
  const pause = el('button', { type: 'button', class: 'text-button' }, 'Pause');
  const reviewSettings = el('button', { type: 'button', class: 'text-button', hidden: true,
    onClick: event => onReviewSettings(event.currentTarget) }, 'Review account settings');
  const stop = el('button', { type: 'button', class: 'text-button', hidden: true }, 'Stop');
  const actions = el('div', { class: 'model-page-actions improvement-actions' }, reviewSettings, improveNow, pause, stop);
  const versionsTitle = el('h3', {}, 'Versions');
  const versions = el('ul', { class: 'improvement-versions', role: 'list' });
  const triedList = el('ul', { class: 'improvement-tried', role: 'list' });
  const tried = el('details', { class: 'improvement-tried-details', hidden: true }, el('summary', {}, 'Tried, not kept'), triedList);
  const privacy = el('p', { class: 'muted improvement-privacy' });
  const status = el('p', { class: 'improvement-status', role: 'status' });
  // Learned preferences (lib/learned-preferences.mjs): the guide, shown as
  // plain text, with Turn off and Go back. Works on any Mac and runtime.
  const preferencesTitle = el('h3', {}, 'Learned preferences');
  const preferencesLine = el('p', { class: 'improvement-preferences-line' });
  const guide = el('blockquote', { class: 'improvement-preferences-guide', hidden: true });
  const preferencesToggle = el('button', { type: 'button', class: 'text-button' }, 'Turn off');
  const preferencesBack = el('button', { type: 'button', class: 'text-button', hidden: true }, 'Go back');
  const preferencesTried = el('p', { class: 'muted improvement-preferences-tried', hidden: true });
  const preferencesNote = el('p', { class: 'muted' }, 'Written on this Mac by the model, from replies you marked Good. It describes style and is used in this model’s chats when memory is enabled. Turn it off at any time.');
  const preferencesBlock = el('div', { class: 'improvement-preferences', hidden: true }, preferencesTitle, preferencesLine, guide,
    el('div', { class: 'model-page-actions' }, preferencesToggle, preferencesBack), preferencesTried, preferencesNote);
  const details = el('div', { class: 'improvement-details' }, learned, recipe, actions, preferencesBlock, weightProgress, versionsTitle, versions, tried, privacy);
  const element = el('section', { class: 'model-page-section model-page-improvement', 'aria-labelledby': heading.id, hidden: true },
    heading, line, reason, lastRun, offerSlot, details, status);
  let modelId = null, current = null, busy = false, stamp = 0, offerShown = null;
  function render() {
    if (!current) return;
    line.textContent = improvementLine(current);
    const supported = current.supported !== false;
    details.hidden = !supported;
    reason.hidden = !supported || !current.reason || current.reason === current.label || current.state === 'up-to-date';
    reason.textContent = current.reason || '';
    // The plain progress line already says why it waits.
    if (current.progress?.text) reason.hidden = true;
    lastRun.textContent = current.weightProgress?.lastRun ? 'Weight tuning · ' + current.weightProgress.lastRun : current.progress?.lastRun || '';
    lastRun.hidden = !supported || !lastRun.textContent;
    const asking = supported && current.offer === 'ask';
    if (asking && offerShown !== modelId) {
      offerShown = modelId;
      offerSlot.replaceChildren(offerCard({ onReviewSettings, onNotNow: dismissOffer, path: current.offerPath }));
    }
    if (!asking) { offerShown = null; offerSlot.replaceChildren(); }
    offerSlot.hidden = !asking;
    reviewSettings.hidden = !supported || asking || current.offer === undefined || current.settings?.scheduleEnabled !== false;
    const dualPath = current.weightsSupported && current.preferences?.supported;
    learned.textContent = (dualPath ? 'Weight tuning · ' : '') + examplesText(current);
    // The settings fitted to this Mac's memory (lib/tuning-tiers.mjs).
    recipe.hidden = current.weightsSupported !== true || current.tuning?.tier !== 'fitted' || !current.tuning.summary;
    recipe.textContent = recipe.hidden ? '' : current.tuning.summary;
    weightProgress.textContent = current.weightProgress?.text ? 'Weight tuning · ' + current.weightProgress.text : '';
    weightProgress.hidden = !weightProgress.textContent;
    const running = Boolean(current.job);
    improveNow.hidden = running;
    improveNow.disabled = busy;
    pause.textContent = current.paused ? 'Resume' : 'Pause';
    pause.setAttribute('aria-label', current.paused ? 'Resume improving this model' : 'Pause improving this model');
    pause.disabled = busy;
    stop.hidden = !running;
    stop.disabled = busy;
    versions.replaceChildren(...(current.versions || []).map(version => {
      const facts = [version.original ? 'Original' : dateLabel(version.createdAt),
        version.exampleCount ? plural(version.exampleCount, 'example') : null,
        scoreText(version.score, version.previousNumber),
        recipeText(version.recipe),
        version.status === 'removed' ? (Number.isFinite(version.freedBytes) && version.freedBytes > 0 ? 'Removed · freed ' + formatBytes(version.freedBytes) : 'Removed to save space') : null,
        version.status === 'removing' ? 'Removing to save space…' : null,
      ].filter(Boolean).join(' · ');
      const use = version.canUse ? el('button', { type: 'button', class: 'text-button', 'data-version': String(version.number),
        'aria-label': 'Use ' + version.label, onClick: () => useVersion(version.number) }, 'Use this version') : null;
      return el('li', { 'data-status': version.status },
        el('span', { class: 'improvement-version-label' }, el('strong', {}, version.label), version.status === 'current' ? el('span', { class: 'state-pill' }, 'Current') : null),
        el('small', {}, facts), use);
    }));
    const weights = current.weightsSupported !== false;
    privacy.textContent = 'Examples stay on this Mac. Private chats and turns, chats with memory off or attachments, and replies you exclude are left out.' +
      (weights ? ' A weight version is kept only when it does better on checks it never trained on: a local judge on this Mac compares its replies with the current version’s. If the judge can’t decide, the current version stays. A kept version can still reflect replies from chats deleted later. Removing that version or model deletes those weights.' : '');
    versionsTitle.hidden = !weights; versions.hidden = !weights;
    renderPreferences(current.preferences);
    const attempts = weights ? current.tried || [] : [];
    tried.hidden = !attempts.length;
    triedList.replaceChildren(...attempts.map(attempt => el('li', {},
      el('span', {}, dateLabel(attempt.at) || 'Recently'), el('small', {}, attempt.reason || ({ stopped: 'Stopped for your work.', failed: 'Did not finish.', discarded: 'Not kept: chats it learned from changed.' })[attempt.outcome] || 'Not kept.'))));
  }
  function renderPreferences(preferences) {
    preferencesBlock.hidden = !preferences?.supported;
    if (preferencesBlock.hidden) return;
    const learnedFrom = preferences.current;
    preferencesLine.textContent = preferences.label + (learnedFrom && preferences.on && dateLabel(learnedFrom.createdAt) ? ' · ' + dateLabel(learnedFrom.createdAt) : '');
    guide.hidden = !learnedFrom;
    guide.textContent = learnedFrom?.text || '';
    preferencesToggle.hidden = !learnedFrom && preferences.on;
    preferencesToggle.textContent = preferences.on ? 'Turn off' : 'Turn on';
    preferencesToggle.setAttribute('aria-label', preferences.on ? 'Turn off learned preferences' : 'Turn on learned preferences');
    preferencesToggle.disabled = busy;
    preferencesBack.hidden = !preferences.previousNumber;
    preferencesBack.textContent = 'Go back to the earlier guide';
    preferencesBack.disabled = busy;
    const last = (preferences.tried || [])[0];
    preferencesTried.hidden = !last?.reason || last.outcome === 'stopped';
    preferencesTried.textContent = last?.reason ? 'Last try not kept: ' + last.reason : '';
  }
  async function act(work, message) {
    if (busy || !modelId) return;
    busy = true; render(); status.textContent = 'Saving…';
    try {
      const answer = await work();
      current = answer?.status || answer || current;
      status.textContent = typeof message === 'function' ? message(current) : message;
      onChanged(current);
    } catch (error) { status.textContent = error.message; }
    finally { busy = false; render(); }
  }
  // Errors reach the offer card (it shows them and lets the person try again).
  async function dismissOffer() {
    if (busy || !modelId) return;
    const id = modelId, mine = stamp;
    busy = true; render();
    try {
      const next = await api.post('/api/models/' + id + '/improvement/offer', { answer: 'not-now' });
      if (mine !== stamp) return;
      current = next;
      status.textContent = offerDismissed;
      onChanged(current);
    } finally { busy = false; render(); }
  }
  function useVersion(number) {
    return act(() => api.post('/api/models/' + modelId + '/versions/' + number + '/use'), next => 'Now using ' + next.current?.label + '.');
  }
  preferencesToggle.addEventListener('click', () => { const on = !current?.preferences?.on;
    act(() => api.patch('/api/models/' + modelId + '/improvement', { preferences: on ? 'on' : 'off' }),
      on ? 'Learned preferences are on for this model’s chats.' : 'Learned preferences are off. Replies no longer use them.'); });
  preferencesBack.addEventListener('click', () => act(() => api.patch('/api/models/' + modelId + '/improvement', { preferencesVersion: current.preferences.previousNumber }),
    'Using the earlier guide again.'));
  improveNow.addEventListener('click', () => act(() => api.post('/api/models/' + modelId + '/improvement/run'),
    'Queued. It runs after your other work on this Mac, at low priority.'));
  pause.addEventListener('click', () => { const paused = !current?.paused;
    act(() => api.patch('/api/models/' + modelId + '/improvement', { paused }), paused ? 'Paused. This model keeps its current version.' : 'Resumed.'); });
  stop.addEventListener('click', () => act(async () => { await api.post('/api/jobs/' + current.job.id + '/cancel'); return api.get('/api/models/' + modelId + '/improvement'); },
    'Stopped. The current version is unchanged.'));
  async function show(model) {
    const mine = ++stamp;
    modelId = model?.id || null; current = null; status.textContent = ''; offerShown = null;
    element.hidden = !modelId || model.kind !== 'chat';
    if (element.hidden) return null;
    line.textContent = 'Checking…'; details.hidden = true; reason.hidden = true; lastRun.hidden = true; offerSlot.hidden = true;
    try {
      const loaded = await api.get('/api/models/' + modelId + '/improvement');
      if (mine !== stamp) return null;
      current = loaded; render();
      return current;
    } catch (error) {
      if (mine !== stamp) return null;
      line.textContent = 'Improvement status unavailable: ' + error.message;
      return null;
    }
  }
  function hide() { stamp++; modelId = null; current = null; element.hidden = true; }
  return { element, show, hide, current: () => current };
}

// ── Notice in a model's chats ───────────────────────────────────────────────
/**
 * What a promoted version learned from, from the counts recorded with it.
 * A notice saved before counts were recorded names the sources that existed
 * then (edits came later); a recorded count of zero is never named.
 */
export function learnedFromText(sources) {
  if (!sources || typeof sources !== 'object') return 'It learned from replies you marked Good, corrected or pinned.';
  const parts = [[sources.edited, 'edited by you'], [sources.good, 'marked Good'], [sources.corrected, 'corrected'], [sources.pinned, 'pinned']]
    .filter(([count]) => Number.isInteger(count) && count > 0).map(([count, label]) => `${count} ${label}`);
  if (!parts.length) return '';
  return 'Replies it learned from: ' + (parts.length === 1 ? parts[0] : parts.slice(0, -1).join(', ') + ' and ' + parts.at(-1)) + '.';
}
export const NOTICE_KEY = 'local-lab-improvement-seen';
const seenList = storage => { try { const value = JSON.parse(storage?.getItem(NOTICE_KEY) || '[]'); return Array.isArray(value) ? value : []; } catch { return []; } };
export const noticeSeen = (modelId, number, storage = globalThis.localStorage) => seenList(storage).includes(modelId + ':' + number);
export function markNoticeSeen(modelId, number, storage = globalThis.localStorage) {
  try { storage?.setItem(NOTICE_KEY, JSON.stringify([...seenList(storage).filter(item => item !== modelId + ':' + number), modelId + ':' + number].slice(-50))); } catch { /* this page only */ }
}

/**
 * "This model improved · v3 · What changed", shown once per version in the
 * model's chats. What changed says what was measured and offers Go back.
 * Returns null when there is nothing to show.
 */
export function improvementNotice(api, model, { storage = globalThis.localStorage, onOpenModel = () => {}, onDone = () => {} } = {}) {
  const notice = model?.improvement?.notice;
  if (!notice || !Number.isInteger(notice.number) || noticeSeen(model.id, notice.number, storage)) return null;
  const what = el('button', { type: 'button', class: 'text-button', 'aria-expanded': 'false' }, 'What changed');
  const dismiss = el('button', { type: 'button', class: 'icon-button', 'aria-label': 'Dismiss' }, '×');
  const body = el('div', { class: 'improvement-notice-body', hidden: true });
  const status = el('span', { role: 'status' });
  const back = notice.previousNumber ? el('button', { type: 'button', class: 'text-button' }, 'Go back to v' + notice.previousNumber) : null;
  const open = el('button', { type: 'button', class: 'text-button' }, 'Model page');
  const measured = notice.method === 'judge' && judged(notice.judge)
    ? `On ${notice.judge.judged} replies it never trained on, a local judge on this Mac preferred v${notice.number} for ${notice.judge.wins} and v${notice.previousNumber} for ${notice.judge.losses}. It passed every fixed check.`
    : Number.isFinite(notice.right) && Number.isFinite(notice.total)
    ? `On checks it never trained on, v${notice.number} got ${notice.right} of ${notice.total} right; v${notice.previousNumber} got ${notice.previousRight}.`
    : `v${notice.number} did better on checks it never trained on.`;
  body.append(el('p', {}, [measured, learnedFromText(notice.sources)].filter(Boolean).join(' ')), el('div', { class: 'improvement-notice-actions' }, back, open, status));
  const element = el('aside', { class: 'chat-improvement-notice', 'aria-label': 'Model update', 'data-version': String(notice.number) },
    el('p', { class: 'improvement-notice-line' }, el('span', {}, 'This model improved · v' + notice.number + ' · '), what, dismiss), body);
  what.addEventListener('click', () => { body.hidden = !body.hidden; what.setAttribute('aria-expanded', String(!body.hidden)); });
  dismiss.addEventListener('click', () => { markNoticeSeen(model.id, notice.number, storage); element.remove(); onDone(); });
  open.addEventListener('click', () => onOpenModel(model));
  back?.addEventListener('click', async () => {
    back.disabled = true; status.textContent = 'Going back…';
    try {
      await api.post('/api/models/' + model.id + '/versions/' + notice.previousNumber + '/use');
      markNoticeSeen(model.id, notice.number, storage);
      element.replaceChildren(el('p', { class: 'improvement-notice-line', role: 'status' }, `Using v${notice.previousNumber} again. v${notice.number} is kept on the model page.`));
      onDone();
    } catch (error) { status.textContent = error.message; back.disabled = false; }
  });
  return element;
}

// ── Settings › Improvement ──────────────────────────────────────────────────
const powerText = source => ({ ac: 'This Mac is on power now.', battery: 'This Mac is on battery now.' })[source] || 'This Mac isn’t reporting its power source.';

/** Settings › Improvement: GET/PATCH /api/improvement/settings. */
export function improvementSettingsPanel(api, { available = () => true } = {}) {
  const make = (id, title, note) => {
    const input = el('input', { type: 'checkbox', role: 'switch', id });
    const small = el('small', {}, note);
    return { input, small, row: el('label', { class: 'memory-switch', for: id }, input, el('span', {}, el('strong', {}, title), small)) };
  };
  const on = make('improvement-on', 'Improve models in the background', 'Schedule improvement for eligible models in this account on this Mac. Learned preferences make a style guide from replies you mark Good. Weight tuning uses Good replies, approved corrections and pins. Runs stop when your work needs the model.');
  const edits = make('improvement-edits', 'Learn from future reply edits', 'Allow weight tuning to use new edits saved while this is on and chat memory is allowed. Older and restored edits stay visible without being used. Turning this off keeps your edits but excludes them from future runs.');
  const power = make('improvement-power', 'Only when on power', '');
  const unknown = make('improvement-power-unknown', 'Also when the power source is unknown', 'Some Macs and setups can’t report it. Off means it waits.');
  const idle = make('improvement-idle', 'Only when this Mac is idle', 'Waits 10 minutes after your last chat or task.');
  const keep = el('select', { id: 'improvement-keep' }, ...[1, 2, 3, 4, 5].map(count => el('option', { value: String(count) }, String(count))));
  const keepNote = el('small', { class: 'muted' });
  const keepRow = el('div', { class: 'settings-row' }, el('label', { for: keep.id }, el('strong', {}, 'Earlier versions to keep per model')), keep, keepNote);
  const status = el('p', { class: 'settings-note', role: 'status' });
  const unavailable = el('p', { class: 'settings-note', hidden: true }, 'Connect your Mac to change improvement settings.');
  const fields = el('div', { class: 'improvement-settings-fields' }, on.row, edits.row, power.row, unknown.row, idle.row, keepRow);
  const stateSlot = el('div', { class: 'improvement-settings-state', hidden: true });
  const element = el('div', { class: 'improvement-settings' }, unavailable, stateSlot, fields, status);
  let settings = null, busy = false, loading = false, loadError = null;
  function render() {
    const ready = Boolean(settings) && available();
    // Loading shows a skeleton and a failed load its error with Try again.
    unavailable.hidden = ready || (available() && (loading || Boolean(loadError))); fields.hidden = !ready;
    stateSlot.hidden = ready || !available() || !(loading || loadError);
    if (!ready) return;
    on.input.checked = settings.scheduleEnabled === true;
    edits.row.hidden = typeof settings.includeEdits !== 'boolean' || !settings.scheduleEnabled;
    edits.input.checked = settings.includeEdits === true;
    power.input.checked = settings.onlyOnPower;
    power.small.textContent = powerText(settings.power);
    unknown.input.checked = settings.runWhenPowerUnknown;
    unknown.row.hidden = !settings.onlyOnPower;
    idle.input.checked = settings.onlyWhenIdle;
    keep.value = String(settings.keepVersions);
    keepNote.textContent = settings.earlierVersions
      ? `${plural(settings.earlierVersions, 'earlier version')} on this Mac` + (settings.earlierBytes > 0 ? ' · ' + formatBytes(settings.earlierBytes) : '') + '. Older ones are removed to save space; the original is always kept.'
      : 'Older ones are removed to save space; the original is always kept.';
    for (const input of [on.input, edits.input, power.input, unknown.input, idle.input, keep]) input.disabled = busy;
  }
  async function change(changes, message) {
    if (busy) return;
    busy = true; render(); status.textContent = 'Saving…';
    try { settings = await api.patch('/api/improvement/settings', changes); status.textContent = message; }
    catch (error) { status.textContent = error.message; }
    finally { busy = false; render(); }
  }
  on.input.addEventListener('change', () => change({ scheduleEnabled: on.input.checked }, on.input.checked ? 'Background improvement is on for this account on this Mac.' : 'Background improvement is off. Scheduled runs were stopped.'));
  edits.input.addEventListener('change', () => change({ includeEdits: edits.input.checked }, edits.input.checked
    ? 'Eligible edits saved from now on can be used in weight tuning.' : 'Edits stay visible and won’t be used in future weight tuning.'));
  power.input.addEventListener('change', () => change({ onlyOnPower: power.input.checked }, 'Saved.'));
  unknown.input.addEventListener('change', () => change({ runWhenPowerUnknown: unknown.input.checked }, 'Saved.'));
  idle.input.addEventListener('change', () => change({ onlyWhenIdle: idle.input.checked }, 'Saved.'));
  keep.addEventListener('change', () => change({ keepVersions: Number(keep.value) }, 'Saved. Extra versions are removed after the next improvement.'));
  async function load() {
    if (!available()) { settings = null; loadError = null; render(); return null; }
    if (!settings) { loading = true; loadError = null; stateSlot.replaceChildren(loadingState({ label: 'Loading improvement settings…', lines: 4 })); render(); }
    try { settings = await api.get('/api/improvement/settings'); status.textContent = ''; loadError = null; stateSlot.replaceChildren(); }
    catch (error) {
      settings = null; loadError = error;
      stateSlot.replaceChildren(errorState({ title: 'Improvement settings couldn’t be loaded', error, onRetry: () => load(), headingLevel: 4 }));
    }
    finally { loading = false; }
    render();
    return settings;
  }
  render();
  return { element, load };
}
