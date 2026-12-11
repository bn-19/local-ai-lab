// The chat's context panel (redesign phase 5), in the This chat drawer:
// pinned facts with Remove and a field to pin a typed fact, the rolling
// summaries of earlier turns, and the passages recalled for the latest reply.
// Every text here is chat data: textContent only, through element().
import { element as el } from './dashboard.js';

export const PIN_CHARS = 500;
export const MAX_PINS = 20;
const list = value => Array.isArray(value) ? value : [];

const wordChar = ch => /[\p{L}\p{N}_'’-]/u.test(ch || '');
/**
 * A recalled passage as readable text: widened to whole words (never "Where
 * sh"), with an ellipsis where it starts or ends inside a sentence.
 * range: [start, length] into text.
 */
export function excerptText(text, range) {
  const source = String(text ?? '');
  let start = Math.max(0, Math.min(source.length, Number(range?.[0]) || 0));
  let end = Math.max(start, Math.min(source.length, start + (Number(range?.[1]) || 0)));
  for (let steps = 0; start > 0 && wordChar(source[start - 1]) && wordChar(source[start]) && steps < 40; steps++) start--;
  for (let steps = 0; end < source.length && wordChar(source[end - 1]) && wordChar(source[end]) && steps < 40; steps++) end++;
  const body = source.slice(start, end).trim();
  if (!body) return '';
  const before = source.slice(0, start).trimEnd(), after = source.slice(end).trim();
  const lead = before && !/[.!?:;\n]$/.test(before) ? '…' : '';
  const tail = after && !/^[.!?]+$/.test(after) && !/[.!?]$/.test(body) ? '…' : '';
  return lead + body + tail;
}
/** "Messages 1–5" for a summary's range (older records counted from 0). */
export function summaryRangeLabel(item) {
  const shift = Number(item?.from) < 1 ? 1 : 0;
  const from = Number(item?.from) + shift, to = Number(item?.to) + shift;
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 'Earlier messages';
  return from === to ? 'Message ' + from : `Messages ${from}–${to}`;
}

let panelSeq = 0;
export function chatContextPanel(api, { onPinsChanged = () => {} } = {}) {
  const uid = 'chat-context-' + (++panelSeq);
  const heading = el('h3', { id: uid + '-title', tabindex: '-1' }, 'Context');
  const pinsTitle = el('h4', { id: uid + '-pins' }, 'Pinned');
  const pinsNote = el('p', { class: 'muted' }, 'Kept in every reply in this chat, as quoted facts. Up to 20 pins of 500 characters.');
  const pins = el('ul', { class: 'context-pins', role: 'list', 'aria-labelledby': pinsTitle.id });
  const noPins = el('p', { class: 'muted context-empty' }, 'Nothing pinned. Use Pin under a message, or add a fact below.');
  const field = el('input', { type: 'text', id: uid + '-fact', maxlength: PIN_CHARS, autocomplete: 'off', placeholder: 'A fact every reply should keep, such as the budget' });
  // A group, not a form: the composer's form stays the chat's only form.
  const add = el('button', { type: 'button', class: 'secondary' }, 'Pin');
  const form = el('div', { class: 'context-pin-form', role: 'group', 'aria-label': 'Pin a fact' }, el('label', { for: field.id, class: 'sr-only' }, 'Fact to pin'), field, add);
  const summariesTitle = el('h4', { id: uid + '-summaries' }, 'Earlier in this chat');
  const summariesNote = el('p', { class: 'muted' }, 'Summaries written on this Mac by this chat’s model when earlier turns no longer fit. Used instead of those turns.');
  const summaries = el('ul', { class: 'context-summaries', role: 'list', 'aria-labelledby': summariesTitle.id });
  const recalledTitle = el('h4', { id: uid + '-recalled' }, 'Recalled passages');
  const recalledNote = el('p', { class: 'muted' }, 'Used for the last reply.');
  const recalled = el('div', { class: 'context-recalled', role: 'group', 'aria-labelledby': recalledTitle.id });
  const status = el('p', { class: 'muted context-status', role: 'status' });
  const summarySection = el('section', { class: 'context-section', 'aria-labelledby': summariesTitle.id }, summariesTitle, summariesNote, summaries);
  const recalledSection = el('section', { class: 'context-section', 'aria-labelledby': recalledTitle.id }, recalledTitle, recalledNote, recalled);
  const element = el('section', { class: 'chat-context-panel', 'aria-labelledby': heading.id, hidden: true }, heading,
    el('section', { class: 'context-section', 'aria-labelledby': pinsTitle.id }, pinsTitle, pinsNote, pins, noPins, form),
    summarySection, recalledSection, status);
  let task = null, busy = false;

  function render() {
    const saved = list(task?.pins);
    pins.replaceChildren(...saved.map(pin => {
      const remove = el('button', { type: 'button', class: 'text-button', 'aria-label': 'Remove pin: ' + pin.text.slice(0, 60) }, 'Remove');
      remove.disabled = busy;
      remove.addEventListener('click', () => removePin(pin));
      return el('li', { class: 'context-pin', 'data-pin-id': pin.id }, el('p', {}, pin.text),
        el('small', { class: 'muted' }, pin.source === 'user' ? 'Added by you' : pin.source?.role === 'assistant' ? 'From a reply' : 'From your message'), remove);
    }));
    noPins.hidden = saved.length > 0;
    field.disabled = add.disabled = busy || saved.length >= MAX_PINS;
    const ranges = list(task?.summaries);
    summaries.replaceChildren(...ranges.map(item => el('li', {},
      el('strong', {}, summaryRangeLabel(item)), el('p', {}, item.text))));
    summarySection.hidden = !ranges.length;
    const window = list(task?.turns).at(-1)?.answer?.contextWindow;
    const parts = [];
    for (const ref of list(window?.sources)) {
      const turn = list(task?.turns).find(item => item.id === ref.turnId);
      if (!turn) continue;
      for (const [label, text, range] of [['You', turn.request, ref.request], ['Local Lab', turn.answer?.text, ref.response]])
        if (typeof text === 'string' && range?.[1]) parts.push(el('strong', {}, label), el('p', { class: 'context-excerpt' }, excerptText(text, range)));
    }
    recalled.replaceChildren(...parts);
    recalledSection.hidden = !parts.length;
  }
  async function change(work, done) {
    if (busy || !task) return null;
    busy = true; render();
    try {
      const result = await work();
      if (Array.isArray(result?.pins)) { task = { ...task, pins: result.pins }; local = { id: task.id, pins: result.pins, at: Date.now() }; }
      status.textContent = done;
      onPinsChanged(task);
      return result;
    } catch (error) { status.textContent = error.message; return null; }
    finally { busy = false; render(); }
  }
  async function removePin(pin) {
    const index = list(task?.pins).findIndex(item => item.id === pin.id);
    const done = await change(() => api.delete(`/api/conversations/${task.id}/pins/${pin.id}`), 'Removed the pin.');
    if (!done) return;
    const next = pins.children[Math.min(index, pins.children.length - 1)]?.querySelector('button');
    (next || field).focus();
  }
  field.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void pinTyped(); } });
  add.addEventListener('click', () => { void pinTyped(); });
  async function pinTyped() {
    const text = field.value.trim();
    if (!text) { status.textContent = 'Write a fact to pin.'; field.focus(); return; }
    const done = await change(() => api.post(`/api/conversations/${task.id}/pins`, { text }), 'Pinned. Every reply in this chat keeps it.');
    if (done) { field.value = ''; field.focus(); }
  }
  /** Pin text from a message. source: {turnId, role}. Returns the status text. */
  async function pin(text, source) {
    const value = String(text || '').trim();
    if (!value) return 'Nothing to pin.';
    if (value.length > PIN_CHARS) return 'A pin can be up to 500 characters. Select a shorter part, then choose Pin.';
    const done = await change(() => api.post(`/api/conversations/${task.id}/pins`, { text: value, ...source }), 'Pinned.');
    return done ? 'Pinned to this chat.' : status.textContent;
  }
  let shown = '';
  // The pins this window just changed, kept only until the companion's
  // snapshot catches up (a few seconds): after that the companion's record
  // wins, so pins removed in another window never come back here.
  let local = null;
  const LOCAL_MS = 4000;
  function update(record, { available = true, now = Date.now() } = {}) {
    const same = task?.id === record?.id;
    const serverPins = list(record?.pins);
    if (local && (local.id !== record?.id || JSON.stringify(serverPins) === JSON.stringify(local.pins) || now - local.at > LOCAL_MS)) local = null;
    task = record && local ? { ...record, pins: local.pins } : record;
    if (!same) status.textContent = '';
    element.hidden = !available || !record || !['general', 'email'].includes(record.recipeKind);
    // Re-render only on a change, so focus stays on a Remove button or the field.
    const signature = JSON.stringify([task?.id, element.hidden, task?.pins, task?.summaries, list(task?.turns).at(-1)?.id]);
    if (signature !== shown || !same) { shown = signature; render(); }
  }
  return { element, heading, update, pin, pins: () => list(task?.pins) };
}
