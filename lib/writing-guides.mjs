import { weeklyGuide, deadlinePreference } from './weekly-writing.mjs';

export const isEmailDraftGuide = text => /^\s*(?:Hi|Hello|Dear)\s+[^\n,]{1,60},/i.test(text) || /\b[A-Z]{1,10}[-–]\d[\w-]*\b/.test(text);

export function writingGuides(snapshot) {
  const latest = new Map();
  for (const [key, task] of Object.entries(snapshot)) {
    if (!key.startsWith('task:') || task?.kind !== 'conversation' || !['general','email'].includes(task.recipeKind) || !task.writingStyle?.text) continue;
    const id = task.writingStyle.id || task.id;
    const old = latest.get(id);
    if (!old || (task.writingStyle.savedAt || task.createdAt) > (old.writingStyle.savedAt || old.createdAt)) latest.set(id, task);
  }
  return latest;
}
export function reusableWritingGuide(snapshot, id, kind) {
  const task = writingGuides(snapshot).get(id);
  if (!task) throw Error('This saved writing guide is unavailable. Choose another guide.');
  if (task.recipeKind !== kind) throw Error('Choose a guide for this conversation type.');
  const style = task.writingStyle;
  if (kind === 'email' && isEmailDraftGuide(style.text)) throw Error('This guide contains an email draft. Reopen its conversation and edit Writing preferences before reusing it.');
  const teaching = style.teaching || task.turns.filter(t => t.action !== 'save-style' &&
    (!t.answer?.sourceNotes || deadlinePreference(t.request) !== null)).map(t => t.request);
  // Legacy guides live on their original task; import only the guide, never its history/model/file.
  const normalized = kind === 'general' ? weeklyGuide(teaching, style) : null;
  return structuredClone({ ...style, ...(normalized || {}), id, teaching });
}
