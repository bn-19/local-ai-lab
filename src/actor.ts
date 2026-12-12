import { Actor, Persisted } from "terse-sdk/actor";

// Feedback reaches a conversation only through turnFeedback and through a
// workspace archive restore (the person's own exported ratings, decrypted and
// validated by lib/workspace-portability.mjs). Any other write (a first save,
// a stale save) cannot carry it in.
function withoutFeedback(record: any): any {
  if (record?.kind !== 'conversation' || !Array.isArray(record.turns)) return record;
  return { ...record, turns: record.turns.map((turn: any) => {
    if (!turn || typeof turn !== 'object') return turn;
    const { feedback: _dropped, replyRevision: _revision, ...rest } = turn;
    return rest;
  }) };
}

// Keep chat-wide attachment provenance even if a later write omits the
// original turn. Replies and summaries can contain material from that turn.
function hasAttachmentHistory(record: any): boolean {
  return record?.attachmentHistory === true ||
    (Array.isArray(record?.turns) && record.turns.some((turn: any) => Boolean(turn?.attachment)));
}

// A restored rating keeps only its rating and time, and a restored edited
// reply only its text and time (validated like a new edit). Edit consent
// never crosses a restore. The tuning
// exclusion is worked out again from the restored chat; an archived exclusion
// is kept too, since it can only make a reply less eligible for tuning.
// Malformed ratings and edits are dropped.
function archivedFeedback(record: any): any {
  if (record?.kind !== 'conversation' || !Array.isArray(record.turns)) return record;
  const attachmentHistory = hasAttachmentHistory(record);
  const chatExcluded = record.useModelMemory === false || Boolean(record.personalProfile) || attachmentHistory;
  return { ...record, ...(attachmentHistory ? { attachmentHistory: true } : {}), turns: record.turns.map((turn: any) => {
    if (!turn || typeof turn !== 'object' || !('feedback' in turn)) return turn;
    const { feedback, ...rest } = turn;
    const rated = feedback && ['good', 'needs-work'].includes(feedback.rating) && Number.isFinite(feedback.at);
    const edited = editableTurn(record, turn) ? validEdit(feedback?.edited, turn.answer.text) : null;
    if (!rated && !edited) return rest;
    const excluded = chatExcluded || turn.privateTurn === true || feedback?.excludedFromTuning === true;
    return { ...rest, feedback: { ...(rated ? { rating: feedback.rating, at: feedback.at } : {}), ...(edited ? { edited } : {}),
      ...(excluded ? { excludedFromTuning: true } : {}) } };
  }) };
}

// An edited reply (the person's own rewrite of a model reply). Plain text
// only: no control characters but newlines and tabs, at most EDIT_CHARS.
// Only text replies in general chats can be edited, not a saved style or
// a tuning step.
const EDIT_CHARS = 8000;
function editableTurn(task: any, turn: any): boolean {
  return task?.recipeKind === 'general' && turn?.answer?.kind === 'text' && typeof turn.answer.text === 'string' &&
    typeof turn.request === 'string' && !['save-style', 'tune', 'restore-base'].includes(turn.action);
}
function validEdit(value: any, original: string): { text: string, at: number } | null {
  if (!value || typeof value !== 'object' || typeof value.text !== 'string' || !Number.isFinite(value.at)) return null;
  const text = value.text.replace(/\r\n?/g, '\n').trim();
  if (!text || text.length > EDIT_CHARS || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(text) || text === String(original).trim()) return null;
  return { text, at: value.at };
}
// The feedback object after a change: rating and edit are independent; the
// exclusion is recomputed; nothing left means no feedback at all.
function settledFeedback(task: any, turn: any, feedback: any): any {
  const { excludedFromTuning: _old, ...rest } = feedback ?? {};
  if (!rest.rating && !rest.edited) return null;
  const excluded = turn.feedback?.excludedFromTuning === true || task.useModelMemory === false || turn.privateTurn === true || Boolean(task.personalProfile) ||
    hasAttachmentHistory(task);
  return { ...rest, ...(excluded ? { excludedFromTuning: true } : {}) };
}
// A repeat of the same rating or edit is a no-op, unless the chat has since
// gained an attachment and the stored mark does not yet exclude it from tuning.
function settled(task: any, turn: any): boolean {
  return !hasAttachmentHistory(task) || turn.feedback?.excludedFromTuning === true;
}

// Revision receipts identify only edited turns in the summary's source range.
function summarySourceEdits(turns: any[], first: number, last: number): string {
  return JSON.stringify(turns.slice(first, last + 1).flatMap(turn =>
    turn.replyRevision || turn.feedback?.edited ? [[turn.id, turn.replyRevision ?? 0]] : []));
}

// Pins and summaries belong to chatPins and chatSummary alone (redesign
// phase 5), like feedback: a reply saved from an earlier read keeps the pins
// added while it ran, and a first save cannot carry any in.
function withChatContext(previous: any, record: any): any {
  if (record?.kind !== 'conversation') return record;
  const { pins: _pins, summaries: _summaries, ...rest } = record;
  return {
    ...rest,
    ...(Array.isArray(previous?.pins) && previous.pins.length ? { pins: previous.pins } : {}),
    ...(Array.isArray(previous?.summaries) && previous.summaries.length ? { summaries: previous.summaries } : {}),
  };
}
const MAX_PINS = 20, PIN_CHARS = 500, PIN_TOTAL = 4000;
const MAX_SUMMARIES = 24, SUMMARY_CHARS = 1500;
const MAX_MEMORY = 200, MEMORY_CHARS = 300, MAX_FORGOTTEN = 20, MAX_IMPROVEMENT_ATTEMPTS = 20;
// Learned preferences (lib/learned-preferences.mjs PREFERENCE_CHARS, MAX_PREFERENCE_VERSIONS, MAX_EXAMPLES).
const PREFERENCE_CHARS = 1400, MAX_PREFERENCE_VERSIONS = 5, MAX_PREFERENCE_EXAMPLES = 200;
// "Forget that I…" can be undone for a day; after that the note is gone.
const FORGOTTEN_UNDO_MS = 24 * 60 * 60 * 1000;
// Compacted older chats (lib/memory-archive.mjs, same bounds).
const MAX_ARCHIVED_EXAMPLES = 2000, MAX_ARCHIVED_CHATS = 2000, ARCHIVE_REQUEST_CHARS = 2000, ARCHIVE_RESPONSE_CHARS = 3000;
const ARCHIVE_DIGEST_CHARS = 12000;
const ARCHIVE_SOURCES = ['edited', 'good', 'corrected', 'pinned'];
// The same string as lib/memory-archive.mjs chatSignature: a chat that changed
// since it was read is never compacted from that reading.
function chatSignature(task: any, records: any): string {
  const relevant = Object.entries(records).filter(([key]) => key.startsWith('model:') || key.startsWith('modelMemory:'));
  return JSON.stringify([task, records.memory?.settings, records.improvementSettings, relevant]);
}
function removeConversation(records: any, id: string) {
  if (records['task:' + id]?.kind !== 'conversation') throw Error('Conversation not found');
  for (const [key, record] of Object.entries<any>(records)) {
    if (!key.startsWith('job:') || record.taskId !== id) continue;
    if (['queued', 'running'].includes(record.status)) throw Error('Wait for this conversation’s job to finish.');
    delete records[key];
  }
  delete records['task:' + id];
  records['forgottenChat:' + id] = true;
}
function archivedExampleOf(value: any, chatId: string): any {
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' || !/^[0-9a-f]{32}$/.test(value.id)) return null;
  if (!ARCHIVE_SOURCES.includes(value.source) || value.chatId !== chatId) return null;
  if (typeof value.request !== 'string' || !value.request.trim() || value.request.length > ARCHIVE_REQUEST_CHARS) return null;
  if (typeof value.response !== 'string' || !value.response.trim() || value.response.length > ARCHIVE_RESPONSE_CHARS) return null;
  return { id: value.id, request: value.request, response: value.response, source: value.source, chatId,
    turnId: typeof value.turnId === 'string' ? value.turnId : null, at: Number.isFinite(value.at) ? value.at : 0,
    ...(value.scopeVerified === true ? { scopeVerified: true } : {}),
    ...(value.editDerived === true || value.source === 'edited' ? { editDerived: true } : {}),
    ...(typeof value.consent === 'string' ? { consent: value.consent } : {}) };
}
function archivedChatOf(value: any): any {
  if (!value || typeof value !== 'object' || !uuidPattern.test(String(value.chatId))) return null;
  if (JSON.stringify(value).length > ARCHIVE_DIGEST_CHARS) return null;
  return value;
}
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BACKGROUND_KINDS = ['model-check', 'profile-adapt', 'chat-summary', 'model-improve'];
const emptyMemory = () => ({ items: [], settings: { useAcrossModels: true, learnFromUse: true, learnAcrossModels: false, compactOlderChats: false, keepChatsDays: 30, modelsWithoutAboutYou: [], dismissedSuggestions: [] } });

// Match the exact records that authorized derived memory before the same
// Project assignment publishes a reply, guide, or weight version.
function matchesMemorySources(records: any, guard: any): boolean {
  const modelSettings = Object.keys(records).filter(key => key.startsWith('model:') || key.startsWith('modelMemory:')).sort();
  return Array.isArray(guard?.values) && JSON.stringify(guard.modelSettings) === JSON.stringify(modelSettings) &&
    guard.values.every(([key, expected]: [string, string | null]) => (JSON.stringify(records[key]) ?? null) === expected);
}

// Single persisted assignment makes every state transition atomic.
export class Project extends Actor {
  @Persisted private state = "{}";
  async read(): Promise<string> {
    return this.state;
  }
  async eraseAccount(): Promise<string> {
    const records=JSON.parse(this.state);
    if(Object.entries<any>(records).some(([key,value])=>key.startsWith('job:') && ['queued','running'].includes(value.status)))throw Error('Wait for account jobs to finish.');
    // Keep the release journal and its references only while files still need cleanup.
    this.state = records.accountDeletion
      ? JSON.stringify(Object.fromEntries(Object.entries(records).filter(([key]) => key.startsWith('storageRef:') || key === 'accountDeletion')))
      : '{}';
    return 'ok';
  }
  async put(key: string, value: string, memoryGuard?: string): Promise<string> {
    const state = JSON.parse(this.state);
    if (memoryGuard != null && (state.accountDeletion || !matchesMemorySources(state, JSON.parse(memoryGuard))))
      throw Error('Chat memory changed during this reply. Try again with the current memory settings.');
    const next = JSON.parse(value);
    const taskId = key.startsWith('task:') ? key.slice(5) : key.startsWith('job:') ? next?.taskId : null;
    if (taskId && state['forgottenChat:' + taskId]) throw Error('This conversation was deleted.');
    // Memory changes only through memoryChange (validated there).
    if (key === 'memory') throw Error('Change memory through its own endpoint.');
    if (key === 'memoryArchive') throw Error('Change older chats through their own endpoint.');
    // Improvement records change only through improvementChange (one update each).
    if (key.startsWith('improvement:')) throw Error('Change improvement through its own endpoint.');
    // Feedback belongs to turnFeedback alone. A reply saved from an earlier read
    // keeps the ratings given while it ran instead of erasing them.
    const previous = key.startsWith('task:') ? state[key] : null;
    let record = key.startsWith('task:') ? withChatContext(previous, withoutFeedback(next)) : next;
    if (previous?.kind === 'conversation' && record?.kind === 'conversation' && Array.isArray(record.turns)) {
      const earlier = new Map<string, any>((previous.turns ?? []).map((turn: any) => [turn.id, turn]));
      record = { ...record, turns: record.turns.map((turn: any) => {
        const saved = earlier.get(turn?.id);
        return { ...turn, ...(saved?.feedback ? { feedback: saved.feedback } : {}),
          ...(saved?.replyRevision ? { replyRevision: saved.replyRevision } : {}), ...(saved?.sharedMemory ? { sharedMemory: true } : {}) };
      }) };
    }
    if (record?.kind === 'conversation' && (hasAttachmentHistory(previous) || hasAttachmentHistory(record)))
      record = { ...record, attachmentHistory: true };
    state[key] = record;
    this.state = JSON.stringify(state);
    return this.state;
  }
  // Good / Needs work on one saved reply, in one persisted assignment. The same
  // rating again is a no-op (it keeps its first time); null clears it. An
  // input with `edited` instead sets ({text, at}) or clears (null) the
  // person's rewrite of the reply; a rating and an edit are kept apart, so
  // changing one never drops the other. Saving the original text clears it.
  async turnFeedback(id: string, turnId: string, input: string): Promise<string> {
    const records = JSON.parse(this.state), key = 'task:' + id, task = records[key];
    const parsed = JSON.parse(input);
    const editing = parsed && typeof parsed === 'object' && Object.hasOwn(parsed, 'edited');
    const { rating, at } = parsed ?? {};
    if (!editing && (!['good', 'needs-work', null].includes(rating) || (rating !== null && !Number.isFinite(at))))
      throw Error('Invalid feedback.');
    if (editing && parsed.edited !== null && (typeof parsed.edited?.text !== 'string' || !Number.isFinite(parsed.edited?.at)))
      throw Error('Invalid feedback.');
    if (records['forgottenChat:' + id] || task?.kind !== 'conversation') throw Error('Conversation not found.');
    const index = (task.turns ?? []).findIndex((turn: any) => turn?.id === turnId);
    if (index < 0) throw Error('Message not found.');
    const turn = task.turns[index];
    let next: any;
    const editReceipt = (saved: any) => JSON.stringify({
      feedback: saved.feedback ?? null, replyRevision: saved.replyRevision ?? 0,
    });
    if (editing) {
      if (!editableTurn(task, turn)) throw Error('Only a text reply in a chat can be edited.');
      const { edited: _previous, ...rest } = turn.feedback ?? {};
      if (parsed.edited === null || parsed.edited.text.replace(/\r\n?/g, '\n').trim() === turn.answer.text.trim()) {
        if (!turn.feedback?.edited) return editReceipt(turn);
        next = rest;
      } else {
        const edited = validEdit(parsed.edited, turn.answer.text);
        if (!edited) throw Error('Invalid edited reply.');
        // The same text again keeps its first time.
        if (turn.feedback?.edited?.text === edited.text && settled(task, turn)) return editReceipt(turn);
        const settings = records.improvementSettings;
        const consent = settings?.paused === false && typeof settings.scheduleConsent === 'string' && typeof settings.editConsent === 'string' &&
          parsed.edited.consent === settings.editConsent && task.useModelMemory !== false && turn.privateTurn !== true &&
          !task.personalProfile && !hasAttachmentHistory(task) && turn.feedback?.excludedFromTuning !== true ? settings.editConsent : null;
        next = { ...rest, edited: turn.feedback?.edited?.text === edited.text ? turn.feedback.edited :
          { ...edited, ...(consent ? { consent } : {}) } };
      }
    } else if (rating === null) {
      if (!turn.feedback?.rating) return JSON.stringify(turn.feedback ?? null);
      const { rating: _rating, at: _at, ...rest } = turn.feedback;
      next = rest;
    } else if (turn.feedback?.rating === rating && settled(task, turn)) {
      return JSON.stringify(turn.feedback);
    } else {
      // Private chats and private turns never feed tuning (redesign phase 6);
      // the mark is stored with the rating so later readers need not re-derive it.
      next = { ...turn.feedback, rating, at: turn.feedback?.rating === rating ? turn.feedback.at : at };
    }
    const feedback = settledFeedback(task, turn, next);
    const { feedback: _cleared, ...rest } = turn;
    const replyChanged = editing && (turn.feedback?.edited?.text ?? null) !== (feedback?.edited?.text ?? null);
    task.turns[index] = { ...rest, ...(feedback ? { feedback } : {}),
      ...(replyChanged ? { replyRevision: (turn.replyRevision ?? 0) + 1 } : {}) };
    if (replyChanged && Array.isArray(task.summaries)) {
      const positions = new Map(task.turns.map((item: any, i: number) => [item.id, i]));
      task.summaries = task.summaries.filter((item: any) => {
        const first = positions.get(item.fromTurnId), last = positions.get(item.toTurnId);
        return typeof first === 'number' && typeof last === 'number' && (index < first || index > last);
      });
    }
    this.state = JSON.stringify(records);
    return editing ? editReceipt(task.turns[index]) : JSON.stringify(feedback);
  }
  // A restore publishes every record and its receipt in one persisted assignment.
  // Clearing the ticket also fences a delayed commit after rollback or restart.
  async workspaceRestore(action: string, ticket: string, receipt: string, input: string): Promise<string> {
    const state = JSON.parse(this.state), key = 'workspaceImport:' + receipt;
    if (state[key]) return 'committed';
    if (action === 'begin') {
      state.workspaceImportPending = ticket;
    } else if (action === 'abort') {
      if (state.workspaceImportPending !== ticket) return 'aborted';
      delete state.workspaceImportPending;
    } else if (action === 'commit' && state.workspaceImportPending === ticket) {
      for (const [name, record] of Object.entries<any>(JSON.parse(input))) {
        if (name === 'memory') {
          // Restored memory joins what this account already has: settings and
          // existing items stay first. If new notes exceed capacity, the
          // restore must fail instead of silently dropping saved notes.
          const current = state.memory ?? emptyMemory();
          const texts = new Set(current.items.filter((item: any) => item.scope === 'global').map((item: any) => item.text.toLowerCase()));
          const ids = new Set(current.items.map((item: any) => item.id));
          const added: any[] = [];
          for (const item of Array.isArray(record?.items) ? record.items : []) {
            if (!item || typeof item.text !== 'string' || item.scope !== 'global' || ids.has(item.id) || texts.has(item.text.toLowerCase())) continue;
            ids.add(item.id); texts.add(item.text.toLowerCase()); added.push(item);
          }
          if (current.items.length + added.length > MAX_MEMORY)
            throw Error('This account has too many saved notes to restore all notes. Free some space and retry.');
          state.memory = { ...current, items: [...current.items, ...added] };
          continue;
        }
        if (name === 'memoryArchive') {
          // Restored older chats join what this account already has; nothing
          // saved here is replaced, and a restore that would not fit fails.
          const current = state.memoryArchive ?? { examples: [], chats: [], lastPassAt: 0 };
          const chatIds = new Set((current.chats ?? []).map((chat: any) => chat?.chatId));
          const exampleIds = new Set((current.examples ?? []).map((example: any) => example?.id));
          const chats = (Array.isArray(record?.chats) ? record.chats : []).map(archivedChatOf).filter((chat: any) => chat && !chatIds.has(chat.chatId));
          const known = new Set([...chatIds, ...chats.map((chat: any) => chat.chatId)]);
          const examples = (Array.isArray(record?.examples) ? record.examples : [])
            .map((example: any) => known.has(example?.chatId) ? archivedExampleOf(example, example.chatId) : null)
            .filter((example: any) => example && !exampleIds.has(example.id));
          if ((current.chats ?? []).length + chats.length > MAX_ARCHIVED_CHATS || (current.examples ?? []).length + examples.length > MAX_ARCHIVED_EXAMPLES)
            throw Error('This account has too many older chats kept to restore them all. Delete some and retry.');
          state.memoryArchive = { ...current, chats: [...(current.chats ?? []), ...chats], examples: [...(current.examples ?? []), ...examples] };
          continue;
        }
        if (Object.hasOwn(state, name) && !/^(modelMemory:|selectedAdapter:|storageRef:|recipe$)/.test(name))
          throw Error('Workspace record already exists.');
        state[name] = name.startsWith('task:') ? archivedFeedback(record) : record;
      }
      state[key] = true;
      delete state.workspaceImportPending;
    } else throw Error('Workspace restore ticket is no longer active.');
    this.state = JSON.stringify(state);
    return action === 'commit' ? 'committed' : action === 'abort' ? 'aborted' : 'pending';
  }
  // Pins on one chat: add (idempotent by id, and by the same text) or remove
  // (idempotent). Input is validated again in lib/chat-pins.mjs.
  async chatPins(id: string, input: string): Promise<string> {
    const records = JSON.parse(this.state), key = 'task:' + id, task = records[key];
    if (records['forgottenChat:' + id] || task?.kind !== 'conversation') throw Error('Conversation not found.');
    const change = JSON.parse(input), pins = Array.isArray(task.pins) ? task.pins : [];
    if (change.action === 'remove') {
      task.pins = pins.filter((pin: any) => pin.id !== change.id);
    } else if (change.action === 'add') {
      const pin = change.pin;
      if (!pin || !uuidPattern.test(pin.id) || typeof pin.text !== 'string' || !pin.text.trim() || pin.text.length > PIN_CHARS)
        throw Error('Invalid pin.');
      const same = pins.find((item: any) => item.id === pin.id || item.text === pin.text);
      if (same) return JSON.stringify({ pin: same, pins });
      if (pins.length >= MAX_PINS) throw Error('This chat has 20 pins. Remove one first.');
      if (pins.reduce((sum: number, item: any) => sum + item.text.length, 0) + pin.text.length > PIN_TOTAL)
        throw Error('Pins in this chat are full. Remove one first.');
      task.pins = [...pins, pin];
    } else throw Error('Invalid pin change.');
    if (!task.pins.length) delete task.pins;
    this.state = JSON.stringify(records);
    return JSON.stringify({ pin: change.action === 'add' ? change.pin : null, pins: task.pins ?? [] });
  }
  // A rolling summary for one range of turns; the same range is kept once.
  async chatSummary(id: string, input: string): Promise<string> {
    const records = JSON.parse(this.state), key = 'task:' + id, task = records[key];
    if (records['forgottenChat:' + id] || task?.kind !== 'conversation') throw Error('Conversation not found.');
    const summary = JSON.parse(input);
    if (!summary || !uuidPattern.test(summary.id) || typeof summary.text !== 'string' || !summary.text.trim() ||
        summary.text.length > SUMMARY_CHARS || !Number.isInteger(summary.from) || !Number.isInteger(summary.to) || summary.from < 1 || summary.to < summary.from)
      throw Error('Invalid summary.');
    // from/to are positions in the history the reply packed; the turn ids
    // must still be in this chat, in order.
    const ids = (task.turns ?? []).map((turn: any) => turn.id);
    const first = ids.indexOf(summary.fromTurnId), last = ids.indexOf(summary.toTurnId);
    const stamp = summarySourceEdits(task.turns ?? [], first, last);
    if (first < 0 || last < first || (summary.sourceEdits ?? '[]') !== stamp)
      throw Error('This chat changed before the summary finished.');
    const summaries = Array.isArray(task.summaries) ? task.summaries : [];
    const isRange = (item: any) => item.fromTurnId === summary.fromTurnId && item.toTurnId === summary.toTurnId;
    const same = summaries.find((item: any) => isRange(item) && (item.sourceEdits ?? '[]') === stamp);
    if (same) return JSON.stringify(same);
    task.summaries = [...summaries.filter((item: any) => !isRange(item)), summary].sort((a: any, b: any) => a.from - b.from).slice(-MAX_SUMMARIES);
    this.state = JSON.stringify(records);
    return JSON.stringify(summary);
  }
  // About you and model memory (redesign phase 5), one record, one assignment
  // per change. Items are data the person can see, edit and delete; they are
  // validated in lib/memory.mjs and bounded again here.
  async memoryChange(input: string): Promise<string> {
    const records = JSON.parse(this.state), change = JSON.parse(input);
    const memory = records.memory ?? emptyMemory();
    const valid = (text: any) => typeof text === 'string' && text.trim() && text.length <= MEMORY_CHARS;
    let result: any = null;
    if (change.action === 'add') {
      const item = change.item;
      if (!item || !uuidPattern.test(item.id) || !valid(item.text) || !['global', 'model'].includes(item.scope)) throw Error('Invalid memory.');
      const same = memory.items.find((other: any) => other.id === item.id ||
        (other.text.toLowerCase() === item.text.toLowerCase() && other.scope === item.scope && (other.modelId ?? null) === (item.modelId ?? null)));
      if (same) return JSON.stringify({ item: same, added: false });
      if (memory.items.length >= MAX_MEMORY) throw Error('Memory is full (200 items). Delete some first.');
      memory.items = [...memory.items, item];
      result = { item, added: true };
    } else if (change.action === 'update') {
      const index = memory.items.findIndex((item: any) => item.id === change.id);
      if (index < 0) throw Error('Memory not found.');
      if (!valid(change.text)) throw Error('Invalid memory.');
      memory.items[index] = { ...memory.items[index], text: change.text, updatedAt: change.at };
      result = { item: memory.items[index] };
    } else if (change.action === 'delete') {
      memory.items = memory.items.filter((item: any) => item.id !== change.id);
      result = { deleted: true };
    } else if (change.action === 'forget') {
      // "Forget that I…": the items matching the phrase the person gave. They
      // wait in a short Undo list until restored, replaced or Delete all.
      const ids = Array.isArray(change.ids) ? change.ids : [];
      const removed = memory.items.filter((item: any) => ids.includes(item.id));
      memory.items = memory.items.filter((item: any) => !ids.includes(item.id));
      const now = Number.isFinite(change.at) ? change.at : 0;
      const trash = (Array.isArray(memory.recentlyForgotten) ? memory.recentlyForgotten : [])
        .filter((entry: any) => Number.isFinite(entry?.at) && now - entry.at < FORGOTTEN_UNDO_MS);
      memory.recentlyForgotten = [...trash.filter((entry: any) => !ids.includes(entry?.item?.id)),
        ...removed.map((item: any) => ({ item, at: Number.isFinite(change.at) ? change.at : 0, ...(uuidPattern.test(String(change.turnId)) ? { turnId: change.turnId } : {}) }))].slice(-MAX_FORGOTTEN);
      result = { removed: removed.map((item: any) => item.id) };
    } else if (change.action === 'restore') {
      // Undo of "Forget that I…": back with the same id, once.
      const ids = Array.isArray(change.ids) ? change.ids : [];
      // Only within the Undo window; older entries are gone for good.
      const now = Number.isFinite(change.at) ? change.at : 0;
      const trash = (Array.isArray(memory.recentlyForgotten) ? memory.recentlyForgotten : [])
        .filter((entry: any) => Number.isFinite(entry?.at) && now - entry.at < FORGOTTEN_UNDO_MS);
      const restored: any[] = [];
      for (const entry of trash) {
        const item = entry?.item;
        if (!item || !ids.includes(item.id) || memory.items.some((other: any) => other.id === item.id)) continue;
        if (memory.items.length >= MAX_MEMORY) throw Error('Memory is full (200 items). Delete some first.');
        memory.items = [...memory.items, item];
        restored.push(item);
      }
      memory.recentlyForgotten = trash.filter((entry: any) => !ids.includes(entry?.item?.id));
      result = { restored };
    } else if (change.action === 'dismiss-forgotten') {
      // The "Forgot …" chip was dismissed: those notes can no longer be restored.
      const ids = Array.isArray(change.ids) ? change.ids : [];
      memory.recentlyForgotten = (Array.isArray(memory.recentlyForgotten) ? memory.recentlyForgotten : []).filter((entry: any) => !ids.includes(entry?.item?.id));
      result = { dismissed: ids.length };
    } else if (change.action === 'clear') {
      memory.items = [];
      memory.recentlyForgotten = [];
      if (records.memoryArchive) records.memoryArchive = { ...records.memoryArchive, chats: [], examples: [] };
      result = { deleted: true };
    } else if (change.action === 'settings') {
      const previousConsent = memory.settings?.learnAcrossModels === true ? memory.settings.learnAcrossModelsConsent : null;
      const { learnAcrossModelsConsent: _untrustedConsent, ...settings } = change.settings ?? {};
      memory.settings = { ...memory.settings, ...settings };
      if (typeof settings.learnAcrossModels === 'boolean') {
        if (settings.learnAcrossModels) {
          memory.settings.learnAcrossModelsConsent = uuidPattern.test(previousConsent ?? '') ? previousConsent : change.consent;
          if (!uuidPattern.test(memory.settings.learnAcrossModelsConsent ?? '')) throw Error('Confirm learning across models in Settings.');
        } else {
          delete memory.settings.learnAcrossModelsConsent;
          // Archived earlier versions remain visible. They cannot be selected after revocation.
          for (const [key, model] of Object.entries<any>(records)) {
            if (!key.startsWith('improvement:') || !model) continue;
            if (model.versions?.find((version: any) => version.number === model.current)?.crossModelConsent) {
              model.current = 1;
              model.notice = null;
            }
            const prefs = model.preferences;
            if (prefs?.versions?.find((version: any) => version.number === prefs.current)?.crossModelConsent) prefs.current = 0;
          }
        }
      }
      result = { settings: memory.settings };
    } else throw Error('Invalid memory change.');
    records.memory = memory;
    this.state = JSON.stringify(records);
    return JSON.stringify(result);
  }
  // Compacted older chats (memory layer 2, lib/memory-archive.mjs): one
  // record per account, one assignment per change. archive-chat keeps a
  // chat's eligible exchanges and digest, and deletes the unchanged chat
  // in the same persisted Project update.
  async archiveChange(input: string): Promise<string> {
    const records = JSON.parse(this.state), change = JSON.parse(input);
    const saved = records.memoryArchive && typeof records.memoryArchive === 'object' ? records.memoryArchive : {};
    const archive: any = { lastPassAt: 0, ...saved, examples: Array.isArray(saved.examples) ? saved.examples : [], chats: Array.isArray(saved.chats) ? saved.chats : [] };
    let result: any = null;
    if (change.action === 'archive-chat') {
      const chat = archivedChatOf(change.chat);
      if (!chat) throw Error('Invalid older chat.');
      const task = records['task:' + chat.chatId];
      if (task?.kind !== 'conversation' || records['forgottenChat:' + chat.chatId]) return JSON.stringify({ archived: false, reason: 'gone' });
      if (task.useModelMemory === false || task.personalProfile) return JSON.stringify({ archived: false, reason: 'private' });
      const protection = JSON.stringify(Object.entries<any>(records).filter(([key]) => key.startsWith('task:')).map(([key, item]) =>
        [key, item.modelId, item.formerModel?.id, item.createdAt, item.turns?.map((turn: any) => turn.at)]));
      if (records.accountDeletion || protection !== change.protection ||
          chat.schemaVersion !== 3 || !records.memory?.settings?.compactOlderChats ||
          !uuidPattern.test(String(records.memory.settings.compactConsent)) ||
          !Number.isFinite(change.cutoff) || !Number.isFinite(task.createdAt) ||
          Math.max(task.createdAt, ...((task.turns ?? []).map((turn: any) => Number(turn.at) || 0))) >= change.cutoff ||
          records[chat.memoryScope]?.enabled === false || task.attachmentHistory ||
          task.turns?.some((turn: any) => turn.attachment) || !['general', 'email'].includes(task.recipeKind) ||
          chatSignature(task, records) !== change.signature) return JSON.stringify({ archived: false, reason: 'changed' });
      if (Object.entries<any>(records).some(([key, job]) => key.startsWith('job:') && job?.taskId === chat.chatId && ['queued', 'running'].includes(job.status)))
        return JSON.stringify({ archived: false, reason: 'busy' });
      const input = Array.isArray(change.examples) ? change.examples : [];
      const examples = input.map((example: any) => archivedExampleOf(example, chat.chatId));
      if (examples.some((example: any) => !example)) throw Error('Invalid kept exchange.');
      archive.examples = archive.examples.filter((example: any) => example.chatId !== chat.chatId);
      const ids = new Set(archive.examples.map((example: any) => example?.id));
      const added = examples.filter((example: any) => !ids.has(example.id));
      const others = archive.chats.filter((item: any) => item?.chatId !== chat.chatId);
      // Full: the chat stays as it is rather than losing anything.
      if (others.length + 1 > MAX_ARCHIVED_CHATS || archive.examples.length + added.length > MAX_ARCHIVED_EXAMPLES)
        return JSON.stringify({ archived: false, reason: 'full' });
      archive.chats = [...others, chat];
      archive.examples = [...archive.examples, ...added];
      removeConversation(records, chat.chatId);
      archive.cleanupChatIds = [...new Set([...(archive.cleanupChatIds ?? []), chat.chatId])];
      result = { archived: true, examples: added.length };
    } else if (change.action === 'cleaned-chat') {
      archive.cleanupChatIds = (archive.cleanupChatIds ?? []).filter((id: string) => id !== change.chatId);
      result = { cleaned: true };
    } else if (change.action === 'delete-example') {
      archive.examples = archive.examples.filter((example: any) => example?.id !== change.id);
      result = { deleted: true };
    } else if (change.action === 'delete-chat' || change.action === 'forget-chat') {
      // Delete an older chat's summary and everything kept from it; also run
      // when a chat is deleted by hand, so nothing of it stays behind.
      archive.chats = archive.chats.filter((chat: any) => chat?.chatId !== change.chatId);
      archive.examples = archive.examples.filter((example: any) => example?.chatId !== change.chatId);
      result = { deleted: true };
    } else if (change.action === 'pass') {
      if (!Number.isFinite(change.at)) throw Error('Invalid pass time.');
      archive.lastPassAt = change.at;
      result = { lastPassAt: change.at };
    } else throw Error('Invalid older chats change.');
    records.memoryArchive = archive;
    this.state = JSON.stringify(records);
    return JSON.stringify(result);
  }
  // Background improvement (redesign phase 6): every change to one model's
  // `improvement:<id>` record is one assignment here, so a finishing run, a
  // storage release, Go back and Pause never overwrite each other. Inputs
  // come from lib/model-improvement.mjs and are bounded again here.
  async improvementChange(modelId: string, input: string): Promise<string> {
    if (!uuidPattern.test(String(modelId))) throw Error('Model not found.');
    const records = JSON.parse(this.state), key = 'improvement:' + modelId, change = JSON.parse(input);
    const saved = records[key] && typeof records[key] === 'object' ? records[key] : {};
    const list = (value: any) => Array.isArray(value) ? value : [];
    const record: any = { modelId, paused: false, current: 1, notice: null, ...saved,
      versions: list(saved.versions), attempts: list(saved.attempts) };
    const items = list(saved.release?.items);
    const done = saved.release?.done && typeof saved.release.done === 'object' ? { ...saved.release.done } : {};
    const releaseOf = (value: any) => list(value).filter((item: any) => item && typeof item.artifactId === 'string' && item.artifactId)
      .map((item: any) => ({ artifactId: item.artifactId, reason: String(item.reason || ''), ...(item.jobId ? { jobId: String(item.jobId) } : {}),
        ...(Number.isInteger(item.version) ? { version: item.version } : {}) }));
    const attemptOf = (value: any) => value && typeof value === 'object' && typeof value.outcome === 'string' && Number.isFinite(value.at) ? value : null;
    let result: any = null;
    const versionAllowed = (version: any) => !version?.crossModelConsent ||
      (records.memory?.settings?.learnAcrossModels === true && records.memory.settings.learnAcrossModelsConsent === version.crossModelConsent);
    const archiveSourcesValid = () => !list(change.sourceChatIds).includes('memory-archive') ||
      (Array.isArray(change.archiveSources) && change.archiveSources.length > 0 && change.archiveSources.every((source: any) => {
        const example = list(records.memoryArchive?.examples).find((entry: any) => entry.id === source.id && entry.chatId === source.chatId);
        const chat = list(records.memoryArchive?.chats).find((entry: any) => entry.chatId === source.chatId);
        return example && chat?.schemaVersion === 3 && !chat.imported && records['forgottenChat:' + source.chatId] &&
          records[chat.memoryScope]?.enabled !== false &&
          (!(example.editDerived || example.source === 'edited') ||
           (source.editConsent && source.editConsent === example.consent && records.improvementSettings?.paused === false &&
            uuidPattern.test(records.improvementSettings?.scheduleConsent ?? '') && records.improvementSettings.editConsent === source.editConsent));
      }));
    if (['promote', 'preferences-add'].includes(change.action) && change.memoryGuard &&
        (records.accountDeletion || !matchesMemorySources(records, change.memoryGuard))) return JSON.stringify({ conflict: 'sources' });
    if (change.action === 'attempt') {
      // A run that did not become a version: failed, stopped, kept the current
      // one or was discarded. counted runs wait the minimum interval.
      const attempt = attemptOf(change.attempt);
      if (!attempt) throw Error('Invalid improvement attempt.');
      if (record.attempts.some((item: any) => item?.jobId && item.jobId === attempt.jobId)) return JSON.stringify({ record: { ...record, release: { items, done } }, duplicate: true });
      record.attempts = [...record.attempts, attempt].slice(-MAX_IMPROVEMENT_ATTEMPTS);
      if (change.counted === true) record.lastCompletedAt = attempt.at;
      record.release = { items: [...items, ...releaseOf(change.release)], done };
    } else if (change.action === 'promote') {
      const attempt = attemptOf(change.attempt), version = change.version;
      if (!attempt || !version || !Number.isInteger(version.number) || version.number < 2) throw Error('Invalid improvement version.');
      if (version.crossModelConsent && (records.memory?.settings?.learnAcrossModels !== true ||
          records.memory.settings.learnAcrossModelsConsent !== version.crossModelConsent)) return JSON.stringify({ conflict: 'sources' });
      // The chats the candidate learned from: a chat deleted (or gone) since
      // the run's last check means the candidate is never kept.
      if (!Array.isArray(change.sourceChatIds) || !change.sourceChatIds.length || change.sourceChatIds.length > 1000) throw Error('Invalid improvement sources.');
      if (!archiveSourcesValid() || change.sourceChatIds.some((chatId: any) => typeof chatId !== 'string' || !chatId || (chatId === 'memory-archive' ? !records.memoryArchive?.examples?.length : (records['forgottenChat:' + chatId] || records['task:' + chatId]?.kind !== 'conversation'))))
        return JSON.stringify({ conflict: 'sources', record: { ...record, release: { items, done } } });
      if (record.current !== change.startVersion) return JSON.stringify({ conflict: true, record: { ...record, release: { items, done } } });
      if (record.versions.some((item: any) => item?.number === version.number || (item?.jobId && item.jobId === version.jobId)))
        return JSON.stringify({ duplicate: true, record: { ...record, release: { items, done } } });
      // Older versions beyond the person's limit (never the new current one)
      // are retired: unusable at once, their files freed by the release journal.
      const keep = Math.min(5, Math.max(1, Number(records.improvementSettings?.keepVersions) || 2));
      const versions = [...record.versions, version];
      const older = versions.filter((item: any) => item.number !== version.number && item.status === 'kept' && item.binding).sort((a: any, b: any) => b.number - a.number);
      const retire = older.slice(keep), retired = new Set(retire.map((item: any) => item.number));
      const artifacts = change.artifacts && typeof change.artifacts === 'object' ? change.artifacts : {};
      const artifactOf = (item: any) => typeof artifacts[item.jobId] === 'string' && artifacts[item.jobId] ? artifacts[item.jobId] : null;
      record.versions = versions.map((item: any) => !retired.has(item.number) ? item
        : { ...item, status: artifactOf(item) ? 'removing' : 'removed', retiredAt: attempt.at, binding: null, artifact: artifactOf(item) });
      record.current = version.number;
      record.lastCompletedAt = attempt.at;
      record.attempts = [...record.attempts, attempt].slice(-MAX_IMPROVEMENT_ATTEMPTS);
      record.release = { items: [...items, ...retire.filter(artifactOf).map((item: any) => ({ artifactId: artifactOf(item), version: item.number, jobId: item.jobId, reason: 'older-version' }))], done };
      record.notice = change.notice && typeof change.notice === 'object' ? change.notice : null;
      result = { retired: [...retired] };
    } else if (change.action === 'released') {
      // Files a release freed: recorded once per artifact; versions retired with
      // that artifact become removed with the bytes actually reclaimed.
      const freed = list(change.released).filter((item: any) => item && typeof item.artifactId === 'string' && !done[item.artifactId]);
      for (const item of freed) done[item.artifactId] = { reclaimedBytes: Number(item.reclaimedBytes) || 0, deleted: item.deleted === true, at: Number(item.at) || 0 };
      const bytes = new Map(freed.map((item: any) => [item.artifactId, Number(item.reclaimedBytes) || 0]));
      record.versions = record.versions.map((item: any) => item?.status === 'removing' && bytes.has(item.artifact)
        ? { ...item, status: 'removed', removedAt: done[item.artifact].at, freedBytes: bytes.get(item.artifact) } : item);
      record.release = { items, done };
    } else if (change.action === 'use') {
      const number = change.number;
      if (!Number.isInteger(number) || number < 1) throw Error('Version not found.');
      if (number !== 1) {
        const version = record.versions.find((item: any) => item?.number === number);
        if (!version || version.status !== 'kept' || !version.binding) throw Error('That version is no longer on this Mac.');
        if (!versionAllowed(version)) throw Error('This version learned across models under an earlier permission.');
      }
      if (record.current !== number) { record.current = number; record.switchedAt = Number(change.at) || 0; record.notice = null; }
      record.release = { items, done };
    } else if (change.action === 'pause') {
      if (typeof change.paused !== 'boolean') throw Error('Choose on or off.');
      record.paused = change.paused;
      record.release = { items, done };
    } else if (typeof change.action === 'string' && change.action.startsWith('preferences-')) {
      // Learned preferences (lib/learned-preferences.mjs): a short guide per
      // model, versioned. The text was checked there and is bounded again here.
      const savedPreferences = saved.preferences && typeof saved.preferences === 'object' ? saved.preferences : {};
      const preferences: any = { current: 0, off: false, ...savedPreferences,
        versions: list(savedPreferences.versions), attempts: list(savedPreferences.attempts) };
      const unchanged = () => JSON.stringify({ duplicate: true, record: { ...record, release: { items, done } } });
      if (change.action === 'preferences-attempt') {
        const attempt = attemptOf(change.attempt);
        if (!attempt) throw Error('Invalid improvement attempt.');
        if (preferences.attempts.some((item: any) => item?.jobId && item.jobId === attempt.jobId)) return unchanged();
        preferences.attempts = [...preferences.attempts, attempt].slice(-MAX_IMPROVEMENT_ATTEMPTS);
        if (change.counted === true) preferences.lastCompletedAt = attempt.at;
      } else if (change.action === 'preferences-add') {
        if (preferences.off || (change.expectedCurrent !== undefined && change.expectedCurrent !== preferences.current))
          return JSON.stringify({ conflict: 'preferences' });
        const attempt = attemptOf(change.attempt), version = change.version;
        if (!attempt || !version || typeof version.text !== 'string' || !version.text.trim() || version.text.length > PREFERENCE_CHARS ||
            !Number.isInteger(version.exampleCount) || version.exampleCount < 1 || !Number.isFinite(version.createdAt))
          throw Error('Invalid learned preferences.');
        if (!Array.isArray(change.sourceChatIds) || !change.sourceChatIds.length || change.sourceChatIds.length > 1000) throw Error('Invalid improvement sources.');
        if (!archiveSourcesValid() || change.sourceChatIds.some((chatId: any) => typeof chatId !== 'string' || !chatId || (chatId === 'memory-archive' ? !records.memoryArchive?.examples?.length : (records['forgottenChat:' + chatId] || records['task:' + chatId]?.kind !== 'conversation'))))
          return JSON.stringify({ conflict: 'sources', record: { ...record, release: { items, done } } });
        if (preferences.versions.some((item: any) => item?.jobId && item.jobId === version.jobId)) return unchanged();
        if (version.crossModelConsent && (records.memory?.settings?.learnAcrossModels !== true ||
            records.memory.settings.learnAcrossModelsConsent !== version.crossModelConsent)) return JSON.stringify({ conflict: 'sources' });
        const number = Math.max(0, ...preferences.versions.map((item: any) => Number(item?.number) || 0)) + 1;
        const sources = version.sources && typeof version.sources === 'object' ? Object.fromEntries(['good', 'corrected', 'pinned']
          .map(source => [source, Number.isInteger(version.sources[source]) ? version.sources[source] : 0])) : {};
        preferences.versions = [...preferences.versions, { number, text: version.text, exampleCount: version.exampleCount, sources,
          exampleIds: list(version.exampleIds).filter((item: any) => typeof item === 'string').slice(-MAX_PREFERENCE_EXAMPLES),
          createdAt: version.createdAt, jobId: String(version.jobId || ''), previousNumber: preferences.current || null,
          ...(version.crossModelConsent ? { crossModelConsent: version.crossModelConsent } : {}) }].slice(-MAX_PREFERENCE_VERSIONS);
        preferences.current = number;
        preferences.lastCompletedAt = attempt.at;
        preferences.attempts = [...preferences.attempts, attempt].slice(-MAX_IMPROVEMENT_ATTEMPTS);
        result = { number };
      } else if (change.action === 'preferences-use') {
        if (!Number.isInteger(change.number) || !preferences.versions.some((item: any) => item?.number === change.number))
          throw Error('That version of your learned preferences is no longer kept.');
        if (!versionAllowed(preferences.versions.find((version: any) => version.number === change.number)))
          throw Error('This guide learned across models under an earlier permission.');
        preferences.current = change.number;
        preferences.off = false;
      } else if (change.action === 'preferences-off') {
        if (typeof change.off !== 'boolean') throw Error('Choose on or off.');
        preferences.off = change.off;
      } else throw Error('Invalid improvement change.');
      record.preferences = preferences;
      record.release = { items, done };
    } else if (change.action === 'offer') {
      if (change.answer !== 'not-now' || !Number.isFinite(change.at)) throw Error('Choose Not now here.');
      if (record.offer?.answer === 'not-now') return JSON.stringify({ record });
      record.offer = { answer: change.answer, at: change.at };
      record.release = { items, done };
    } else throw Error('Invalid improvement change.');
    records[key] = record;
    this.state = JSON.stringify(records);
    return JSON.stringify({ ...(result || {}), record });
  }
  async forgetConversation(id: string): Promise<string> {
    const records = JSON.parse(this.state);
    removeConversation(records, id);
    const archive = records.memoryArchive;
    if (archive) {
      archive.chats = archive.chats.filter((chat: any) => chat.chatId !== id);
      archive.examples = archive.examples.filter((example: any) => example.chatId !== id);
    }
    this.state = JSON.stringify(records);
    return 'ok';
  }
  // Model review and confirmed arithmetic can finish in either order.
  async updateTrend(id: string, input: string): Promise<string> {
    const s = JSON.parse(this.state), task = s['task:' + id], update = JSON.parse(input);
    if (task?.kind !== 'trend') throw Error('Trend task unavailable');
    if (update.review) {
      task.trendReview = update.review;
      if (!task.trendResult && !task.error) task.status = 'review';
    } else if (update.result) {
      const result = update.result;
      if (result.taskId !== id) throw Error('Trend result belongs to another task');
      s['trendResult:' + result.jobId] = result;
      Object.assign(task, {trendResult:result, status:'ready', error:null});
    } else if (['trend-plan','trend-calculate'].includes(update.kind) && ['failed','cancelled','interrupted'].includes(update.status)) {
      if (update.kind === 'trend-plan' && task.trendDraft?.confirmedOperation === 'monthly-sum') {
        // The job records the model error. The confirmed report is independent.
        if (!task.trendResult && !task.error) task.status = 'review';
      } else {
        task.status = update.status;
        task.error = update.error;
      }
    } else throw Error('Invalid trend task update');
    this.state = JSON.stringify(s);
    return JSON.stringify(task);
  }
  // Save the reply and its idempotency receipt together, without acquiring
  // or interacting with a Device reservation. Only bounded arithmetic and
  // authored tutoring rules can call this path from conversation admission.
  async finishInstantConversation(id: string, input: string): Promise<string> {
    const records = JSON.parse(this.state), { initialTask, job, turn } = JSON.parse(input);
    const key = 'task:' + id;
    if (records['forgottenChat:' + id]) throw Error('This conversation was deleted.');
    if (job.taskId !== id || job.kind !== 'conversation-turn' || job.status !== 'ready' ||
        job.transport !== 'local-instant' || turn.id !== job.payload.turnId ||
        turn.request !== job.payload.request || turn.modelMs !== 0 || turn.answer?.kind !== 'text')
      throw Error('Invalid immediate reply.');
    const jobs = Object.entries<any>(records).filter(([k,j])=>k.startsWith('job:') && j.taskId===id && j.kind==='conversation-turn');
    const existing = jobs.find(([,j])=>j.payload.turnId===turn.id)?.[1];
    if (existing) {
      if (JSON.stringify(existing.payload)!==JSON.stringify(job.payload))
        throw Error('This turn ID already belongs to another message.');
      return JSON.stringify(existing);
    }
    const task = records[key] ?? initialTask;
    if (!task || task.id!==id || task.kind!=='conversation' || task.recipeKind!=='general' ||
        (task.turns.at(-1)?.id??null)!==job.payload.parent || jobs.some(([,j])=>['queued','running'].includes(j.status)))
      throw Error('This conversation changed. Reopen it before sending another message.');
    if (records['job:'+job.id]) throw Error('Immediate reply already exists.');
    if (!task.request && !task.turns.length) task.request = job.payload.request;
    records[key]={...task,status:'ready',error:null,turns:[...task.turns,turn]};
    records['job:'+job.id]=job;
    this.state=JSON.stringify(records);
    return JSON.stringify(job);
  }
  // An account's approval and outbox job become durable together. Replayed
  // requests return the existing job, including a terminal receipt.
  async admitWelcomeInstall(input: string): Promise<string> {
    const records = JSON.parse(this.state), { job, retryJobId } = JSON.parse(input);
    const approval = job?.payload?.approval;
    if (job?.kind !== 'install' || job.status !== 'queued' || job.viaRelay !== false || !job.payload.welcomeSetup ||
        typeof job.id !== 'string' || typeof approval?.recommendationId !== 'string' ||
        typeof approval.model !== 'string' || !/^[a-f0-9]{64}$/.test(approval.digest) ||
        !Number.isSafeInteger(approval.byteLimit) || approval.byteLimit <= 0)
      throw Error('Invalid Welcome download.');
    const activeStates = ['queued', 'running'];
    const retryableStates = ['failed', 'cancelled', 'interrupted', 'ready'];
    const matching = Object.entries<any>(records).filter(([key, prior]) =>
      key === 'job:' + prior?.id && prior?.kind === 'install' && prior.payload?.approval?.model === approval.model &&
      prior.payload.approval.digest === approval.digest && [...activeStates, ...retryableStates].includes(prior.status))
      .map(([, prior]) => prior).reverse();
    // Welcome uses the same account ledger order that /api/state returns.
    const prior = matching[0];
    const active = matching.find(item => activeStates.includes(item.status));
    if (active) return JSON.stringify(active);
    if (retryJobId === undefined && prior) return JSON.stringify(prior);
    const replay = retryJobId === undefined ? null : matching.find(item => item.payload.welcomeRetryOf === retryJobId);
    if (replay) return JSON.stringify(replay);
    if (retryJobId !== undefined && (prior?.id !== retryJobId || !retryableStates.includes(prior.status)))
      throw Error('This download changed. Check the current setup before trying again.');
    const recommendationId = approval.recommendationId;
    if (records['job:' + job.id] || records['recommendation:' + recommendationId]) throw Error('Download approval already exists.');
    records['recommendation:' + recommendationId] = { id:recommendationId, selectedId:approval.model, approval, createdAt:job.createdAt };
    const queued = { ...job, events:[{at:job.createdAt,actor:'System',phase:'install',status:'queued',summary:job.stage}] };
    records['job:' + job.id] = queued;
    this.state = JSON.stringify(records);
    return JSON.stringify(queued);
  }
  async routeJob(id: string, input: string): Promise<string> {
    const s = JSON.parse(this.state), job = s['job:' + id];
    if (!job || job.status !== 'queued') return JSON.stringify(job ?? null);
    const route = JSON.parse(input);
    if (route.viaRelay !== false || route.transport !== 'local-durable') throw Error('Invalid local route');
    const updated = {...job, viaRelay:false, transport:'local-durable', stage:'Queued locally', ...(route.routingReason ? {routingReason:String(route.routingReason).slice(0,300)} : {})};
    updated.events = [...(job.events ?? []), {at:Date.now(),actor:'System',phase:job.kind,status:'queued',summary:'Queued locally'}].slice(-200);
    s['job:' + id] = updated;
    this.state = JSON.stringify(s);
    return JSON.stringify(updated);
  }
}
export class Device extends Actor {
  @Persisted private state =
    '{"queue":[],"active":null,"history":[],"alarms":0}';
  async read(): Promise<string> {
    return this.state;
  }
  async enqueue(input: string): Promise<string> {
    const s = JSON.parse(this.state),
      job = JSON.parse(input);
    if (
      ![...s.queue, ...s.history, s.active, s.activeReport].some(
        (j) => j?.id === job.id,
      )
    ) {
      // Background model improvement (redesign phase 6) is the lowest
      // priority: any other job cancels a waiting run and asks a running one
      // to stop at its next safe point. An interactive job also drops
      // improvement runs still waiting in the queue.
      // Confirmed report steps use the separate report slot and leave it alone.
      const reportSlot = job.kind === 'trend-calculate' &&
        ((job.payload?.fromCsv === true && job.payload.confirmedOperation === 'monthly-sum') || typeof job.payload?.reuseToolId === 'string');
      if (job.kind !== "model-improve" && !reportSlot) {
        if (s.active?.kind === "model-improve") s.active.cancel = true;
        if (!BACKGROUND_KINDS.includes(job.kind)) {
          const dropped = s.queue.filter((j: any) => j.kind === "model-improve");
          s.queue = s.queue.filter((j: any) => j.kind !== "model-improve");
          s.history = [...s.history, ...dropped.map((j: any) => ({ ...j, status: "cancelled", finishedAt: Date.now() }))].slice(-200);
        }
      }
      s.queue.push({ ...job, status: "queued" });
      // Interactive replies stop background learning and rolling summaries.
      if(job.kind === "conversation-turn" && ["profile-adapt", "chat-summary"].includes(s.active?.kind))s.active.cancel=true;
      this.state = JSON.stringify(s);
      if (job.notBefore > Date.now()) await this.alarm.set(job.notBefore);
    }
    return this.state;
  }
  async reserve(executor: string, attempt: string, reportOnly = false): Promise<string> {
    const s = JSON.parse(this.state);
    const slot = reportOnly ? 'activeReport' : 'active';
    if (s[slot]) return s[slot].attempt === attempt ? JSON.stringify(s[slot]) : "null";
    const eligible = j => {
      // Only these bounded, deterministic DuckDB operations can overlap a model job.
      const confirmedReport = j.kind === 'trend-calculate' &&
        ((j.payload?.fromCsv === true && j.payload.confirmedOperation === 'monthly-sum') || typeof j.payload?.reuseToolId === 'string');
      return confirmedReport === reportOnly && (!j.notBefore || j.notBefore <= Date.now());
    };
    // A waiting conversation gets the device before an idle model check or
    // background work (profile learning, rolling chat summaries), and all of
    // them before background model improvement, which is always last.
    let index = s.queue.findIndex(j => !BACKGROUND_KINDS.includes(j.kind) && eligible(j));
    if (index < 0) index = s.queue.findIndex(j => j.kind !== 'model-improve' && eligible(j));
    if (index < 0) index = s.queue.findIndex(eligible);
    if (index < 0) return "null";
    const [job] = s.queue.splice(index, 1);
    s[slot] = {
      ...job,
      executor,
      attempt,
      startedAt: Date.now(),
      status: "running",
      cancel: false,
      ...(reportOnly ? {} : { processes: {} }),
    };
    this.state = JSON.stringify(s);
    return JSON.stringify(s[slot]);
  }
  async updateProcess(attempt: string, change: string): Promise<string> {
    const s = JSON.parse(this.state);
    const { action, token, pid } = JSON.parse(change);
    if (!s.active || s.active.attempt !== attempt || !s.active.processes)
      throw Error('Stale process attempt fenced');
    if (typeof token !== 'string' || !/^[a-f0-9-]{36}$/.test(token))
      throw Error('Invalid local process token');
    const processes = s.active.processes;
    if (action === 'begin') {
      if (!Object.hasOwn(processes, token)) processes[token] = null;
    } else if (action === 'launched') {
      if (!Number.isInteger(pid) || pid < 2 ||
          (processes[token] !== null && processes[token] !== pid))
        throw Error('Local process launch was not recorded');
      processes[token] = pid;
    } else if (action === 'finished') {
      delete processes[token];
    } else throw Error('Invalid local process update');
    this.state = JSON.stringify(s);
    return 'ok';
  }
  async finish(attempt: string, result: string, recovery?: string): Promise<string> {
    const s = JSON.parse(this.state);
    const slot = s.activeReport?.attempt === attempt ? 'activeReport' : 'active';
    if (!s[slot] || s[slot].attempt !== attempt) {
      if (s.history.some((j) => j.attempt === attempt)) return this.state;
      throw new Error("Stale attempt fenced");
    }
    const processes = s[slot].processes ?? null;
    if (recovery) {
      const proof = JSON.parse(recovery);
      if (slot !== 'active' || proof.executor !== s[slot].executor ||
          JSON.stringify(proof.processes) !== JSON.stringify(processes))
        throw Error('Stale process recovery fenced');
    } else if (Object.keys(processes ?? {}).length) {
      throw Error('Local process cleanup is unconfirmed');
    }
    s.history = [
      ...s.history,
      { ...s[slot], ...JSON.parse(result), finishedAt: Date.now() },
    ].slice(-200);
    s[slot] = null;
    this.state = JSON.stringify(s);
    return this.state;
  }
  async cancel(id: string): Promise<string> {
    const s = JSON.parse(this.state);
    if (s.active?.id === id) s.active = { ...s.active, cancel: true };
    if (s.activeReport?.id === id) s.activeReport = { ...s.activeReport, cancel: true };
    const pending = s.queue.filter((j) => j.id === id);
    s.queue = s.queue.filter((j) => j.id !== id);
    s.history = [
      ...s.history,
      ...pending.map((j) => ({ ...j, status: "cancelled" })),
      // Fence delivery that arrives after cancellation but before enqueue.
      ...(!pending.length && s.active?.id !== id && s.activeReport?.id !== id && !s.history.some(j => j.id === id) ? [{id,status:'cancelled'}] : []),
    ].slice(-200);
    this.state = JSON.stringify(s);
    return this.state;
  }
  async forgetAccount(ownerId: string): Promise<string> {
    const s=JSON.parse(this.state);
    const matches=(job:any)=>job && (job.accountId??'analytics')===ownerId;
    if([s.active,s.activeReport,...s.queue].some(matches))throw Error('Wait for account jobs to finish.');
    s.history=s.history.filter((job:any)=>!matches(job));
    this.state=JSON.stringify(s);
    return 'ok';
  }
  async forgetConversation(ownerId: string, taskId: string): Promise<string> {
    const s = JSON.parse(this.state);
    const matches = (job: any) => job?.taskId === taskId && (job.accountId ?? 'analytics') === ownerId;
    if ([s.active, s.activeReport, ...s.queue].some(matches)) throw Error('Wait for this conversation’s job to finish.');
    s.history = s.history.filter((job: any) => !matches(job));
    this.state = JSON.stringify(s);
    return 'ok';
  }
  // A report runs in-process. Model recovery uses the attempt-fenced finish method.
  async reconcile(executor: string): Promise<string> {
    const s = JSON.parse(this.state);
    if (s.activeReport?.executor !== executor) return this.state;
    s.history = [
      ...s.history,
      { ...s.activeReport, status: "interrupted", finishedAt: Date.now() },
    ].slice(-200);
    s.activeReport = null;
    this.state = JSON.stringify(s);
    return this.state;
  }
  async onAlarm(): Promise<void> {
    const s = JSON.parse(this.state);
    s.alarms += 1;
    s.lastAlarmAt = Date.now();
    this.state = JSON.stringify(s);
    const next = s.queue
      .filter((j) => j.notBefore > Date.now())
      .sort((a, b) => a.notBefore - b.notBefore)[0];
    if (next) await this.alarm.set(next.notBefore);
  }
}
