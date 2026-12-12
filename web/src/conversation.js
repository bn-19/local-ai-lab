import { canNameChat } from './named-chat.js';
import {personalProfiles} from './personal-profiles.js';
import { element as el } from './dashboard.js';
import { chatFactCheck, conversationKind } from './task-routing.js';
import { chatFileAccept, attachmentProblem, chatFileKind } from './chat-attachments.js';
import { chatSettings } from './chat-settings.js';
import { taskExamples } from './task-examples.js';
import { modelCheckPanel } from './model-checks.js';
import { shareResponseAction } from './share-response.js';
import { salesResultCard } from './result-card.js';
import { chatContextPanel, excerptText } from './chat-context.js';
import { forgottenChip, memoryChip } from './memory.js';
// Conversation (redesign phase 2): a docked composer, bubbles for the person's
// messages, plain replies with an action row, a header with the model pill and
// a ••• menu, and inline cards for model setup and public lookups. Every
// approval is an explicit click on its card; Enter and Send never approve.

const titles = new Map([
  ['general', 'Local conversation'], ['email', 'Email replies'], ['image', 'Pictures'],
  ['trip', 'Trip itinerary'], ['research', 'Online research'],
]);
export function conversationTitle(kind) {
  return kind == null ? 'CSV conversation' : titles.get(kind) ?? 'Conversation';
}

function progressLabel(job) {
  const stage = (job.stage || job.status).trim();
  if (/^(?:queued|queued locally)$/i.test(stage)) return 'Waiting for this Mac…';
  if (stage.startsWith('Preparing ') && / · \d+ of \d+ MB$/.test(stage))
    return 'Downloading local model · ' + stage.match(/\d+ of \d+ MB$/)[0];
  if (stage === 'Responding on this Mac') return 'Thinking…';
  if (stage === 'Understanding the task and configuring the local model') return 'Getting the model ready…';
  const evaluation = /^Evaluating (?:the )?(unchanged base model|trained candidate)/i.exec(stage);
  if (evaluation) {
    const model = evaluation[1] === 'trained candidate' ? 'tuned' : 'original';
    const count = stage.match(/\d+\/\d+$/)?.[0];
    return `Testing the ${model} model` + (count ? ' · ' + count : '…');
  }
  if (
    /^(?:iter\s+train_loss|train\s+█|Adapting weights|Training task-specific adapter)/i.test(stage)
  )
    return 'Tuning the local model…';
  return stage;
}

function pictureView(api, taskId, turn) {
  const frame = el('figure', { class: 'chat-picture' }),
    status = el('span', { role: 'status' }, 'Loading picture…');
  frame.append(status);
  const load = async () => {
    try {
      const { preview } = await api.get('/api/conversations/' + taskId + '/images/' + turn.id);
      if (typeof preview !== 'string' || !preview.startsWith('data:image/png;base64,'))
        throw Error('Invalid picture');
      const image = el('img', {
        src: preview,
        alt: turn.answer.prompt,
        width: turn.answer.width,
        height: turn.answer.height,
      });
      frame.replaceChildren(image);
    } catch {
      const retry = el('button', { type: 'button', class: 'secondary' }, 'Load picture again');
      retry.addEventListener('click', () => {
        frame.replaceChildren(status);
        void load();
      });
      frame.replaceChildren(retry);
    }
  };
  void load();
  return frame;
}

function tripLink(label, href) {
  const url = URL.canParse(href) ? new URL(href) : null;
  if (url?.protocol !== 'https:' || url.username || url.password || url.port)
    return el('span', {}, label);
  return el('a', { href: url.href, target: '_blank', rel: 'noopener noreferrer' }, label);
}
function tripView(answer) {
  const block = el('div', { class: 'trip-answer' });
  if (answer.kind !== 'itinerary') {
    block.append(el('p', {}, answer.text));
    return block;
  }
  if (answer.note) block.append(el('p', {}, answer.note));
  for (const day of answer.days) {
    const section = el(
      'section',
      { class: 'trip-day' },
      el(
        'h3',
        {},
        (day.date
          ? new Date(day.date).toLocaleDateString('en-US', {
              weekday: 'long',
              month: 'short',
              day: 'numeric',
              timeZone: 'UTC',
            })
          : 'Day ' + day.day) +
          ' · ' +
          day.area,
      ),
    );
    const list = el('ol', {});
    for (const stop of day.stops) {
      const item = el('li', {}, el('strong', {}, stop.name), el('p', {}, stop.activity));
      if (stop.slot) {
        item.prepend(el('small', { class: 'muted' }, stop.slot + ' · ' + stop.address));
        item.append(el('p', { class: 'muted' }, stop.hoursLabel));
      }
      if (URL.canParse(stop.url) && new URL(stop.url).protocol === 'https:')
        item.append(
          el(
            'a',
            {
              href: stop.url,
              target: '_blank',
              rel: 'noopener noreferrer',
              'aria-label': stop.name + ' visitor information',
            },
            'Visitor information ↗',
          ),
        );
      if (stop.hoursURL && stop.hoursURL !== stop.url)
        item.append(' · ', tripLink('Hours & admission ↗', stop.hoursURL));
      list.append(item);
    }
    section.append(list, el('p', { class: 'muted' }, day.access));
    if (day.mapURL) section.append(tripLink('Walking directions ↗', day.mapURL));
    block.append(section);
  }
  if (answer.guideSource) {
    const sources = el(
      'details',
      { class: 'research-citation' },
      el('summary', {}, 'Sources · checked ' + answer.guideChecked),
    );
    if (answer.transit)
      sources.append(el('p', {}, tripLink(answer.transit.name, answer.transit.url)));
    const revisions = new Set([
      answer.guideSource,
      ...answer.days.flatMap((d) => d.stops.map((s) => s.wikiURL)),
    ]);
    for (const [index, href] of [...revisions].entries())
      sources.append(
        el(
          'p',
          {},
          tripLink(
            (index ? 'District guide ' + index : answer.city + ' guide') +
              ' · Wikivoyage contributors · CC BY-SA 4.0',
            href,
          ),
        ),
      );
    sources.append(
      el(
        'p',
        {},
        tripLink('© OpenStreetMap contributors', 'https://www.openstreetmap.org/copyright'),
        ' · ',
        tripLink('Fix the map', 'https://www.openstreetmap.org/fixthemap'),
      ),
    );
    block.append(sources);
    return block;
  }
  block.append(
    el(
      'small',
      { class: 'muted' },
      'Washington, DC guide · ' + answer.guideChecked + ' · Hours and availability can change.',
    ),
  );
  return block;
}
function researchView(answer) {
  const block = el('div', { class: 'research-answer' });
  if (!answer.claims.length) block.append(el('p', {}, answer.text));
  for (const claim of answer.claims) {
    const source = answer.sources[claim.source - 1];
    if (!source) continue;
    const citation = el(
      'details',
      { class: 'research-citation' },
      el('summary', {}, source.publisher + ' · ' + source.title),
      el('blockquote', {}, claim.quote),
    );
    const url = URL.canParse(source.url) ? new URL(source.url) : null;
    if (source.publisher === 'Wikipedia')
      citation.append(el('small', { class: 'muted' }, 'Wikipedia contributors · CC BY-SA 4.0'));
    if (
      url?.protocol === 'https:' &&
      ['en.wikipedia.org', 'www.nasa.gov'].includes(url.hostname) &&
      !url.port &&
      !url.username &&
      !url.password
    ) {
      citation.append(
        el(
          'p',
          { class: 'muted' },
          [
            source.published
              ? 'Published ' + new Date(source.published).toLocaleDateString()
              : null,
            'Read ' + new Date(source.accessed).toLocaleDateString(),
          ]
            .filter(Boolean)
            .join(' · '),
        ),
        el('a', { href: url.href, target: '_blank', rel: 'noopener noreferrer' }, url.href),
      );
      const copy = el('button', { type: 'button', class: 'text-button' }, 'Copy source link');
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(url.href);
          copy.textContent = 'Copied';
        } catch {
          copy.textContent = 'Select the link to copy it';
        }
      });
      citation.append(copy);
    }
    if (claim.inferredDate)
      block.append(el('strong', { class: 'chat-answer' }, claim.inferredDate));
    block.append(el('p', { class: 'chat-answer' }, claim.text), citation);
  }
  if (!answer.claims.length && answer.sources.length) {
    const read = el(
      'details',
      { class: 'research-citation' },
      el('summary', {}, 'Pages read · ' + answer.sources.length),
    );
    for (const page of answer.sources)
      read.append(el('p', {}, page.publisher + ' · ' + page.title));
    block.append(read);
  }
  if (answer.unavailable?.length)
    block.append(
      el(
        'p',
        { class: 'muted' },
        'Unavailable during this search · ' + answer.unavailable.join(', '),
      ),
    );
  return block;
}
const SVG = 'http://www.w3.org/2000/svg';
function icon(paths, { fill = false } = {}) {
  const node = document.createElementNS(SVG, 'svg');
  for (const [key, value] of Object.entries({ viewBox:'0 0 20 20', 'aria-hidden':'true', class:'chat-icon',
    fill: fill ? 'currentColor' : 'none', stroke: fill ? 'none' : 'currentColor', 'stroke-width':'1.5', 'stroke-linecap':'round', 'stroke-linejoin':'round' }))
    node.setAttribute(key, value);
  for (const d of paths) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    node.append(path);
  }
  return node;
}
const chatIcons = {
  pin: () => icon(['M8 3.5h4l-.6 4.2 2.6 2.3v1H6v-1l2.6-2.3z', 'M10 11v5.5']),
  copy: () => icon(['M7 6.5V4.8c0-.7.6-1.3 1.3-1.3h6.4c.7 0 1.3.6 1.3 1.3v6.4c0 .7-.6 1.3-1.3 1.3H13', 'M4 8.8c0-.7.6-1.3 1.3-1.3h6.4c.7 0 1.3.6 1.3 1.3v6.4c0 .7-.6 1.3-1.3 1.3H5.3c-.7 0-1.3-.6-1.3-1.3z']),
  good: () => icon(['M6.5 16.5h-2a1 1 0 0 1-1-1V9.5a1 1 0 0 1 1-1h2', 'M6.5 8.5 9.4 3.6c.3-.5 1-.7 1.5-.3.6.4.8 1.1.6 1.7L10.8 7.5h4.4c.9 0 1.6.9 1.4 1.8l-1.2 5.8c-.2.8-.8 1.4-1.6 1.4H6.5z']),
  needsWork: () => icon(['M6.5 3.5h-2a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2', 'M6.5 11.5l2.9 4.9c.3.5 1 .7 1.5.3.6-.4.8-1.1.6-1.7l-.7-2.5h4.4c.9 0 1.6-.9 1.4-1.8l-1.2-5.8c-.2-.8-.8-1.4-1.6-1.4H6.5z']),
  plus: () => icon(['M10 4.5v11M4.5 10h11']),
  send: () => icon(['M10 15.5v-11M5.5 9 10 4.5 14.5 9']),
  more: () => icon(['M5 8.7a1.3 1.3 0 1 1 0 2.6a1.3 1.3 0 1 1 0-2.6z', 'M10 8.7a1.3 1.3 0 1 1 0 2.6a1.3 1.3 0 1 1 0-2.6z', 'M15 8.7a1.3 1.3 0 1 1 0 2.6a1.3 1.3 0 1 1 0-2.6z'], { fill: true }),
  close: () => icon(['M5.5 5.5l9 9M14.5 5.5l-9 9']),
  check: () => icon(['M4.5 10.5l3.5 3.5 7.5-8']),
  edit: () => icon(['M12.8 4.2l3 3-8.3 8.3-3.6.6.6-3.6z', 'M11.2 5.8l3 3']),
  file: () => icon(['M11.5 3.5H6.3c-.7 0-1.3.6-1.3 1.3v10.4c0 .7.6 1.3 1.3 1.3h7.4c.7 0 1.3-.6 1.3-1.3V7z', 'M11.5 3.5V7H15', 'M7.5 10.5h5M7.5 13h3.5']),
};
// A repeatable reporting job: the request explicitly asks for something to
// run again (on every new export or file, as weekly or monthly runs, reusable,
// automated, or "save this as"). Ordinary questions about periods ("sales
// each quarter", "create a report of the top products") get one answer now.
export const REPEATABLE_REPORT = new RegExp([
  String.raw`\b(?:every|each)\s+(?:new\s+|future\s+|next\s+)?(?:export|file|csv|upload|spreadsheet|download)s?\b`,
  String.raw`\b(?:every|each)\s+time\s+(?:i|we|a|there)\b`,
  String.raw`\bwhenever\s+(?:i|we|a|there)\b`,
  String.raw`\b(?:weekly|monthly|daily|quarterly)\s+runs?\b`,
  String.raw`\brun\s+(?:it\s+|this\s+|that\s+)?(?:again\s+)?(?:every|each)\s+(?:week|month|day|quarter|time|export|file)\b`,
  String.raw`\b(?:reusable|repeatable|automate[sd]?|automating)\b`,
  String.raw`\bsave\s+(?:this|it|that)\s+as\b`,
  String.raw`\bre-?run\b`,
].join('|'), 'i');
// The companion's CSV upload limit (server.mjs: 500 MB).
export const CSV_LIMIT_BYTES = 500 * 1024 * 1024;
// The line under the edit box. It promises learning only where the
// companion can use the edit: private chats and messages, personal-profile
// chats and chats that ever had an attached file are never used, and the
// chat's memory must be on and the account's background improvement must
// include edited replies.
export function editHint(record, turn) {
  const never = record?.useModelMemory === false || Boolean(record?.personalProfile) || record?.attachmentHistory === true ||
    (Array.isArray(record?.turns) && record.turns.some(item => Boolean(item?.attachment))) ||
    turn?.privateTurn === true || turn?.action === 'fresh' || turn?.feedback?.excludedFromTuning === true;
  return never ? 'Saved on this Mac. This reply is never used to improve a model.'
    : 'Saved on this Mac. Your version can be used for weight tuning only if learning from future reply edits is on and this chat can use memory when you save it.';
}
const ATTACH_NOTE = 'Processed on this Mac · Excluded from training';
// The file a message was sent with, on that message. Text only (safe rendering).
function attachmentChip(item) {
  if (!item || typeof item.name !== 'string') return null;
  const size = fileSize(item.bytes);
  const scope = item.scope === 'passages'
    ? 'Too long to read whole: ' + item.excerpts + (item.excerpts === 1 ? ' excerpt' : ' excerpts') + ' used'
    : '';
  return el('p', { class: 'chat-attachment', title: ATTACH_NOTE },
    el('span', { 'aria-hidden': 'true' }, chatIcons.file()), el('span', {}, item.name),
    size || scope ? el('small', {}, [size, scope].filter(Boolean).join(' · ')) : null);
}
const fileSize = bytes => !Number.isFinite(bytes) ? '' : bytes >= 1e6 ? (Math.round(bytes / 1e5) / 10) + ' MB' : bytes >= 1e3 ? Math.round(bytes / 1e3) + ' KB' : bytes + ' bytes';
const shortModel = id => String(id || '').split('/').filter(Boolean).pop() || '';
const runtimeLabel = runtime => ({ mlx:'MLX on this Mac', ollama:'Ollama on this Mac' })[runtime] || 'On this Mac';
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sizeLine = gb => (Number.isFinite(gb) && gb > 0 ? `${gb < 0.1 ? gb.toFixed(2) : gb.toFixed(1)} GB download` : 'Additional model files to download') + ' · runs on this Mac';

/** Clipboard with a fallback for pages without the async clipboard. */
export async function copyToClipboard(text, doc = globalThis.document) {
  try { await globalThis.navigator.clipboard.writeText(text); return true; } catch { /* try the fallback */ }
  try {
    const area = doc.createElement('textarea');
    area.value = text; area.setAttribute('readonly', ''); area.className = 'sr-only';
    doc.body.append(area); area.select?.();
    const copied = typeof doc.execCommand === 'function' && doc.execCommand('copy');
    area.remove();
    return Boolean(copied);
  } catch { return false; }
}

// A button-anchored popup: a menu (arrow keys between items) or a small
// dialog. Escape closes only the popup and returns focus to its button;
// clicking or tabbing elsewhere closes it.
function popup(button, panel, { menu = false } = {}) {
  const items = () => [...panel.querySelectorAll('[role^=menuitem]')].filter(node => !node.hidden && !node.disabled);
  const isOpen = () => !panel.hidden;
  function open() {
    // A menu with nothing to offer stays closed.
    if (menu && !items().length) return;
    panel.hidden = false; button.setAttribute('aria-expanded', 'true');
    (menu ? items()[0] : panel.querySelector('button:not([hidden]), input'))?.focus?.();
  }
  function close({ focus = false } = {}) {
    if (!isOpen()) return;
    panel.hidden = true; button.setAttribute('aria-expanded', 'false');
    if (focus) button.focus();
  }
  button.addEventListener('click', () => { if (isOpen()) close(); else open(); });
  // Escape works from the opening button too, without closing anything around it.
  button.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !isOpen()) return;
    event.preventDefault(); event.stopPropagation(); close({ focus: true });
  });
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close({ focus: true }); return; }
    if (!menu) return;
    const list = items(), index = list.indexOf(document.activeElement);
    const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: list.length - 1 }[event.key];
    if (next === undefined || !list.length) return;
    event.preventDefault();
    list[(next + list.length) % list.length].focus();
  });
  panel.addEventListener('focusout', event => {
    const next = event.relatedTarget;
    if (isOpen() && next && !panel.contains(next) && !button.contains(next)) close();
  });
  document.addEventListener('click', event => {
    if (isOpen() && !panel.contains(event.target) && !button.contains(event.target)) close();
  });
  return { open, close, isOpen };
}

export function conversationWorkspace(
  api,
  {
    // A monthly question with a CSV: returns the review card's element (the
    // CSV trends engine) to show inline, or nothing for the older contract.
    onMonthlyReport,
    // Make this a reusable model: returns the tool-build card for a CSV and a
    // repeatable reporting request (features.reusableTools).
    onReusableModel = null,
    canBuildTools = () => false,
    // A card in the chat that must not be dropped yet: called with the card's
    // kind ('monthly' for the monthly review, 'tool' for a tool build).
    flowLocked = () => false,
    // A parked card was shown again (resume anything that stopped while it
    // was detached).
    onFlowShown = () => {},
    canChat = () => false,
    canUseSalesCsv = () => true,
    canReviewCsv = () => Boolean(onMonthlyReport),
    canDraftEmail = () => true,
    canMakeImage = () => false,
    canResearch = () => false,
    canFactCheck = () => false,
    // Text, code, PDF and Word files in ordinary chats (features.chatAttachments).
    canAttachDocuments = () => false,
    chatDocumentReaders = () => ({}),
    canPlanTrip = () => false,
    canPlanTasks = () => false,
    canGiveFeedback = () => false,
    // Edited replies (features.editedReplies): the person rewrites a reply,
    // the chat shows their version and background improvement learns from it.
    canEditReplies = () => false,
    chatSetupOffer = () => null,
    // This Mac's tuning tier ({ tier, ready, summary, reason }) from /api/health.
    tuningSupport = () => null,
    personalChats = () => false,
    onChatSelected = () => {},
    // Model records (features.modelLifecycle): the ••• menu offers Make a
    // model for this, or opens the chat's model.
    onModelsChanged = () => {},
    onOpenModel = null,
    // The chat list lives in the app sidebar; it receives the same
    // account-scoped snapshot plus this workspace's pending submissions.
    onHistory = () => {},
    // Context and memory (redesign phase 5): pins on messages and the
    // context panel (features.chatPins), and the "Memory updated" chip's View.
    canPin = () => false,
    onViewMemory = null,
    // Undo on a memory chip changed About you: refresh lists that show it.
    onMemoryChanged = () => {},
    // "Continue with <model>" starters, first on the landing: [{key, label, model}].
    personalStarters = () => [],
  } = {},
) {
  const uid = Math.random().toString(36).slice(2, 8);
  const profiles=personalProfiles(api,{changed:()=>{preview=replay=null;approval=false;controls();}});
  const settings = chatSettings(api, { openChat: record => { open(record); prompt.focus(); }, deleted: () => { reset(); prompt.focus(); } });
  let greeting = 'What can I help with?';
  const firstQuestion = 'Ask anything';
  // One h1: the greeting on a new chat, the chat title in the header otherwise.
  const title = el('h1', { class: 'chat-title' }, greeting);

  // ── Composer ────────────────────────────────────────────────────────────
  const file = el('input', { type: 'file', accept: '.csv,text/csv', 'aria-label': 'File to attach', class: 'sr-only chat-file-input', name: 'chat-file', tabindex: '-1' });
  const attachment = el('button', { type: 'button', class: 'chat-file composer-option', role: 'menuitem' }, el('span', {}, 'Attach file'));
  // Private chat is a checkable menu item; the choice is kept in privateChoice.
  let privateChoice = false;
  const privacyItem = el('button', { type: 'button', role: 'menuitemcheckbox', 'aria-checked': 'false', id: 'private-chat-' + uid, class: 'composer-option chat-privacy' },
    el('span', { class: 'composer-check', 'aria-hidden': 'true' }, chatIcons.check()),
    el('span', {}, el('strong', {}, 'Private chat'), el('small', {}, 'Not used for memory or improvement')));
  const plusMenu = el('div', { class: 'composer-popover', id: 'composer-add-' + uid, role: 'menu', 'aria-label': 'Add to this chat', hidden: true }, attachment, privacyItem);
  const plus = el('button', { type: 'button', class: 'icon-button composer-plus', 'aria-label': 'Add files and options', title: 'Add files and options',
    'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-controls': plusMenu.id }, chatIcons.plus());
  const plusPopup = popup(plus, plusMenu, { menu: true });
  attachment.addEventListener('click', () => { plusPopup.close(); file.click(); });
  // The attached file as a chip: icon, name, size or state, and remove (×).
  // It uploads to this Mac as soon as it is chosen.
  const chipName = el('span', { class: 'file-chip-name' });
  const chipMeta = el('small', { class: 'file-chip-meta' });
  const chipRemove = el('button', { type: 'button', class: 'file-chip-remove' }, chatIcons.close());
  const fileChip = el('div', { class: 'composer-chip file-chip', hidden: true, title: ATTACH_NOTE },
    el('span', { class: 'file-chip-icon', 'aria-hidden': 'true' }, chatIcons.file()), el('span', { class: 'file-chip-text' }, chipName, chipMeta), chipRemove);
  chipRemove.addEventListener('click', () => { clearAttachment(); prompt.focus(); });
  const fileNote = el('p', { class: 'composer-file-note', hidden: true }, ATTACH_NOTE);
  const privateChip = el('button', { type: 'button', class: 'composer-chip', hidden: true, 'aria-label': 'Private chat on. Turn off' }, 'Private', chatIcons.close());
  privateChip.addEventListener('click', () => { privateChoice = false; controls(); prompt.focus(); });
  privacyItem.addEventListener('click', () => { if (privacyItem.disabled) return; privateChoice = !privateChoice; controls(); });
  const incoming = el('textarea', { rows: 3, maxlength: 4000, 'aria-label': 'Original email' });
  const originalLabel = el('summary', {}, 'Original email (optional)');
  const original = el('details', { class: 'chat-original' }, originalLabel, incoming);
  const autoMode = el('button', { type: 'button', class: 'composer-chip', hidden: true });
  const chips = el('div', { class: 'composer-chips' }, autoMode, fileChip, privateChip);
  const dropOverlay = el('div', { class: 'chat-drop', hidden: true, 'aria-hidden': 'true' }, el('span', {}, chatIcons.file(), 'Drop to attach'));
  const source = el('p', { class: 'muted chat-source', hidden: true });
  const prompt = el('textarea', {
    required: true,
    rows: 1,
    maxlength: 6000,
    'aria-label': 'Your question',
    placeholder: firstQuestion,
  });
  const sendLabel = el('span', { class: 'sr-only' }, 'Send');
  const send = el('button', { type: 'submit', class: 'primary composer-send' }, chatIcons.send(), sendLabel);
  send.title = 'Enter to send · Shift+Enter for a new line';
  const form = el('form', { class: 'chat-composer' }, chips, fileNote, original, prompt,
    el('div', { class: 'composer-toolbar' }, el('div', { class: 'composer-add' }, plus, plusMenu), send));
  const submitForm = () => typeof form.requestSubmit === 'function'
    ? form.requestSubmit()
    : form.dispatchEvent(new (form.ownerDocument.defaultView?.Event || Event)('submit', { bubbles: true, cancelable: true }));
  // Background chat setup offer: a slim row above the composer.
  const setupMessage = el('span', {role:'status'});
  const setupAction = el('button', {type:'button',class:'text-button'});
  const setupBar = el('div', {class:'chat-preparation',hidden:true},setupMessage,setupAction);
  const banners = el('div', { class: 'chat-banners' });
  // Offline (the companion stopped answering): Send waits, with the reason.
  let offline = '', welcoming = false;
  // Not a live region: the offline banner (role=alert) announces it once.
  const offlineNote = el('p', { class: 'chat-offline-note', hidden: true });
  const dock = el('div', { class: 'chat-dock' }, banners, setupBar, source, offlineNote, form);
  // Do not turn the send shortcut into approval for a model download.
  prompt.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.ctrlKey ||
        event.metaKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!event.repeat && !approval && !lookupPending && !send.disabled) form.requestSubmit();
  });
  // The composer grows with its text up to a few lines, then scrolls.
  const fit = () => {
    if (!prompt.style) return;
    prompt.style.height = 'auto';
    if (prompt.scrollHeight) prompt.style.height = Math.min(prompt.scrollHeight, 240) + 'px';
  };
  prompt.addEventListener('input', fit);

  let backgroundSetup, setupBusy = false, setupError = '';
  setupAction.addEventListener('click', async () => {
    if (setupBusy) return;
    setupBusy = true; setupError = ''; controls();
    try {
      if (active(backgroundSetup)) {
        await api.post('/api/jobs/' + backgroundSetup.id + '/cancel');
      } else {
        await api.post('/api/chat-model/prepare', {revision:chatSetupOffer()?.revision || backgroundSetup?.payload?.revision});
      }
      observe(await api.get('/api/state'));
    } catch (error) { setupError = error.message; }
    finally { setupBusy = false; controls(); }
  });

  // ── Header: chat title, model pill and the ••• menu ─────────────────────
  const pillText = el('span', { class: 'model-pill-text' });
  const modelFacts = el('dl', { class: 'model-facts' });
  const modelDetails = el('button', { type: 'button', class: 'text-button' }, 'Setup and checks');
  const modelPopover = el('div', { class: 'model-popover', id: 'chat-model-' + uid, role: 'dialog', 'aria-labelledby': 'chat-model-title-' + uid, hidden: true },
    el('h2', { class: 'model-popover-title', id: 'chat-model-title-' + uid }, 'Model for this chat'), modelFacts, modelDetails);
  const modelPill = el('button', { type: 'button', class: 'model-pill', hidden: true, 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-controls': modelPopover.id },
    el('span', { class: 'model-pill-dot', 'aria-hidden': 'true' }), pillText);
  const modelPopup = popup(modelPill, modelPopover);
  const settingsItem = el('button', { type: 'button', role: 'menuitem', class: 'chat-menu-item' }, 'Context and settings');
  const privateItem = el('button', { type: 'button', role: 'menuitemcheckbox', class: 'chat-menu-item', 'aria-checked': 'false' }, 'Private chat');
  const saveStyle = el('button', { type: 'button', role: 'menuitem', class: 'chat-menu-item' }, 'Save writing style');
  const modelItem = el('button', { type: 'button', role: 'menuitem', class: 'chat-menu-item', hidden: true }, 'Make a model for this');
  const menu = el('div', { class: 'chat-menu', id: 'chat-menu-' + uid, role: 'menu', 'aria-label': 'Chat options', hidden: true }, settingsItem, privateItem, saveStyle, modelItem);
  const menuButton = el('button', { type: 'button', class: 'icon-button chat-menu-button', 'aria-label': 'Chat options', title: 'Chat options',
    'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-controls': menu.id }, chatIcons.more());
  const menuPopup = popup(menuButton, menu, { menu: true });
  const privateBadge = el('span', { class: 'chat-private-badge', hidden: true }, 'Private');
  const headerTitle = el('div', { class: 'chat-header-title' });
  const header = el('header', { class: 'chat-header', hidden: true }, headerTitle,
    el('div', { class: 'chat-header-actions' }, privateBadge,
      el('div', { class: 'chat-popup-anchor' }, modelPill, modelPopover),
      el('div', { class: 'chat-popup-anchor' }, menuButton, menu)));

  // ── Chat settings drawer (out of the message flow) ──────────────────────
  const planSummary = el('summary', {}, 'Local model setup');
  const planBody = el('div', {});
  const checksPanel = modelCheckPanel(api);
  const planDetails = el('details', { hidden: true, class: 'chat-setup' }, planSummary, planBody, checksPanel.element);
  let preview = null, renderedPlan = null;
  function showPlan(plan, brief) {
    const checkJob = snapshot?.jobs?.filter(j => j.kind === 'model-check' && j.taskId === task?.id)
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    checksPanel.update(plan?.modelCheck, task?.id, checkJob, snapshot?.modelCheckVersion);
    const key = plan ? JSON.stringify([plan.key, brief]) : null;
    if (renderedPlan === key) return;
    renderedPlan = key;
    planDetails.hidden = !plan;
    planBody.replaceChildren();
    if (!plan) return;
    planBody.append(el('p', {}, plan.capability + ' · ' + plan.modelId), el('p', {}, plan.reason));
    if (plan.hardware) {
      const { memoryGB, availableGB, diskGB, minimumOS } = plan.hardware;
      // Tuning needs come from estimated training peaks (lib/mac-capability.mjs), not measurements on this Mac.
      planBody.append(el('p', {}, [minimumOS || 'Apple Silicon', memoryGB + ' GB memory', availableGB + ' GB available memory', diskGB + ' GB free disk'].join(' · ') +
        (plan.tuning ? ' (estimates, not yet measured)' : '')));
    }
    if (plan.tuning?.summary) planBody.append(el('p', { class: 'muted' }, plan.tuning.summary));
    if (plan.maxContextTokens) planBody.append(el('p', {}, 'Up to ' + plan.maxContextTokens + ' tokens of context. The response budget adjusts with each request.'));
    if (brief) {
      planBody.append(el('p', {}, brief.objective), el('p', {}, 'Requested output · ' + brief.deliverable));
      if (brief.constraints.length) {
        const list = el('ul', {});
        for (const constraint of brief.constraints) list.append(el('li', {}, constraint));
        planBody.append(list);
      }
    }
  }
  const details = el(
    'details',
    { hidden: true, class: 'chat-checks' },
    el('summary', {}, 'Model checks'),
  );
  let tuningAction = null;
  function submitTuning(mode, examples) {
    if (submitting || active(job)) return;
    tuningAction = { mode, examples };
    if (replay?.mode !== mode || JSON.stringify(replay?.examples) !== JSON.stringify(examples)) replay = null;
    // Tuning has its own validated inputs and leaves an unfinished chat draft intact.
    form.dispatchEvent(new form.ownerDocument.defaultView.Event('submit', { bubbles: true, cancelable: true }));
  }
  const tuner = taskExamples(api, examples => submitTuning('tune', examples), () => submitTuning('restore-base'));
  let nextFresh = false, selectedGuide = null, pendingGuideText = null, guideDirty = false;
  const guideEditor = el('textarea', { rows:3, maxlength:3000, 'aria-label':'Writing preferences', placeholder:'Reusable tone, formatting and signature instructions. Keep project facts in your message.' });
  const savePreferences = el('button', {type:'button', class:'secondary'}, 'Save preferences');
  const editGuide = el('details', {}, el('summary', {}, 'Edit writing preferences'), guideEditor, savePreferences);
  const guideButtons = new Map();
  const savedGuides = el('details', { hidden: true, class: 'chat-saved-guides' }, el('summary', {}, 'Use a saved writing guide'));
  const guideChoices = el('div', {});
  savedGuides.append(guideChoices);
  const selectedGuideLabel = el('p', { class: 'muted chat-guide-note', hidden: true });
  const newWithGuide = el('button', { type: 'button', class: 'secondary' }, 'New conversation with this guide');
  const nextUpdate = el('button', { type: 'button', class: 'secondary' }, 'New update with this style');
  const guideText = el('p', { class: 'writing-guide-text' });
  const guide = el('details', {}, el('summary', {}, 'Saved writing guide'), guideText);
  const stylePanel = el('section', { class: 'chat-style-panel', hidden: true, 'aria-label': 'Writing style' }, nextUpdate, newWithGuide, guide, editGuide);
  const drawerClose = el('button', { type: 'button', class: 'icon-button', 'aria-label': 'Close chat panel' }, chatIcons.close());
  const drawerHeading = el('h2', { id: 'chat-drawer-title-' + uid, tabindex: '-1' }, 'This chat');
  const contextPanel = chatContextPanel(api, { onPinsChanged: record => { if (task?.id === record.id) task = { ...task, pins: record.pins }; } });
  // Pins, earlier parts and recalled passages first; this chat's own
  // settings (New chat with this setup, Delete) last and compact.
  const drawer = el('section', { class: 'chat-drawer', hidden: true, 'aria-labelledby': drawerHeading.id },
    el('div', { class: 'chat-drawer-head' }, drawerHeading, drawerClose), contextPanel.element, stylePanel, planDetails, tuner.element, details, settings.element);
  drawerClose.addEventListener('click', () => { drawer.hidden = true; menuButton.focus(); });
  // "Using earlier parts of this chat" and the context panel's own entry.
  function openContext() {
    if (!openDrawer()) return false;
    if (!contextPanel.element.hidden) contextPanel.heading.focus();
    return true;
  }
  function openDrawer() {
    if (!task) return false;
    drawer.hidden = false;
    settings.load();
    drawerHeading.focus();
    return true;
  }
  settingsItem.addEventListener('click', () => { menuPopup.close(); openDrawer(); });
  modelDetails.addEventListener('click', () => {
    modelPopup.close(); openDrawer();
    if (!planDetails.hidden) { planDetails.open = true; planSummary.focus(); }
  });
  // The model a chat belongs to comes from the companion's model records.
  const records = () => Array.isArray(snapshot?.models) ? snapshot.models : null;
  const modelOf = chatId => chatId ? records()?.find(model => model.chatIds?.includes(chatId) && model.status !== 'deleting') || null : null;
  let makingModel = false;
  modelItem.addEventListener('click', async () => {
    if (modelItem.disabled || modelItem.hidden || !task) return;
    const owner = modelOf(task.id);
    menuPopup.close({ focus: true });
    if (owner) { onOpenModel?.(owner); return; }
    makingModel = true; controls();
    try {
      const made = await api.post('/api/models', { chatId: task.id });
      snapshot = { ...snapshot, models: [...(records() || []).filter(model => model.id !== made.id), made] };
      // With improvement already on for this account, say so; otherwise the chat offers it once.
      const improving = made.improvement?.offer === 'on' ? ' Improvement is on: mark replies Good or Needs work to teach it.' : '';
      setStatus(made.name + ' is now a model. It is in Models, ready for new chats.' + improving);
      onModelsChanged(made);
    } catch (error) { setStatus(error.message, 'error'); }
    finally { makingModel = false; controls(); }
  });
  // New chat in this model: the first message carries the model's id.
  let chosenModel = null;
  const modelChoice = el('p', { class: 'chat-model-choice', hidden: true });
  privateItem.addEventListener('click', () => {
    if (privateItem.disabled) return;
    privateChoice = !privateChoice; controls(); menuPopup.close({ focus: true });
  });

  // ── Landing: greeting, starters ─────────────────────────────────────────
  const welcomeSlot = el('div', { class: 'chat-welcome-slot', hidden: true });
  const landing = el('div', { class: 'chat-landing' }, title, welcomeSlot, modelChoice);
  let chosen = null;
  const choices = [
    { kind: 'email', title: 'Write an email', placeholder: 'Who are you writing to, and what should the email say?', available: canDraftEmail },
    { kind: null, title: 'Analyse a spreadsheet', available: () => canUseSalesCsv() || canReviewCsv(), run: () => startWithFile('Ask about your file, such as “monthly totals of hours”.') },
    { kind: 'general', title: 'Fix my code', placeholder: 'Paste the code and say what goes wrong.', available: canChat },
    { kind: 'general', title: 'Explain something', placeholder: 'What would you like explained?', available: canChat },
    { kind: 'research', title: 'Research a question', placeholder: 'What should Local Lab look up in public sources?', available: canResearch },
    { kind: 'trip', title: 'Plan a trip', placeholder: 'Where are you going, for how long, and what do you enjoy?', available: canPlanTrip },
    { kind: 'image', title: 'Create a picture', placeholder: 'Describe the picture you want.', available: canMakeImage },
  ];
  // The landing shows at most this many starters, in the order above.
  const MAX_STARTERS = 6;
  let shownPersonal = '[]';
  const starters = el('div', { class: 'chat-starters', role: 'group', 'aria-label': 'Start with a task' });
  for (const choice of choices) {
    choice.button = el('button', { type: 'button', onClick: () => {
      if (choice.run) { choice.run(); return; }
      chosen = choice;
      prompt.placeholder = choice.placeholder || firstQuestion;
      original.open = false;
      setStatus('');
      controls();
      prompt.focus();
    } }, choice.title);
    starters.append(choice.button);
  }

  // ── Message flow: turns, then the pending message, cards and status ─────
  const turns = el('div', {
    class: 'chat-turns',
    role: 'log',
    'aria-label': 'Conversation history',
    'aria-relevant': 'additions',
  });
  const pending = el('p', { class: 'chat-question chat-bubble', hidden: true });
  // A plain-text reply grows here while the local model writes it. It is a
  // preview from the running job (model text, shown as text only); the saved
  // reply replaces it. The status row announces progress, not each word.
  const liveText = el('p', { class: 'chat-answer-preview' });
  const liveReply = el('div', { class: 'chat-reply chat-reply-live', hidden: true, 'aria-busy': 'true' },
    el('span', { class: 'chat-mark', 'aria-hidden': 'true' }), el('div', { class: 'chat-reply-body' }, liveText));
  // Inline setup card: needs a model → downloading → ready (one line).
  const setupTitle = el('h2', { class: 'inline-card-title', id: 'chat-setup-title-' + uid });
  const setupModel = el('p', { class: 'inline-card-model' });
  const setupSize = el('p', { class: 'inline-card-meta' });
  const setupReason = el('p', { class: 'inline-card-reason' });
  const setupStage = el('p', { class: 'inline-card-stage' });
  const setupProgress = el('progress', { hidden: true, 'aria-label': 'Model download progress' });
  const approve = el('button', { type: 'button', class: 'primary' }, 'Download and continue');
  const notNow = el('button', { type: 'button', class: 'text-button' }, 'Not now');
  const setupStop = el('button', { type: 'button', class: 'secondary' }, 'Stop');
  const setupCard = el('section', { class: 'inline-card setup-card', 'aria-labelledby': setupTitle.id, hidden: true },
    el('span', { class: 'chat-mark', 'aria-hidden': 'true' }),
    el('div', { class: 'inline-card-body' }, setupTitle, setupModel, setupSize, setupReason, setupStage, setupProgress,
      el('div', { class: 'inline-card-actions' }, approve, notNow, setupStop)));
  const readyRow = () => el('p', { class: 'chat-setup-ready' }, chatIcons.check(), el('span', {}, (setupFor?.model || 'The local model') + ' is ready'));
  const tailReady = el('div', { class: 'chat-setup-ready-slot', hidden: true });
  // Public search terms: the same card, approved only by its own button.
  const lookupTitle = el('h2', { class: 'inline-card-title', id: 'chat-lookup-title-' + uid });
  const lookupText = el('p', { class: 'inline-card-reason' });
  const lookupConfirm = el('button', { type: 'button', class: 'primary' });
  const skipLookup = el('button', { type:'button', class:'text-button' }, 'Not now');
  const lookupCard = el('section', { class: 'inline-card lookup-card', 'aria-labelledby': lookupTitle.id, hidden: true },
    el('span', { class: 'chat-mark', 'aria-hidden': 'true' }),
    el('div', { class: 'inline-card-body' }, lookupTitle, lookupText, el('div', { class: 'inline-card-actions' }, lookupConfirm, skipLookup)));
  let lookupPending = null;
  skipLookup.addEventListener('click', () => {
    lookupPending = null;
    replay = null;
    setStatus('Lookup canceled. Nothing was sent.', 'stopped');
    controls();
    prompt.focus();
  });
  // Thinking, errors (with Retry) and stopped share one status row.
  const stop = el('button', { type: 'button', class: 'secondary', hidden: true }, 'Stop');
  const retry = el('button', { type: 'button', class: 'secondary', hidden: true }, 'Retry');
  const status = el('p', { role: 'status', class: 'chat-status' });
  const notice = el('div', { class: 'chat-notice', 'data-kind': 'info', 'data-empty': 'true' },
    el('span', { class: 'chat-mark', 'aria-hidden': 'true' }), status, el('div', { class: 'chat-notice-actions' }, stop, retry));
  const tail = el('div', { class: 'chat-tail' }, pending, liveReply, tailReady, setupCard, lookupCard, notice);
  // Files in chat (redesign phase 4): a monthly report review or a tool build
  // runs as an inline card under the question that started it.
  const flowSlot = el('div', { class: 'chat-flow', hidden: true });
  const runningOpen = el('button', { type: 'button', class: 'text-button' }, 'Open');
  const runningText = el('span', {}, 'Monthly report still running');
  const runningNotice = el('p', { class: 'chat-running-notice', hidden: true }, runningText, el('span', { 'aria-hidden': 'true' }, ' · '), runningOpen);
  runningOpen.setAttribute('aria-label', 'Open the monthly report that is still running');
  // "This model improved · v3 · What changed" (redesign phase 6), set by the app.
  const improvementSlot = el('div', { class: 'chat-improvement', hidden: true });
  const content = el(
    'div',
    { class: 'chat-main' },
    header,
    runningNotice,
    improvementSlot,
    drawer,
    landing,
    turns,
    flowSlot,
    tail,
  );
  // The composer's file input comes first in the workspace, so it is the
  // first file input a script or assistive tool finds here (the drawer holds
  // others). Its change event, from a click or set in code, makes the chip.
  const element = el('section', {class:'conversation-workspace', 'data-new':'true'}, file, content, dock, starters, dropOverlay);
  const drafts = new Map(), submissions = new Map(), ratings = new Map(), edits = new Map();
  const replyViews = new Map();
  let displayedTurns = new Map();
  let workspaceEpoch = 0;
  let id,
    task,
    dataset,
    job,
    submitting = false,
    approval = false,
    approvalInfo = null,
    consent = null,
    setupFor = null,
    noticeKind = 'info',
    version = 0,
    shownCount = -1,
    snapshot,
    replay,
    attached = null,
    attachSeq = 0,
    clearedFiles = null,
    flow = null;
  const setStatus = (text, kind = 'info') => {
    noticeKind = kind;
    if (status.textContent !== text) status.textContent = text;
  };
  const active = (j) => j && ['running', 'queued'].includes(j.status);
  // Shows the running job's streamed text, or hides the preview. Returns the
  // preview shown, if any.
  function showLive(j) {
    const preview = j?.status === 'running' && typeof j.live?.text === 'string' && j.live.text.trim() ? j.live : null;
    liveReply.hidden = !preview;
    const text = preview ? preview.text + (preview.truncated ? '…' : '') : '';
    if (liveText.textContent !== text) liveText.textContent = text;
    return preview;
  }
  const responding = j => /^Responding on this Mac$/.test(String(j?.stage || '').trim());
  function requestKind(request) {
    request = request.trim();
    if (task) return task.recipeKind ?? null;
    if (chosenModel) return chosenModel.recipeKind || 'general';
    if (profiles.selected())return profiles.selected().kind==='image'?'image':'general';
    if (selectedGuide) return selectedGuide.kind;
    // A text, code, PDF or Word file goes to an ordinary chat with the message.
    if (attached?.kind === 'document') return 'general';
    if (dataset || attached || chosenFile()) return null;
    if (chosen?.available()) return chosen.kind;
    if (canDraftEmail() && incoming.value?.trim()) return 'email';
    return conversationKind(request, {
      general: canChat(), email: canDraftEmail(), image: canMakeImage(), trip: canPlanTrip(), research: canResearch(),
    });
  }
  autoMode.addEventListener('click', () => {
    chosen = replay = null;
    prompt.placeholder = firstQuestion;
    approval = false;
    setStatus('');
    controls();
    prompt.focus();
  });
  // Consent is single-use and synchronous: the submit handler reads it while
  // the click is dispatched. If no submit fires (an empty required prompt),
  // nothing is left behind for a later submission to pick up.
  function submitWith(grant) {
    consent = grant;
    try { submitForm(); } finally { consent = null; }
  }
  approve.addEventListener('click', () => {
    if (!approval || submitting || active(job)) return;
    submitWith('setup');
  });
  notNow.addEventListener('click', () => {
    approval = false; approvalInfo = null; preview = replay = null;
    if (!task) showPlan(null);
    setStatus('Not downloaded. Your message is still in the composer.', 'stopped');
    controls();
    prompt.focus();
  });
  lookupConfirm.addEventListener('click', () => {
    if (!lookupPending || submitting || active(job)) return;
    submitWith('lookup');
  });
  retry.addEventListener('click', () => { if (!retry.hidden && !retry.disabled) submitForm(); });
  // A setup or lookup card waits for its own button. Anything that rewrites the
  // prompt in code drops the card and any earlier payload with it.
  const cardPending = () => approval || Boolean(lookupPending && chatFactCheck(lookupPending));
  function promptReplaced() {
    approval = false; approvalInfo = null; preview = replay = null;
    if (lookupPending) setStatus('');
    lookupPending = null;
  }

  function chatTitleText() {
    if (flow) return flow.title || flow.request || 'New chat';
    const text = task?.request?.trim() || task?.turns?.[0]?.request || submissions.get(id)?.payload.request || job?.payload?.request || '';
    return text.replace(/\s+/g, ' ').trim() || (task ? conversationTitle(task.recipeKind) : 'New chat');
  }
  function renderModel() {
    const model = task?.model;
    const shown = Boolean(model && model.runtime !== 'none' && model.id);
    modelPill.hidden = !shown;
    if (!shown) { modelPopup.close(); return; }
    const tuned = task.prepared?.selected === 'adapter' || Boolean(task.prepared?.binding?.adapter);
    const name = modelOf(task.id)?.name || task.personalProfile?.name || shortModel(model.id);
    const text = [name, tuned && !task.weightsReleased ? 'Tuned' : null, 'On this Mac'].filter(Boolean).join(' · ');
    if (pillText.textContent !== text) pillText.textContent = text;
    modelPill.setAttribute('aria-label', 'Model: ' + text + '. Show model details');
    const facts = [
      ['Model', name],
      ['Base model', model.id + (model.revision ? ' · ' + String(model.revision).slice(0, 7) : '')],
      ['Runs with', runtimeLabel(model.runtime)],
      ['Tuning', task.weightsReleased ? 'Tuned weights were removed from this Mac' : tuned ? 'Tuned with your examples' : 'Original weights'],
      ...(task.recipeKind === 'research' ? [['Sources', 'Public search terms go to Wikipedia or NASA; pages are read on this Mac']] : []),
    ];
    const key = JSON.stringify(facts);
    if (modelFacts.dataset.key !== key) {
      modelFacts.dataset.key = key;
      modelFacts.replaceChildren(...facts.flatMap(([label, value]) => [el('dt', {}, label), el('dd', {}, value)]));
    }
  }
  function renderTail(working) {
    // Setup card.
    const lookup = lookupPending && chatFactCheck(lookupPending);
    const downloading = Boolean(setupFor && !setupFor.ready && active(job) && job.id === setupFor.jobId);
    setupCard.hidden = !(approval || downloading);
    setupCard.dataset.state = approval ? 'needs-model' : downloading ? 'downloading' : '';
    if (approval) {
      setupTitle.textContent = 'This chat needs a local model';
      setupModel.textContent = approvalInfo?.model ? 'Base model · ' + approvalInfo.model : '';
      setupSize.textContent = sizeLine(approvalInfo?.downloadGB);
      setupReason.textContent = approvalInfo?.reason || '';
      setupStage.textContent = '';
      setupProgress.hidden = true;
    } else if (downloading) {
      setupTitle.textContent = 'Getting ' + (setupFor.model || 'the local model') + ' ready';
      setupModel.textContent = '';
      setupSize.textContent = setupFor.downloadGB ? sizeLine(setupFor.downloadGB) : '';
      setupReason.textContent = '';
      const stage = job.awaiting ? 'Waiting for this Mac…' : progressLabel(job);
      if (setupStage.textContent !== stage) setupStage.textContent = stage;
      const total = job.progress?.total;
      setupProgress.hidden = !(total > 0);
      if (total > 0) { setupProgress.max = total; setupProgress.value = Math.min(job.progress.completed || 0, total); }
    }
    for (const node of [setupModel, setupSize, setupReason, setupStage]) node.hidden = !node.textContent;
    approve.hidden = notNow.hidden = !approval;
    approve.disabled = notNow.disabled = working;
    setupStop.hidden = !downloading;
    setupStop.disabled = stop.disabled;
    // Ready: one line until the reply that needed it is shown.
    const showReady = Boolean(setupFor?.ready && !setupFor.shown);
    tailReady.hidden = !showReady;
    if (showReady && !tailReady.firstChild) tailReady.append(readyRow());
    if (!showReady) tailReady.replaceChildren();
    // Public lookup card.
    lookupCard.hidden = !lookup;
    if (lookup) {
      lookupTitle.textContent = 'Look this up on ' + lookup.provider + '?';
      lookupText.textContent = 'Only “' + lookup.query + '” will be sent to ' + lookup.provider + '. The draft and chat history stay on this Mac.';
      lookupConfirm.textContent = 'Search ' + lookup.provider;
    }
    lookupConfirm.disabled = skipLookup.disabled = working;
    // Status row.
    const kind = approval || lookup ? 'card' : downloading && noticeKind === 'progress' ? 'card' : noticeKind;
    notice.dataset.kind = kind;
    // The role=status node stays rendered so announcements are not lost;
    // only the visual container collapses when there is nothing to say.
    notice.dataset.empty = String(!status.textContent);
    stop.hidden = !active(job) || downloading;
    retry.hidden = kind !== 'error' || working || !prompt.value.trim();
  }
  function controls() {
    const working = Boolean(active(job)) || submitting;
    const offer = chatSetupOffer();
    const preparing = active(backgroundSetup);
    const retrySetup = ['failed','cancelled','interrupted'].includes(backgroundSetup?.status);
    setupBar.hidden = welcoming || !(preparing || (!task && !job && ((offer && backgroundSetup?.status !== 'ready') || retrySetup)));
    if (!setupBar.hidden) {
      const label = preparing ? 'Preparing chat · ' + progressLabel(backgroundSetup)
        : retrySetup ? (backgroundSetup.error || 'Chat model setup stopped.')
        : 'Get the text model ready while you write.';
      if (setupMessage.textContent !== (setupError || label)) setupMessage.textContent = setupError || label;
      setupAction.textContent = preparing ? 'Stop download' : retrySetup ? 'Retry chat setup' : 'Prepare chat · ' + offer.downloadGB.toFixed(2) + ' GB';
      setupAction.disabled = setupBusy;
    }
    tuner.update(task?.personalProfile?null:task, working, tuningSupport());
    settings.update(personalChats() ? task : null, working);
    const isNew = !task && !job && !id && !flow;
    // Private chat is chosen before the first message (composer + menu) and
    // shown, not changed, once the chat exists (••• menu).
    privacyItem.hidden = !personalChats() || !isNew; privacyItem.disabled = working;
    privacyItem.setAttribute('aria-checked', String(privateChoice));
    const privateChat = task ? task.useModelMemory === false : privateChoice;
    privateItem.hidden = !personalChats();
    privateItem.setAttribute('aria-checked', String(privateChat));
    privateItem.disabled = Boolean(task) || working;
    privateItem.title = task ? 'Start a new chat to change this' : '';
    privateBadge.hidden = !personalChats() || !privateChat || isNew;
    const owner = task ? modelOf(task.id) : null;
    modelItem.hidden = !records() || !task || !(owner || (canNameChat(task) && task.turns?.length));
    modelItem.textContent = owner ? 'Open ' + owner.name : 'Make a model for this';
    modelItem.disabled = makingModel || (!owner && working);
    modelChoice.hidden = !isNew || !chosenModel;
    if (chosenModel && modelChoice.dataset.model !== chosenModel.id) {
      modelChoice.dataset.model = chosenModel.id;
      modelChoice.replaceChildren(el('span', {}, 'New chat in '), el('strong', {}, chosenModel.name));
    }
    privateChip.hidden = !personalChats() || !privateChoice || !isNew;
    if (parked && !parkedBusy()) parked = null;
    runningNotice.hidden = !parked || flow === parked;
    const idle = !(task || job || flow || working || chosen || approval || prompt.value || incoming.value || attached || chosenFile());
    element.dataset.new = String(isNew);
    element.dataset.idle = String(idle);
    // The h1 moves between the landing and the header.
    const home = isNew ? landing : headerTitle;
    if (title.parentElement !== home) home.prepend(title);
    const heading = isNew ? greeting : chatTitleText();
    if (title.textContent !== heading) title.textContent = heading;
    if (isNew) title.removeAttribute('title'); else title.title = heading;
    header.hidden = isNew;
    welcomeSlot.hidden = !welcomeSlot.firstChild || !isNew;
    // Banners (such as protecting saved chats) belong to the new-chat landing.
    banners.hidden = !isNew;
    // Landing-only controls, and the drawer once a chat is open.
    if (isNew) { if (profiles.element.previousElementSibling !== title) title.after(profiles.element); }
    else if (profiles.element.parentElement !== drawer) drawer.insertBefore(profiles.element, settings.element);
    for (const node of [savedGuides, selectedGuideLabel]) if (node.parentElement !== landing) landing.append(node);
    if (isNew) { drawer.hidden = true; menuPopup.close(); modelPopup.close(); }
    renderModel();
    const legacy = attached ? null : chosenFile();
    const current = attached || (legacy ? { name: legacy.name, size: legacy.size, state: 'chosen' } : null);
    fileChip.hidden = fileNote.hidden = !current;
    if (current) {
      fileChip.dataset.state = current.state;
      if (chipName.textContent !== current.name) chipName.textContent = current.name;
      const meta = current.state === 'uploading' ? 'Uploading…' : current.state === 'error' ? 'Couldn’t attach' : fileSize(current.size);
      if (chipMeta.textContent !== meta) chipMeta.textContent = meta;
      chipRemove.setAttribute('aria-label', 'Remove ' + current.name);
      chipRemove.disabled = working;
      fileNote.textContent = current.state === 'error' ? current.error : ATTACH_NOTE;
      fileNote.dataset.state = current.state === 'error' ? 'error' : '';
    }
    // Personalised starters come first ("Continue with <model>").
    const personal = idle && isNew && !chosenModel ? (personalStarters() || []).slice(0, 2) : [];
    const personalKey = JSON.stringify(personal.map(item => [item.key, item.label]));
    if (personalKey !== shownPersonal) {
      shownPersonal = personalKey;
      for (const node of [...starters.querySelectorAll('.chat-starter-personal')]) node.remove();
      starters.prepend(...personal.map(item => el('button', { type: 'button', class: 'chat-starter-personal', 'data-key': item.key,
        onClick: () => { newChat({ model: item.model }); prompt.focus(); } }, item.label)));
    }
    let shownStarters = personal.length;
    for (const choice of choices) {
      const show = shownStarters < MAX_STARTERS && Boolean(choice.available());
      choice.button.hidden = !show;
      if (show) shownStarters++;
    }
    starters.hidden = !idle || (!personal.length && choices.every(choice => choice.button.hidden));
    stylePanel.hidden = !['general','email'].includes(task?.recipeKind) || !task?.turns.length;
    saveStyle.hidden = stylePanel.hidden;
    if (!guideDirty) guideEditor.value = task?.writingStyle?.text || '';
    guideEditor.disabled = working;
    const waitingOnCard = cardPending();
    savePreferences.disabled = working || waitingOnCard || !guideEditor.value.trim();
    saveStyle.disabled = working || waitingOnCard;
    saveStyle.title = waitingOnCard ? 'Answer the card in this chat first' : '';
    nextUpdate.disabled = newWithGuide.disabled = working;
    newWithGuide.hidden = !task?.writingStyle;
    savedGuides.hidden = Boolean(task || job) || !guideButtons.size;
    for (const button of guideButtons.values()) button.disabled = working;
    selectedGuideLabel.hidden = !selectedGuide || Boolean(task);
    selectedGuideLabel.textContent = selectedGuide ? 'Using saved guide: ' + selectedGuide.label + '. Starting with clean project context.' : '';
    guide.hidden = !task?.writingStyle;
    nextUpdate.hidden = !task?.writingStyle || task.recipeKind === 'email';
    guideText.textContent = task?.writingStyle?.text || '';
    if (task?.writingStyle?.version === 'weekly-source-v1') guideText.textContent += ' Your original teaching is saved on this Mac.';
    contextPanel.update(task, { available: canPin() });
    const drawerContent = [settings.element, stylePanel, planDetails, tuner.element, details, profiles.element, contextPanel.element];
    settingsItem.hidden = !task || drawerContent.every(node => node.hidden || node.parentElement !== drawer);
    if (settingsItem.hidden) drawer.hidden = true;
    // Keep keyboard focus in the composer while a request is running.
    prompt.readOnly = working;
    file.disabled = incoming.disabled = working;
    // A pending download or lookup is approved on its card, never by Send.
    send.disabled = Boolean(offline) || working || approval || Boolean(lookupPending && chatFactCheck(lookupPending)) || !(prompt.value || '').trim() || attached?.state === 'uploading';
    offlineNote.hidden = !offline;
    if (offlineNote.textContent !== offline) offlineNote.textContent = offline;
    form.dataset.offline = String(Boolean(offline));
    incoming.readOnly = Boolean(task && task.request !== '');
    const kind = requestKind(prompt.value || '');
    autoMode.hidden = !chosen || Boolean(task || job);
    autoMode.disabled = working;
    if (chosen) {
      autoMode.replaceChildren(el('span', {}, chosen.title), chatIcons.close());
      autoMode.setAttribute('aria-label', 'Use automatic task selection instead of ' + chosen.title);
    }
    original.hidden = !canDraftEmail() || (task && task.request !== '' ? !task.incoming : kind !== 'email');
    attachment.hidden = !canAttach();
    const accept = documentsAllowed() ? chatFileAccept(chatDocumentReaders(), csvAllowed()) : '.csv,text/csv';
    if (file.getAttribute('accept') !== accept) file.setAttribute('accept', accept);
    attachment.disabled = working;
    plus.hidden = attachment.hidden && privacyItem.hidden;
    if (plus.hidden) plusPopup.close();
    chips.hidden = autoMode.hidden && fileChip.hidden && privateChip.hidden;
    onHistory({snapshot, current: id ?? null, submissions: [...submissions.values()]});
    const searching = kind === 'research';
    if (!task) {
      source.hidden = !searching && kind !== 'trip';
      source.textContent = searching
        ? 'Public search terms go to Wikipedia or NASA. The model runs on this Mac.'
        : kind === 'trip'
          ? 'Local model · New cities use public guide, venue and map services'
          : '';
    }
    if (!canFactCheck()) lookupPending = null;
    sendLabel.textContent = kind === 'trip' && !task ? 'Plan trip' : searching ? 'Search online' : 'Send';
    send.setAttribute('aria-label', sendLabel.textContent);
    const feedback = canGiveFeedback();
    for (const node of turns.querySelectorAll('.chat-feedback')) if (node.hidden === feedback) node.hidden = !feedback;
    const editing = canEditReplies();
    for (const node of turns.querySelectorAll('.chat-edit')) if (node.hidden === editing) node.hidden = !editing;
    renderTail(working);
  }
  function reset() {
    profiles.reset();
    nextFresh = false;
    tuningAction = null;
    privateChoice = false;
    selectedGuide = null;
    pendingGuideText = null; guideDirty = false;
    version++;
    id = null;
    task = dataset = job = replay = chosen = chosenModel = null;
    lookupPending = null;
    approval = submitting = false;
    approvalInfo = consent = setupFor = null;
    stop.disabled = false;
    preview = null;
    showPlan(null);
    shownCount = -1;
    clearedFiles = file.files || null; file.value = '';
    attached = null; attachSeq++;
    clearFlow();
    prompt.value = '';
    prompt.placeholder = firstQuestion;
    incoming.value = '';
    original.open = false;
    originalLabel.textContent = 'Original email (optional)';
    source.hidden = true;
    turns.replaceChildren();
    replyViews.clear();
    displayedTurns.clear();
    pending.hidden = details.hidden = true;
    showLive(null);
    drawer.hidden = true;
    menuPopup.close(); modelPopup.close(); plusPopup.close();
    setStatus('');
    controls();
    fit();
  }
  const savedEdit = turn => turn?.feedback?.edited?.text ?? null;
  const editKey = (chatId, turnId) => chatId + ':' + turnId;
  const editRevision = reply => Number.isSafeInteger(reply?.replyRevision) && reply.replyRevision >= 0
    ? reply.replyRevision : null;
  // A poll, reopen, or save receipt can arrive out of order. The committed
  // revision applies equally to edited text and a restored original (null).
  function rememberEdit(key, text, revision, previous) {
    const current = edits.get(key);
    if (current?.revision != null && (revision === null || revision < current.revision)) return false;
    edits.set(key, { text, revision, previous });
    return true;
  }
  function observeEdits(record) {
    for (const turn of record.turns ?? []) {
      const key = editKey(record.id, turn.id);
      const revision = editRevision(turn), text = savedEdit(turn);
      if (revision !== null) {
        rememberEdit(key, text, revision);
      } else {
        // Older companions do not report revisions. Keep their original
        // reconciliation behavior until a versioned snapshot is available.
        const pending = edits.get(key);
        if (pending?.revision === null && (text === pending.text || text !== pending.previous)) edits.delete(key);
      }
    }
  }
  const editedOf = turn => {
    const known = edits.get(editKey(task?.id, turn.id));
    const text = known ? known.text : savedEdit(displayedTurns.get(turn.id) ?? turn);
    return typeof text === 'string' && text.trim() ? text : null;
  };
  const shownText = turn => editedOf(turn) ?? turn.answer?.text;
  function copyText(turn, body) {
    const answer = turn.answer || {};
    if (editedOf(turn)) return editedOf(turn);
    if (answer.kind === 'research' && answer.claims?.length) return answer.claims.map(claim => claim.text).join('\n');
    if (typeof answer.text === 'string' && answer.text.trim()) return answer.text;
    return (body.innerText || body.textContent || '').trim();
  }
  // Pin to this chat: the selected part of a message, or all of a short one.
  const pinnable = (record, turn) => canPin() && ['general', 'email'].includes(record.recipeKind) &&
    uuidPattern.test(String(record.id)) && uuidPattern.test(String(turn.id));
  function pinButton(record, turn, role, container, note) {
    const label = role === 'user' ? 'Pin your message to this chat' : 'Pin to this chat';
    const button = el('button', { type: 'button', class: 'chat-action chat-pin', 'aria-label': label }, chatIcons.pin(), el('span', {}, 'Pin'));
    button.addEventListener('click', async () => {
      if (button.disabled) return;
      const selection = globalThis.getSelection?.();
      const picked = selection && !selection.isCollapsed && container.contains(selection.anchorNode) && container.contains(selection.focusNode)
        ? String(selection).trim() : '';
      const text = picked || (role === 'user' ? turn.request : shownText(turn));
      button.disabled = true;
      try {
        if (task?.id !== record.id) return;
        // A person's rewrite is their own chat context, not a model reply.
        const source = role === 'assistant' && editedOf(turn) ? {} : { turnId: turn.id, role };
        note.textContent = await contextPanel.pin(text, source);
      } finally { button.disabled = false; }
    });
    return button;
  }
  // Edit reply: the person rewrites a text reply in a chat. Their version is
  // shown in place of the reply, marked "Edited by you", with the original
  // a click away and a way to restore it. Saved on this Mac as plain text.
  const EDIT_CHARS = 8000;
  const editableReply = (record, turn) => record.recipeKind === 'general' && turn.answer?.kind === 'text' &&
    typeof turn.answer.text === 'string' && !['save-style', 'tune', 'restore-base'].includes(turn.action) &&
    uuidPattern.test(String(record.id)) && uuidPattern.test(String(turn.id));
  function editControl(record, turn, answerElement, note) {
    const button = el('button', { type: 'button', class: 'chat-action chat-edit', 'aria-label': 'Edit reply', hidden: !canEditReplies() }, chatIcons.edit(), el('span', {}, 'Edit'));
    const original = el('p', { class: 'chat-original' }, turn.answer.text);
    const restore = el('button', { type: 'button', class: 'text-button chat-edit-restore' }, 'Restore original');
    // The note is in the reply only while it shows the person's version.
    const marker = el('div', { class: 'chat-edited' }, el('small', { class: 'muted' }, 'Edited by you'),
      el('details', { class: 'chat-original-details' }, el('summary', {}, 'Show original'), original, restore));
    let editor = null, saving = false;
    const render = () => {
      const edited = editedOf(turn), text = edited ?? turn.answer.text;
      if (answerElement.textContent !== text) answerElement.textContent = text;
      if (!edited && marker.parentNode) {
        if (marker.contains(document.activeElement)) button.focus({ preventScroll: true });
        marker.remove();
      } else if (edited && !marker.parentNode && !editor) {
        answerElement.after(marker);
      }
      // A changed snapshot replaces only a clean field. A draft and its
      // focused textarea stay mounted until the person saves or cancels.
      if (editor && editor.field.value === editor.base && editor.base !== text) {
        const { field } = editor;
        const { selectionStart, selectionEnd, selectionDirection } = field;
        field.value = editor.base = text;
        field.setSelectionRange?.(selectionStart, selectionEnd, selectionDirection);
      }
    };
    const close = () => {
      editor?.form.remove();
      editor = null;
      answerElement.hidden = false;
      button.disabled = false;
      render();
    };
    const save = async (text, status) => {
      if (saving) return false;
      saving = true; note.textContent = '';
      const scope = workspaceEpoch;
      const previous = savedEdit(displayedTurns.get(turn.id) ?? turn);
      const key = editKey(record.id, turn.id);
      try {
        const saved = await api.post('/api/conversations/' + record.id + '/turns/' + turn.id + '/edit', { text });
        if (scope !== workspaceEpoch) return false;
        const savedText = saved?.edited?.text ?? null;
        const applied = rememberEdit(key, savedText, editRevision(saved), previous);
        if (task?.id === record.id) replyViews.get(turn.id)?.();
        if (applied) note.textContent = status(savedText);
        return true;
      } catch (error) {
        note.textContent = error.message;
        return false;
      } finally { saving = false; }
    };
    button.addEventListener('click', () => {
      if (editor || !canEditReplies()) { editor?.field.focus(); return; }
      const field = el('textarea', { class: 'chat-edit-text', 'aria-label': 'Your version of this reply', maxlength: String(EDIT_CHARS), rows: '6' });
      field.value = shownText(turn);
      const saveButton = el('button', { type: 'submit' }, 'Save');
      const cancel = el('button', { type: 'button', class: 'secondary' }, 'Cancel');
      const form = el('form', { class: 'chat-edit-form', 'aria-label': 'Edit reply' }, field,
        el('small', { class: 'muted chat-edit-hint' }, editHint(record, turn)),
        el('div', { class: 'chat-edit-buttons' }, saveButton, cancel));
      editor = { form, field, base: field.value };
      form.addEventListener('submit', async event => {
        event.preventDefault();
        const text = field.value.replace(/\r\n?/g, '\n').trim();
        if (!text) { note.textContent = 'Write your version, or choose Restore original.'; field.focus(); return; }
        if (text.length > EDIT_CHARS) { note.textContent = `Keep your version under ${EDIT_CHARS} characters.`; field.focus(); return; }
        saveButton.disabled = cancel.disabled = true;
        const done = await save(text, edited => edited ? 'Saved your version on this Mac.' : 'Kept the original reply.');
        saveButton.disabled = cancel.disabled = false;
        if (done) { close(); if (button.isConnected) button.focus({ preventScroll: true }); }
      });
      cancel.addEventListener('click', () => { close(); button.focus({ preventScroll: true }); });
      form.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); close(); button.focus({ preventScroll: true }); } });
      answerElement.hidden = true; marker.remove(); button.disabled = true;
      answerElement.after(form);
      field.focus();
    });
    restore.addEventListener('click', async () => {
      restore.disabled = true;
      if (await save(null, () => 'Restored the original reply.')) close();
      restore.disabled = false;
    });
    render();
    replyViews.set(turn.id, render);
    return button;
  }
  function actionRow(record, turn, body, answerElement, image) {
    const row = el('div', { class: 'chat-actions', role: 'group', 'aria-label': 'Reply actions' });
    const note = el('small', { class: 'chat-actions-note', role: 'status' });
    const draft = turn.answer?.kind === 'draft' || turn.answer?.sourceNotes;
    if (!image) {
      const label = turn.answer?.sourceNotes ? 'Copy update' : turn.answer?.kind === 'draft' ? 'Copy draft' : 'Copy';
      const copy = el('button', { type: 'button', class: 'chat-action', 'aria-label': label }, chatIcons.copy(), el('span', {}, draft ? label : 'Copy'));
      copy.addEventListener('click', async () => {
        const text = copyText(turn, body);
        if (!text) return;
        const done = await copyToClipboard(text);
        // The fallback selects a temporary field; bring focus back to Copy.
        if (copy.isConnected && document.activeElement !== copy) copy.focus();
        note.textContent = done ? 'Copied.' : 'Select the text to copy it.';
        copy.dataset.state = done ? 'done' : '';
        if (done) setTimeout(() => { if (note.textContent === 'Copied.') note.textContent = ''; copy.dataset.state = ''; }, 2000);
      });
      row.append(copy);
    }
    if (!image && pinnable(record, turn)) row.append(pinButton(record, turn, 'assistant', body, note));
    if (answerElement && record.recipeKind === 'general' && turn.answer.kind === 'text') {
      const share = shareResponseAction({ turnId: turn.id, answerElement });
      // The plain copy fallback is already the Copy action.
      if (share && share.textContent !== 'Copy answer') { share.classList.add('chat-action'); row.append(share); }
    }
    if (answerElement && editableReply(record, turn)) row.append(editControl(record, turn, answerElement, note));
    // Feedback controls are built for every saved reply and shown only while
    // the companion supports them: capabilities can arrive after the draw.
    if (uuidPattern.test(String(record.id)) && uuidPattern.test(String(turn.id))) {
      const buttons = [['good', 'Good', chatIcons.good], ['needs-work', 'Needs work', chatIcons.needsWork]].map(([rating, label, glyph]) => {
        const button = el('button', { type: 'button', class: 'chat-action chat-feedback', 'data-rating': rating, 'aria-pressed': 'false', hidden: !canGiveFeedback() }, glyph(), el('span', {}, label));
        return [rating, button];
      });
      const show = value => { for (const [rating, button] of buttons) button.setAttribute('aria-pressed', String(rating === value)); };
      show(ratings.has(turn.id) ? ratings.get(turn.id) : turn.feedback?.rating ?? null);
      let sending = false;
      for (const [rating, button] of buttons) {
        button.addEventListener('click', async () => {
          if (sending || !canGiveFeedback()) return;
          const previous = buttons.find(([, item]) => item.getAttribute('aria-pressed') === 'true')?.[0] ?? null;
          const next = previous === rating ? null : rating;
          sending = true; show(next); note.textContent = '';
          for (const [, item] of buttons) item.disabled = true;
          try {
            const saved = await api.post('/api/conversations/' + record.id + '/turns/' + turn.id + '/feedback', { rating: next });
            const value = saved?.feedback?.rating ?? null;
            ratings.set(turn.id, value); show(value);
            note.textContent = value ? 'Thanks. Saved on this Mac.' : '';
          } catch (error) {
            show(previous); note.textContent = error.message;
          } finally {
            sending = false;
            for (const [, item] of buttons) item.disabled = false;
          }
        });
        row.append(button);
      }
    }
    if (!row.childElementCount) return null;
    row.append(note);
    return row;
  }
  function draw(record) {
    if (task?.id !== record.id) onChatSelected(record.id);
    if (record.writingStyle?.savedAt !== task?.writingStyle?.savedAt) guideDirty = false;
    task = record;
    displayedTurns = new Map(record.turns.map(turn => [turn.id, turn]));
    const scroll = element.closest('.body') ?? document.scrollingElement;
    const top = scroll?.scrollTop;
    for (const update of replyViews.values()) update();
    if (scroll && Number.isFinite(top) && scroll.scrollTop !== top) scroll.scrollTop = top;
    profiles.update(snapshot,task);
    showPlan(record.taskPlan, record.prepared?.taskBrief);
    id = record.id;
    const email = record.recipeKind === 'email';
    if (email && record.incoming) {
      originalLabel.textContent = 'Original email';
      incoming.value = record.incoming;
    }
    const image = record.recipeKind === 'image';
    const trip = record.recipeKind === 'trip';
    // The model pill names the model (and, for research, its public sources);
    // the line above the composer stays only for trips and attached files.
    source.textContent = trip
      ? 'Local model · Public travel sources for new cities'
      : record.recipeKind == null ? record.filename || '' : '';
    source.hidden = !source.textContent;
    file.required = false;
    if (shownCount !== record.turns.length) {
      const addedAt = Math.max(0, shownCount);
      let hasDraft = record.turns.slice(0, addedAt).some((t) => t.answer.kind === 'draft');
      for (const turn of record.turns.slice(addedAt)) {
        const kind = image ? 'image' : trip ? 'itinerary' : turn.answer.kind || 'text';
        const question = el('p', { class: 'chat-question chat-bubble' }, turn.request);
        const user = el('div', { class: 'chat-user' }, attachmentChip(turn.attachment), question);
        if (pinnable(record, turn)) {
          const userNote = el('small', { class: 'chat-actions-note', role: 'status' });
          user.append(el('div', { class: 'chat-user-actions', role: 'group', 'aria-label': 'Message actions' }, pinButton(record, turn, 'user', question, userNote), userNote));
        }
        const article = el('article', { class: 'chat-turn', 'data-answer': kind }, user);
        if (setupFor && turn.id === setupFor.turnId) {
          setupFor.model ||= shortModel(record.model?.id);
          setupFor.ready = true; setupFor.shown = true; article.append(readyRow());
        }
        const body = el('div', { class: 'chat-reply-body' });
        const reply = el('div', { class: 'chat-reply' }, el('span', { class: 'chat-mark', 'aria-hidden': 'true' }), body);
        article.append(reply);
        const draft = email && turn.answer.kind === 'draft';
        if (draft)
          body.append(el('span', { class: 'muted chat-answer-label' }, hasDraft ? 'Revised draft' : 'Draft'));
        let answer = null;
        if (trip) body.append(tripView(turn.answer));
        else if (turn.answer.kind === 'research') body.append(researchView(turn.answer));
        else if (image) body.append(pictureView(api, record.id, turn));
        else if (record.recipeKind == null && Array.isArray(turn.answer.leaders) && turn.answer.leaders.length) {
          // A CSV answer with a table: a result card in the chat.
          const card = salesResultCard(turn.answer, { actions: [
            { id: 'save-model', label: 'Save as a model', primary: true, hidden: !onReusableModel || !canBuildTools(), run: (button, view) => saveAsModel(record, view) },
            { id: 'download-csv', label: 'Download CSV', run: (button, view) => view.setStatus(view.download() ? 'Downloaded the table as CSV.' : 'Downloading is not available here. Select the table to copy it.') },
          ] });
          body.append(card ? card.element : el('p', { class: 'chat-answer' }, turn.answer.text));
        } else {
          answer = el('p', { class: 'chat-answer' }, shownText(turn));
          body.append(answer);
        }
        if (turn.memorySources?.length) {
          const list = el('details', {class:'chat-memory-sources'}, el('summary', {}, 'Earlier messages used'));
          for (const ref of turn.memorySources) {
            const sourceChat = snapshot?.tasks?.find(other=>other.id===ref.chatId);
            const sourceTurn = sourceChat?.turns?.find(other=>other.id===ref.turnId);
            if (sourceTurn) list.append(el('button', {type:'button',class:'text-button',onClick:async()=>{
              const stamp = version;
              try { const saved = await api.get('/api/tasks/'+ref.chatId); if (stamp===version) open(saved); }
              catch(error) { if (stamp===version) setStatus(error.message, 'error'); }
            }}, (sourceChat.request || 'Source chat').slice(0,90)), el('p',{},sourceTurn.request.replace(/\s+/g,' ').trim().slice(ref.start,ref.start+ref.length)));
            else list.append(el('p',{},'Earlier source chat is unavailable.'));
          }
          body.append(list);
        }
        if (turn.answer.contextWindow) {
          const { used, total, sources = [] } = turn.answer.contextWindow;
          const recent = used ? `Used the latest ${used} of ${total} prior exchanges in full.`
            : 'The previous exchanges were too long to include in full.';
          if (sources.length) {
            const contextDetails = el('details', { class: 'chat-context-sources' }, el('summary', {}, 'Context from this chat'), el('p', {}, recent));
            if (turn.answer.contextWindow.expandedSearch) contextDetails.append(el('p', {}, 'A local search found an older passage with related wording.'));
            for (const ref of sources) {
              const sourceTurn = record.turns.find(item => item.id === ref.turnId);
              if (!sourceTurn) continue;
              for (const [label, text, range] of [['You', sourceTurn.request, ref.request], ['Local Lab', shownText(sourceTurn), ref.response]]) {
                if (range?.[1]) contextDetails.append(el('strong', {}, label), el('p', { class: 'context-excerpt' }, excerptText(text, range)));
              }
            }
            body.append(contextDetails);
          } else body.append(el('p', { class: 'muted chat-note' }, recent));
          if (canPin() && ['general', 'email'].includes(record.recipeKind) && turn.answer.contextWindow.used < turn.answer.contextWindow.total)
            body.append(el('button', { type: 'button', class: 'text-button chat-context-open', onClick: () => openContext() }, 'Using earlier parts of this chat'));
        }
        if (turn.memoryUpdated?.length && onViewMemory) {
          const chip = memoryChip(api, turn.memoryUpdated, { onView: memoryId => onViewMemory(memoryId), onChanged: () => onMemoryChanged() });
          if (chip) body.append(chip);
        }
        if (turn.memoryForgotten) {
          const chip = forgottenChip(api, turn.memoryForgotten, { onChanged: () => onMemoryChanged() });
          if (chip) body.append(chip);
        }
        if (turn.answer.formatChecks?.length) {
          const missed = turn.answer.formatChecks.filter(check => !check.passed);
          if (missed.length) body.append(el('p', { class: 'muted chat-note' }, 'Still needs review · ' + missed.map(check => check.label).join(', ')));
        }
        if (turn.answer.sourceNotes) {
          const notes = el('details', {}, el('summary', {}, 'Notes used'));
          for (const item of turn.answer.items || []) notes.append(el('p', {}, item.section + ' · ' + item.source));
          body.append(notes);
        }
        hasDraft ||= draft;
        const actions = actionRow(record, turn, body, answer, image);
        if (actions) reply.append(actions);
        turns.append(article);
      }
      shownCount = record.turns.length;
      prompt.placeholder = shownCount
        ? image || email
          ? 'What would you like to change?'
          : 'Ask a follow-up…'
        : firstQuestion;
    }
    if (!record.taskPlan?.modelCheck && record.prepared?.evidence?.total && details.hidden) {
      const { base, tuned, total } = record.prepared.evidence;
      details.replaceChildren(
        el('summary', {}, 'Model checks'),
        el(
          'p',
          {},

          record.recipeKind != null
            ? `${record.model.id} · ${record.prepared.evidence.checks.map((c) => c.label).join(' · ')} · ${total}/${total} passed`
            : `${record.model.id} · Base ${base}/${total} · Tuned ${tuned}/${total} · Using ${record.prepared.selected === 'adapter' ? 'tuned weights' : 'original weights'}`,
        ),
      );
      details.hidden = false;
    }
  }
  function observe(state) {
    snapshot = state;
    profiles.update(state,task);
    for (const [key, submission] of submissions) {
      if (state.jobs?.some(j=>j.taskId === key && (j.id === submission.jobId || j.payload?.turnId === submission.payload.turnId)) || state.tasks?.some(t=>t.id === key && t.turns?.some(turn=>turn.id === submission.payload.turnId))) submissions.delete(key);
    }
    backgroundSetup = (state.jobs || []).filter(j => j.kind === 'chat-setup').sort((a,b) => b.createdAt-a.createdAt)[0];
    const available = new Map();
    for (const record of state.tasks || []) {
      if (!record.writingStyle?.text || !['general','email'].includes(record.recipeKind)) continue;
      const guideId = record.writingStyle.id || record.id;
      const old = available.get(guideId);
      if (!old || (record.writingStyle.savedAt || record.createdAt) > (old.writingStyle.savedAt || old.createdAt)) available.set(guideId, record);
    }
    for (const [guideId, record] of available) {
      let button = guideButtons.get(guideId);
      if (!button) {
        button = el('button', { type:'button', class:'secondary' });
        guideButtons.set(guideId, button); guideChoices.append(button);
        button.addEventListener('click', () => {
          const current = button.guideRecord;
          selectedGuide = { id: guideId, kind: current.recipeKind, label: current.writingStyle.text.slice(0,80) };
          chosen = replay = null; approval = false; controls(); prompt.focus();
        });
      }
      button.guideRecord = record;
      button.textContent = 'Use guide · ' + record.writingStyle.text.slice(0,80);
    }
    for (const [guideId, button] of guideButtons) if (!available.has(guideId)) { button.remove(); guideButtons.delete(guideId); }
    // A saved rating that matches the snapshot no longer needs the local copy.
    for (const [turnId, rating] of ratings) {
      const saved = state.tasks?.flatMap(t => t.turns || []).find(turn => turn.id === turnId);
      if (saved && (saved.feedback?.rating ?? null) === rating) ratings.delete(turnId);
    }
    for (const record of state.tasks ?? []) observeEdits(record);
    controls();
    if (!id) return;
    const record = state.tasks?.find((t) => t.id === id);
    const latest = state.jobs
      ?.filter((j) => j.kind === 'conversation-turn' && j.taskId === id).reverse()
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    if (record && (shownCount < 0 || record.turns.length >= shownCount)) draw(record);
    if (
      !latest ||
      (job?.id !== latest.id && (job?.awaiting || (job?.createdAt ?? 0) > latest.createdAt)) ||
      (job?.id === latest.id && !active(job) && active(latest))
    ) {
      controls();
      return;
    }
    const changed = !job || job.id !== latest.id || job.status !== latest.status;
    job = latest;
    if (setupFor && job.id === setupFor.jobId) {
      if (job.status === 'ready' || responding(job)) setupFor.ready = true;
      else if (!active(job)) setupFor = null;
    }
    if (active(job)) {
      pending.hidden = false;
      pending.textContent = job.payload?.request || '';
      const preview = showLive(record?.turns?.some(turn => turn.id === job.payload?.turnId) ? null : job);
      setStatus(preview && responding(job) ? (preview.done ? 'Finishing the reply…' : 'Writing…') : progressLabel(job), 'progress');
    } else if (changed) {
      pending.hidden = true;
      showLive(null);
      const stopped = job.status === 'cancelled';
      setStatus(job.status === 'ready' ? '' : job.error || (stopped ? 'Stopped.' : `Request ${job.status}.`), stopped ? 'stopped' : 'error');
      if (job.status !== 'ready' && !prompt.value && !['tune','restore-base'].includes(job.payload?.mode)) prompt.value = job.payload?.request || '';
    }
    controls();
  }
  // Save as a model from a CSV answer: the same reusable tool build, started
  // from this chat's file and first question.
  function saveAsModel(record, view) {
    if (submitting || active(job)) { view.setStatus('Wait for the reply to finish first.'); return; }
    const source = snapshot?.datasets?.find(item => item?.id === record.datasetId) || null;
    const request = record.request || record.turns?.[0]?.request || 'Sales reporting from my CSV';
    const name = record.filename || source?.name || 'CSV file';
    const card = onReusableModel?.(source, request, { name });
    if (card && typeof card === 'object' && 'nodeType' in card) showFlow({ request, title: request, attachment: { name }, card, kind: 'tool' });
  }
  function saveDraft() {
    if (id && !active(job) && !submitting) drafts.set(id, {prompt:prompt.value, incoming:incoming.value});
  }
  function open(record) {
    if (record.turns?.some(turn=>turn.id === submissions.get(record.id)?.payload.turnId)) submissions.delete(record.id);
    saveDraft();
    reset();
    observeEdits(record);
    draw(record);
    const draft = drafts.get(record.id);
    if (draft) { prompt.value = draft.prompt; incoming.value = draft.incoming; }
    if (snapshot) observe(snapshot);
    showSubmission(record.id);
    controls();
  }
  function showSubmission(chatId) {
    const item = submissions.get(chatId);
    if (!item) return;
    id = chatId;
    job = item.state === 'unknown' ? null : {id:item.jobId, status:'queued', awaiting:true};
    submitting = item.state === 'sending';
    replay = item.payload;
    pending.hidden = false; pending.textContent = item.payload.request;
    if (item.state === 'unknown') setStatus('Submission could not be confirmed. Check this chat before retrying.', 'error');
    else setStatus('Sending to this Mac…', 'progress');
    if (item.state === 'unknown') prompt.value = item.payload.request;
  }
  function selectChat(chatId) {
    const record = snapshot?.tasks?.find(t=>t.id === chatId && t.kind === 'conversation');
    if (record) open(record);
    else if (submissions.has(chatId)) { saveDraft(); reset(); showSubmission(chatId); controls(); onChatSelected(chatId); }
    else return;
    prompt.focus();
  }
  function newChat({ model = null } = {}) {
    const privateChat = task ? task.useModelMemory === false : privateChoice;
    saveDraft(); reset(); privateChoice = privateChat;
    chosenModel = model && model.id ? { id: model.id, name: String(model.name || 'Model'), kind: model.kind, recipeKind: model.recipeKind || null, profileId: model.profileId || null } : null;
    if (chosenModel) prompt.placeholder = 'Message ' + chosenModel.name;
    onChatSelected(null); controls(); prompt.focus();
  }
  function resetWorkspace() {
    workspaceEpoch++; profiles.reset(true); snapshot = undefined; backgroundSetup = undefined; parked = null;
    drafts.clear(); submissions.clear(); ratings.clear(); edits.clear();
    onHistory({snapshot: undefined, current: null, submissions: [], reset: true});
    for (const button of guideButtons.values()) button.remove();
    guideButtons.clear(); reset();
  }
  newWithGuide.addEventListener('click', () => {
    if (!task?.writingStyle || active(job) || submitting) return;
    const picked = { id: task.writingStyle.id || task.id, kind: task.recipeKind, label: task.writingStyle.text.slice(0,80) };
    reset(); selectedGuide = picked; controls(); prompt.focus();
  });
  file.addEventListener('change', () => { clearedFiles = null; attach(file.files?.[0] || null); });
  // ── Attachments ──────────────────────────────────────────────────────────
  // A CSV starts a new chat on the CSV analytics path. Text, code, PDF and
  // Word files go to an ordinary chat with one message (docs/DOCUMENT_INPUTS.md),
  // new or open. Anything else gets a chip in its error state with a plain
  // reason, and is never uploaded.
  function csvAllowed() { return !task && !(chosen && chosen.kind !== null) && (canUseSalesCsv() || canReviewCsv()); }
  function documentsAllowed() {
    if (!canAttachDocuments()) return false;
    if (task) return task.recipeKind === 'general' && !task.personalProfile;
    if (chosen && chosen.kind !== null && chosen.kind !== 'general') return false;
    if (profiles.selected() || selectedGuide) return false;
    return !chosenModel || (chosenModel.recipeKind || 'general') === 'general';
  }
  function canAttach() { return csvAllowed() || documentsAllowed(); }
  // A file chosen in the input but not attached (older hosts that set files
  // without a change event). Removed files stay removed even where clearing
  // the input's value does not clear its file list.
  function chosenFile() { return file.files?.length && file.files !== clearedFiles ? file.files[0] : null; }
  function clearAttachment() {
    attachSeq++; attached = null; clearedFiles = file.files || null; file.value = '';
    dataset = replay = null; approval = false; approvalInfo = null; preview = null;
    setStatus(''); controls();
  }
  // The chip is checked at once (type, empty, size) but the file is read on
  // this Mac only when the message is sent, so a removed chip, a new chat or a
  // switched chat never leaves an unused upload behind.
  function attach(picked) {
    if (!picked) { clearAttachment(); return; }
    dataset = replay = null; approval = false; approvalInfo = null; preview = null;
    setStatus('');
    const seq = ++attachSeq;
    const csv = chatFileKind(picked.name) === 'csv';
    const item = attached = { file: picked, name: String(picked.name || 'file'), size: picked.size, state: 'chosen', seq, kind: csv ? 'csv' : 'document' };
    const refuse = message => { item.state = 'error'; item.error = message; setStatus(message, 'error'); controls(); };
    if (!csv) {
      if (!canAttachDocuments()) return refuse('This chat reads CSV files. PDFs, documents and images aren’t supported by this companion yet.');
      if (!documentsAllowed()) return refuse('Files can be attached to ordinary chats. Start a new chat to ask about this file.');
      const problem = attachmentProblem(item.name, picked.size, chatDocumentReaders());
      if (problem) return refuse(problem);
      controls();
      return;
    }
    if (task) return refuse('Attach a CSV in a new chat to analyse it.');
    if (picked.size === 0) return refuse('This file is empty.');
    if (picked.size > CSV_LIMIT_BYTES) return refuse('This file is larger than 500 MB, the most a chat can read on this Mac.');
    controls();
  }
  // Upload the attached file once, as text columns for a chat or a monthly
  // review, or as typed columns for a reusable model.
  async function uploadAttached(typed) {
    const item = attached, seq = item?.seq;
    if (!item || item.state === 'error') return null;
    if (item.dataset && item.typed === typed) return item.dataset;
    item.state = 'uploading'; controls();
    try {
      const uploaded = await api.upload(item.file, typed ? undefined : { trend: true });
      if (attached?.seq !== seq) return null;
      if (!uploaded || !uploaded.id) throw Error('The companion did not accept this file.');
      item.state = 'ready'; item.dataset = uploaded; item.typed = typed;
      if (Number.isFinite(uploaded.rows)) item.rows = uploaded.rows;
      controls();
      return uploaded;
    } catch (error) {
      if (attached?.seq === seq) { item.state = 'error'; item.error = error.message; controls(); }
      return null;
    }
  }
  // Files dropped or pasted: one at a time, into a new chat.
  function takeFiles(list, how) {
    const files = [...(list || [])];
    if (!files.length) return false;
    if (!(canUseSalesCsv() || canReviewCsv() || canAttachDocuments())) { setStatus('This companion does not read files in chats.', 'error'); controls(); return true; }
    if (files.length > 1) { setStatus('Attach one file at a time.', 'error'); controls(); return true; }
    if (submitting || active(job)) { setStatus('Wait for the reply, then attach the file.', 'error'); controls(); return true; }
    // A text, code, PDF or Word file joins the open ordinary chat.
    const inPlace = Boolean(task) && !flow && chatFileKind(files[0].name) === 'document' && documentsAllowed();
    if ((task || flow) && !inPlace) {
      if (flow && flowLocked(flow.kind)) { setStatus(lockedMessage(flow.kind), 'error'); controls(); return true; }
      const draft = prompt.value;
      newChat(); prompt.value = draft;
      setStatus('Started a new chat for ' + files[0].name + '.');
    }
    attach(files[0]);
    if (how === 'drop') prompt.focus();
    return true;
  }
  // From a click (a starter), the file picker opens. From an old link there is
  // no user gesture: focus the composer and point at the + button instead.
  function startWithFile(placeholder, { pick = true } = {}) {
    chosen = null; prompt.placeholder = placeholder; setStatus(''); controls();
    if (pick) file.click(); else setStatus('Attach a file with +.');
    prompt.focus();
  }
  const hasFiles = event => [...(event.dataTransfer?.types || [])].includes('Files');
  let dragDepth = 0;
  element.addEventListener('dragenter', event => {
    if (!hasFiles(event)) return;
    event.preventDefault(); dragDepth++;
    dropOverlay.hidden = false;
  });
  element.addEventListener('dragover', event => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    dropOverlay.hidden = false;
  });
  element.addEventListener('dragleave', event => {
    if (!hasFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth || !element.contains(event.relatedTarget)) { dragDepth = 0; dropOverlay.hidden = true; }
  });
  element.addEventListener('drop', event => {
    dragDepth = 0; dropOverlay.hidden = true;
    // A card's own drop zone (such as the monthly review's) handles its file.
    if (event.defaultPrevented) return;
    // Anywhere else in the chat, a file never opens in place of the app
    // (the Mac app's WebView would navigate to it).
    if (hasFiles(event) || event.dataTransfer?.files?.length) event.preventDefault();
    // A drop on a card outside its own zone attaches nothing.
    if (flowSlot.contains(event.target) || !event.dataTransfer?.files?.length) return;
    takeFiles(event.dataTransfer.files, 'drop');
  });
  prompt.addEventListener('paste', event => {
    const files = event.clipboardData?.files;
    if (files?.length && takeFiles(files, 'paste')) event.preventDefault();
  });
  // ── Inline cards for files (monthly review, reusable model) ─────────────
  const lockedMessage = kind => kind === 'monthly'
    ? 'Wait for the monthly report to finish, or stop it, before starting another chat.'
    : 'Wait for the model to finish, or stop it, before starting another chat.';
  // A running card that the person navigated away from is parked, not
  // dropped: "Monthly report still running · Open" brings it back.
  let parked = null;
  const parkedBusy = () => Boolean(parked && flowLocked(parked.kind));
  function clearFlow() {
    if (!flow) return;
    if (flow.kind && flowLocked(flow.kind)) parked = flow;
    flow = null;
    flowSlot.replaceChildren(); flowSlot.hidden = true;
  }
  runningOpen.addEventListener('click', () => {
    const card = parked;
    if (!card) return;
    if (!parkedBusy()) { parked = null; controls(); }
    showFlow(card);
    flowSlot.querySelector('.chat-question, h2, h3')?.focus?.();
  });
  /**
   * Show a card under the question that started it, as a chat of its own
   * (a monthly report or a tool build is a task, not a conversation).
   * @param {{request: string, title?: string, attachment?: {name: string, size?: number}|null, card: Node}} input
   */
  function showFlow({ request = '', title = '', attachment: item = null, card, kind = null }) {
    if (task?.id) onChatSelected(null);
    saveDraft(); reset();
    if (parked?.card === card) parked = null;
    flow = { request, title, attachment: item, card, kind };
    const bubble = el('div', { class: 'chat-user' },
      item ? el('p', { class: 'chat-attachment', title: ATTACH_NOTE }, el('span', { 'aria-hidden': 'true' }, chatIcons.file()), el('span', {}, item.name), item.size ? el('small', {}, fileSize(item.size)) : null) : null,
      request ? el('p', { class: 'chat-question chat-bubble' }, request) : null);
    flowSlot.replaceChildren(el('article', { class: 'chat-turn chat-flow-turn' }, bubble,
      el('div', { class: 'chat-reply' }, el('span', { class: 'chat-mark', 'aria-hidden': 'true' }), el('div', { class: 'chat-reply-body' }, card))));
    flowSlot.hidden = false;
    controls();
    if (kind) onFlowShown(kind);
  }
  for (const field of [prompt, incoming])
    field.addEventListener('input', () => {
      approval = false;
      approvalInfo = null;
      replay = null;
      if (lookupPending) setStatus('');
      lookupPending = null;
      preview = null;
      if (!task) { showPlan(null); setStatus(''); }
      controls();
    });
  async function stopJob() {
    if (!active(job)) return;
    const stamp = version;
    stop.disabled = setupStop.disabled = true;
    try {
      await api.post('/api/jobs/' + job.id + '/cancel');
      if (stamp === version) setStatus('Stopping…', 'progress');
    } catch (error) {
      if (stamp === version) setStatus(error.message, 'error');
    } finally {
      stop.disabled = setupStop.disabled = false;
      if (stamp === version) controls();
    }
  }
  stop.addEventListener('click', stopJob);
  setupStop.addEventListener('click', stopJob);
  guideEditor.addEventListener('input', () => { guideDirty = true; controls(); });
  savePreferences.addEventListener('click', () => {
    if (active(job) || submitting || !guideEditor.value.trim()) return;
    // The typed message stays put while a card waits for its answer.
    if (cardPending()) { setStatus('Answer the card in this chat before saving preferences.', 'card'); controls(); return; }
    promptReplaced();
    pendingGuideText = guideEditor.value.trim();
    prompt.value = 'Save my edited writing guide.';
    submitForm();
  });
  saveStyle.addEventListener('click', () => {
    menuPopup.close({ focus: true });
    if (active(job) || submitting) return;
    if (cardPending()) { setStatus('Answer the card in this chat before saving the writing style.', 'card'); controls(); return; }
    promptReplaced();
    nextFresh = false; pendingGuideText = null;
    prompt.value = 'Save the writing style and corrections from this conversation for future updates.';
    submitForm();
  });
  nextUpdate.addEventListener('click', () => {
    promptReplaced();
    nextFresh = true;
    prompt.value = '';
    prompt.placeholder = task?.writingStyle?.version === 'weekly-source-v1'
      ? 'Update title on the first line, then one complete note per line. Include each owner and any date.'
      : 'Paste the new notes. Your saved style will be reused; earlier project facts will be left out.';
    setStatus('New update · using your saved writing guide');
    drawer.hidden = true;
    controls(); prompt.focus();
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    // Nothing is sent while the Mac isn't answering. Checked before the
    // one-time consent and tuning action are taken, so the approval or tuning
    // card stays pending and works once the Mac is back; the draft stays.
    if (offline) {
      consent = null; tuningAction = null;
      setStatus('Your Mac isn’t responding, so nothing was sent. Try again when it is back.', 'error');
      controls(); return;
    }
    // Only the card buttons grant consent, and only for this one submission.
    const granted = consent;
    consent = null;
    const tuning = tuningAction;
    tuningAction = null;
    if (!tuning && ['tune','restore-base'].includes(replay?.mode)) replay = null;
    if (submitting || active(job) || (!tuning && !prompt.value.trim())) return;
    // A message sent from under an inline card starts a new chat; the card stays
    // reachable from Models. A running tool build keeps its card.
    if (flow) {
      if (flowLocked(flow.kind)) { setStatus(lockedMessage(flow.kind), 'error'); controls(); return; }
      clearFlow();
    }
    const request = tuning ? (tuning.mode === 'tune' ? 'Test and tune the model with my examples.' : 'Use the original model for this conversation.') : prompt.value.trim();
    // An edited message is a new request: the earlier payload (and any download
    // consent it carried) is dropped, even where no plan preview tracked it.
    if (!tuning && replay && replay.request !== request) { replay = preview = approvalInfo = null; approval = false; }
    const stamp = version, scope = workspaceEpoch;
    // A pending download is approved only on its card.
    if (approval && granted !== 'setup' && !tuning) { approve.focus(); return; }
    submitting = true;
    let submission;
    controls();
    try {
      const kind = requestKind(request);
      const lookup = !tuning && !nextFresh && !pendingGuideText && task?.recipeKind === 'general' ? chatFactCheck(request) : null;
      if (lookup?.error) throw Error(lookup.error);
      if (lookup) {
        if (!canFactCheck()) {
          lookupPending = null;
          throw Error('Update the local companion to check public sources inside this chat.');
        }
        if (!task.prepared || task.reviewRestoredModel || task.weightsReleased)
          throw Error('A public lookup needs a network-enabled companion and your existing local model ready.');
        if (lookupPending !== request) {
          lookupPending = request;
          replay = preview = null;
          approval = false;
          setStatus('Review the public search terms before continuing.', 'card');
          return;
        }
        if (granted !== 'lookup') { submitting = false; controls(); lookupConfirm.focus(); return; }
        lookupPending = null;
      }
      if (attached?.state === 'error') throw Error(attached.error);
      if (!kind && !task && !dataset && !attached && !chosenFile()) {
        const available = choices.filter(choice => choice.kind && choice.available()).map(choice => choice.title.toLowerCase());
        if (canUseSalesCsv() || canReviewCsv()) available.push('attach a CSV');
        throw Error(available.length ? 'This companion can help you ' + new Intl.ListFormat('en', {type:'disjunction'}).format([...new Set(available)]) + '.' : 'Connect a companion that supports conversations.');
      }
      const monthly =
        !kind &&
        !task &&
        onMonthlyReport && canReviewCsv() &&
        /\b(monthly|(?:by|each|every|per) month|month[- ](?:to|over)[- ]month)\b/i.test(request);
      // A repeatable reporting job with a CSV: Make this a reusable model.
      const reusable = !kind && !task && !monthly && Boolean(onReusableModel) && canBuildTools() && REPEATABLE_REPORT.test(request);
      if (monthly && flowLocked('monthly')) {
        // One monthly report runs at a time: offer the running one.
        setStatus(parked ? 'A monthly report is still running. Open it above, or stop it before starting another.'
          : 'A monthly report is still running. Finish or stop it before starting another.', 'error');
        return;
      }
      if (!kind && !monthly && !reusable && !task && !canUseSalesCsv())
        throw Error('This companion can use a CSV for a monthly report. Ask for totals by month.');
      if (preview && (preview.request !== request || preview.kind !== kind)) {
        preview = null; approval = false; replay = null;
      }
      if (!lookup && !monthly && !reusable && (!task?.prepared || task.reviewRestoredModel || task.weightsReleased || kind === 'image' || (task.taskPlan && task.status === 'failed')) && !approval && !replay) {
        setStatus('Getting the model ready…', 'progress');
        const setup = canPlanTasks()
          ? await api.post('/api/conversations/plan', { kind, request, instantReplyVersion:1, ...(!task && chosenModel ? { modelId: chosenModel.id } : {}), ...(!task && profiles.selected()?{profileId:profiles.selected().id}:{}), ...(!task && chosenModel?.kind === 'profile' ? { profileId: chosenModel.profileId } : {}), ...(task ? { taskId: task.id } : {}),
            ...(tuning || nextFresh || pendingGuideText || selectedGuide || profiles.input().report || attached?.kind === 'document' ? { allowInstant:false } : {}) })
          : await api.get('/api/conversations/setup' + (kind ? '?kind=' + kind : ''));
        if (stamp !== version) return;
        if (setup.error) throw Error(setup.error);
        if (setup.plan) { preview = { request, kind, plan: setup.plan, setupJobId:setup.setupJobId }; showPlan(setup.plan); }
        if (setup.instantReply !== true && (!setup.modelCached || !setup.runtimeReady) && !setup.setupJobId) {
          approval = true;
          const modelId = setup.plan?.modelId || (typeof setup.model === 'string' ? setup.model : setup.model?.id) || '';
          approvalInfo = { model: shortModel(modelId), downloadGB: setup.downloadGB ?? setup.plan?.downloadGB, reason: setup.plan?.reason || '' };
          const size = Number.isFinite(approvalInfo.downloadGB) ? `about ${approvalInfo.downloadGB.toFixed(2)} GB` : 'additional files';
          setStatus(`This chat needs a local model: ${size}. Review the download to continue.`, 'card');
          return;
        }
      }
      if (!kind && !task && !dataset) {
        if (attached) {
          setStatus('Reading the CSV on this Mac…', 'progress');
          const ready = await uploadAttached(reusable);
          if (stamp !== version) return;
          if (!ready) throw Error(attached?.error || 'The file could not be attached. Remove it and try again.');
          dataset = ready;
        } else {
          if (!chosenFile() || !/\.csv$/i.test(chosenFile().name))
            throw Error('Attach a CSV file.');
          if (chosenFile().size > CSV_LIMIT_BYTES) throw Error('This file is larger than 500 MB, the most a chat can read on this Mac.');
          setStatus('Reading the CSV on this Mac…', 'progress');
          const imported = await api.upload(chosenFile(), reusable ? undefined : { trend: true });
          if (stamp !== version) return;
          dataset = imported;
        }
      }
      const source = attached ? { name: attached.name, size: attached.size } : chosenFile() ? { name: chosenFile().name, size: chosenFile().size } : null;
      if (monthly) {
        const card = onMonthlyReport(dataset, request, attached ? [attached.file] : file.files, source);
        if (card && typeof card === 'object' && 'nodeType' in card) showFlow({ request, title: request, attachment: source, card, kind: 'monthly' });
        else reset();
        return;
      }
      if (reusable) {
        // A reusable sales model needs typed columns (numbers as numbers): the
        // file was read once, with types, for this path.
        const card = onReusableModel(dataset, request, source);
        if (card && typeof card === 'object' && 'nodeType' in card) showFlow({ request, title: request, attachment: source, card, kind: 'tool' });
        else reset();
        return;
      }
      // An attached text, code, PDF or Word file is read on this Mac once,
      // when the message is sent, and the turn refers to it by ID.
      let attachmentId = replay?.attachmentId;
      if (!replay && attached?.kind === 'document') {
        setStatus('Reading ' + attached.name + ' on this Mac…', 'progress');
        const ready = await uploadAttached(false);
        if (stamp !== version) return;
        if (!ready?.id) throw Error(attached?.error || 'The file could not be attached. Remove it and try again.');
        attachmentId = ready.id;
      }
      id ??= crypto.randomUUID();
      replay ??= {
        ...(attachmentId ? { attachmentId } : {}),
        ...profiles.input(),
        request,
        ...(['general','email'].includes(kind) ? { mode: pendingGuideText ? 'save-guide' : request === 'Save the writing style and corrections from this conversation for future updates.' ? 'save-style' : nextFresh ? 'fresh' : 'respond' } : {}),
        ...(kind
          ? { kind, ...(kind === 'email' && (!task || task.request === '') ? { incoming: incoming.value?.trim() || '' } : {}) }
          : { datasetId: task?.datasetId || dataset.id }),
        ...(pendingGuideText ? { guideText:pendingGuideText } : {}),
        ...(tuning ? { mode: tuning.mode, ...(tuning.examples ? { examples: tuning.examples } : {}) } : {}),
        ...(!task && personalChats() ? { useModelMemory:privateChoice !== true } : {}),
        ...(!task && selectedGuide ? { guideId: selectedGuide.id } : {}),
        ...(!task && chosenModel ? { modelId: chosenModel.id, ...(chosenModel.kind === 'profile' ? { profileId: chosenModel.profileId } : {}) } : {}),
        parent: task?.turns.at(-1)?.id ?? null,
        // Only a click on the setup card grants a download, for this submission
        // and its idempotent resends (replay).
        allowSetup: granted === 'setup',
        ...(lookup ? {confirmPublicLookup:true} : {}),
        ...(preview ? { planKey: preview.plan.key } : {}),
        ...(preview?.setupJobId ? {setupJobId:preview.setupJobId} : {}),
        turnId: crypto.randomUUID(),
      };
      const submittedId = id;
      submission = {id:submittedId, payload:replay, createdAt:Date.now(), state:'sending'};
      submissions.set(submittedId, submission); controls();
      const made = await api.post('/api/conversations/' + submittedId + '/turns', replay);
      if (scope !== workspaceEpoch) return;
      submission.state = 'queued'; submission.jobId = made.jobId;
      // The file now belongs to that message; the composer is ready for the next.
      if (attachmentId && attached?.kind === 'document') { attachSeq++; attached = null; clearedFiles = file.files || null; file.value = ''; }
      drafts.delete(submittedId);
      if (stamp !== version) {
        if (id === submittedId) { submitting = false; showSubmission(submittedId); controls(); }
        const latest = await api.get('/api/state');
        if (scope === workspaceEpoch) observe(latest);
        return;
      }
      job = { id: made.jobId, status: 'queued', awaiting: true };
      setupFor = replay.allowSetup ? { turnId: replay.turnId, jobId: made.jobId, model: approvalInfo?.model || '', downloadGB: approvalInfo?.downloadGB } : null;
      if (!tuning) prompt.value = '';
      fit();
      nextFresh = false;
      pendingGuideText = null;
      approval = false;
      approvalInfo = null;
      preview = null;
      replay = null;
      pending.hidden = false;
      pending.textContent = request;
      setStatus('Waiting for this Mac…', 'progress');
      const latest = await api.get('/api/state');
      if (stamp === version) observe(latest);
    } catch (error) {
      if (submission && scope === workspaceEpoch && submissions.has(submission.id)) {
        submission.state = 'unknown';
        if (id === submission.id) { submitting = false; showSubmission(id); }
        controls();
      }
      if (stamp === version) {
        if (error.message.includes('Local setup changed')) {
          approval = false; approvalInfo = null; preview = replay = null; showPlan(null);
        }
        setStatus(error.message, 'error');
      }
    } finally {
      if (stamp === version) {
        submitting = false;
        controls();
      }
    }
  });
  controls();
  return { element, content, banners, reset:resetWorkspace, newChat, selectChat, observe, open, openChatSettings: openDrawer, openContext,
    refreshCapabilities: controls, current: () => id ?? null, chosenModel: () => chosenModel,
    showFlow, inFlow: () => Boolean(flow), attach, startWithFile, setImprovementNotice, setOffline, setWelcome };
  /**
   * Offline: the companion stopped answering. message is the explanation
   * shown above the composer ('' when back online); Send stays disabled.
   */
  function setOffline(message) {
    offline = typeof message === 'string' ? message : '';
    controls();
  }
  /**
   * First run: a welcome panel on the new-chat landing, under the greeting
   * (null removes it). greetingText replaces the greeting while it shows.
   */
  function setWelcome(node, greetingText = 'What can I help with?') {
    greeting = node ? greetingText : 'What can I help with?';
    welcoming = Boolean(node);
    if (node && welcomeSlot.firstChild !== node) welcomeSlot.replaceChildren(node);
    if (!node) welcomeSlot.replaceChildren();
    controls();
  }
  /** Show (or clear, with null) the model-update notice for the open chat. */
  function setImprovementNotice(node) {
    if (node && improvementSlot.firstChild === node) return;
    improvementSlot.replaceChildren(...(node ? [node] : []));
    improvementSlot.hidden = !node;
  }
}

export { conversationWorkspace as salesConversation };
