import { element as el } from './dashboard.js';
import { queueSummary } from './activity-state.js';

const stateLabel = status => ({running:'Running', queued:'Waiting'})[status] || status;

/**
 * The sidebar's Mac status chip: connection state plus the device queue.
 * Unpaired, it opens pairing. Paired, it toggles a small popover with the
 * live queue and links to the full activity log and This Mac settings.
 */
export function macStatus({ chip, badge, jobs, popover, onConnect, onActivity, onSettings, onOpen = () => {}, onReview = () => {}, onStop = null }) {
  // reachable: false while the paired companion stops answering (offline).
  let connected = false, reachable = true, machine = '', summary = queueSummary({}), signature = '';
  const title = el('h2', {id:'mac-popover-title'}, 'On this Mac');
  const chipName = el('p', {class:'mac-popover-machine'});
  const status = el('p', {class:'mac-popover-summary', role:'status', 'aria-live':'polite'});
  const queue = el('ul', {class:'mac-queue', 'aria-label':'Device queue'});
  const activity = el('button', {type:'button', class:'secondary', onClick:() => { close(); onActivity(); }}, 'Full activity log');
  const settings = el('button', {type:'button', class:'text-button', onClick:() => { close(); onSettings(); }}, 'Mac settings');
  // Unsaved models left idle for a week: a reminder with Review, never a deletion.
  const reminderText = el('span', {});
  const review = el('button', {type:'button', class:'text-button', onClick:() => { close(); onReview(); }}, 'Review');
  const reminder = el('p', {class:'mac-reminder', hidden:true}, reminderText, review);
  popover.replaceChildren(el('div', {class:'mac-popover-head'}, title, chipName), status, queue, reminder, el('div', {class:'mac-popover-actions'}, activity, settings));
  const isOpen = () => !popover.hidden;
  // The popover lives outside the sidebar (whose overflow and backdrop filter
  // would clip it) and is placed in fixed coordinates above the chip.
  function place() {
    const view = globalThis.window;
    const rect = typeof chip.getBoundingClientRect === 'function' ? chip.getBoundingClientRect() : null;
    if (!rect || !Number.isFinite(view?.innerWidth) || !Number.isFinite(view?.innerHeight)) return;
    const width = Math.min(320, view.innerWidth - 16);
    popover.style.width = width + 'px';
    popover.style.left = Math.max(8, Math.min(rect.left, view.innerWidth - width - 8)) + 'px';
    popover.style.bottom = Math.max(8, view.innerHeight - rect.top + 8) + 'px';
  }
  function open() { popover.hidden = false; place(); chip.setAttribute('aria-expanded', 'true'); activity.focus(); onOpen(); }
  globalThis.window?.addEventListener?.('resize', () => { if (isOpen()) place(); });
  function close({ focus = false } = {}) {
    if (!isOpen()) return;
    popover.hidden = true; chip.setAttribute('aria-expanded', 'false');
    if (focus) chip.focus();
  }
  chip.addEventListener('click', () => {
    if (!connected) { close(); onConnect(); return; }
    if (isOpen()) close(); else open();
  });
  // Escape closes only the popover, never the phone slide-over around it.
  popover.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close({ focus: true }); } });
  // Tabbing or clicking out of the popover closes it.
  popover.addEventListener('focusout', event => {
    const next = event.relatedTarget;
    if (isOpen() && next && !popover.contains(next) && !chip.contains(next)) close();
  });
  document.addEventListener('click', event => {
    if (isOpen() && !popover.contains(event.target) && !chip.contains(event.target)) close();
  });
  function render() {
    const offline = connected && !reachable;
    const label = connected && !offline ? summary.label : '';
    badge.textContent = offline ? 'Mac not responding' : connected ? 'On this Mac' : 'Connect your Mac';
    chip.classList.toggle('connected', connected && !offline);
    chip.dataset.state = offline ? 'offline' : connected ? 'online' : 'unpaired';
    chip.dataset.busy = String(connected && summary.running + summary.queued > 0);
    jobs.hidden = !connected || !(label || machine || offline);
    jobs.textContent = offline ? 'Retry from the banner' : label || machine;
    chip.setAttribute('aria-label', offline ? 'Your Mac is not responding. Show details' : connected ? 'On this Mac' + (label ? ' · ' + label : ' · nothing running') + '. Show device queue' : 'Connect your Mac');
    chip.setAttribute('aria-haspopup', connected ? 'dialog' : 'false');
    chipName.textContent = machine || 'Your Mac';
    // Only background work: the row below names it, so the summary says what that means for you.
    status.textContent = !connected ? 'Not connected' : offline ? 'Not responding. Running jobs may still finish on your Mac.' : summary.backgroundOnly ? 'Nothing of yours is running. Background work stops when you need this Mac.' : (label || 'Nothing running');
    const next = JSON.stringify([connected, offline, summary.jobs, summary.more]);
    if (next === signature) return;
    signature = next;
    queue.replaceChildren(...summary.jobs.map(job => job.background
      // One row: what is improving, its stage, Low priority and Stop.
      ? el('li', {'data-state':job.status, 'data-background':'true'},
        el('span', {class:'mac-queue-text'}, el('span', {class:'mac-queue-label'}, job.title), job.stage ? el('small', {class:'mac-queue-stage'}, job.stage) : null),
        el('span', {class:'mac-queue-meta'}, el('span', {class:'state-pill', 'data-state':'background'}, 'Low priority'), onStop ? stopButton(job) : null))
      : el('li', {'data-state':job.status},
        el('span', {class:'mac-queue-label'}, job.label),
        el('span', {class:'state-pill', 'data-state':job.status}, stateLabel(job.status)))));
    if (summary.more) queue.append(el('li', {class:'mac-queue-more'}, `${summary.more} more in the full log`));
    queue.hidden = !summary.jobs.length;
  }
  // Background improvement can always be stopped from here; your work never waits for it.
  function stopButton(job) {
    const button = el('button', {type:'button', class:'secondary mac-queue-stop', 'aria-label':'Stop: ' + job.title}, 'Stop');
    button.addEventListener('click', async () => {
      button.disabled = true; status.textContent = 'Stopping background improvement…';
      try { await onStop(job.id); status.textContent = 'Stopped. The model keeps its current version.'; }
      catch (error) { status.textContent = error.message; button.disabled = false; }
    });
    return button;
  }
  function update({ connected: next = connected, machine: chipLabel = machine, state, reachable: online = reachable } = {}) {
    connected = Boolean(next); machine = chipLabel || ''; reachable = online !== false;
    if (state !== undefined) summary = queueSummary(state || {});
    // reachable is kept while unpaired: the first failed poll can arrive before
    // the chip hears it is connected. render() only shows offline when connected.
    if (!connected) { summary = queueSummary({}); reminder.hidden = true; close(); }
    render();
  }
  /** @param {{count:number, bytes:string}|null} next */
  function setReminder(next) {
    const count = next?.count > 0 ? next.count : 0;
    reminder.hidden = !count || !connected;
    if (!count) return;
    reminderText.textContent = (count === 1 ? '1 unsaved model is using ' : `${count} unsaved models are using `) + next.bytes + ': ';
    review.setAttribute('aria-label', 'Review unsaved models');
  }
  render();
  return { update, open, close, isOpen, setReminder, summary: () => summary };
}
