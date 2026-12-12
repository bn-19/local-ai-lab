// Good / Needs work feedback on one reply, and the person's own rewrite of a
// reply (an edited reply). Both are stored on the turn (turn.feedback.rating,
// turn.feedback.edited) by the Project actor in one atomic update, so they
// cannot race a reply that is being saved at the same time. Phase 6 reads
// them as tuning signals; private turns and memory-off chats stay excluded.
import { project } from './actors.mjs';

export const FEEDBACK_RATINGS = ['good', 'needs-work'];
// The longest edited reply, in characters (the actor checks it again).
export const EDIT_CHARS = 8000;
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;

/** Returns the rating (or null to clear) or throws for anything else. */
export function checkFeedback(chatId, turnId, input) {
  if (!uuid.test(String(chatId)) || !uuid.test(String(turnId))) throw Error('Invalid conversation or message.');
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => key !== 'rating') || !Object.hasOwn(input, 'rating') ||
      !(input.rating === null || FEEDBACK_RATINGS.includes(input.rating)))
    throw Error('Choose good, needs-work or null.');
  return input.rating;
}

/**
 * POST /api/conversations/:id/turns/:turnId/feedback
 * Idempotent: the same rating again keeps the original time; null clears it.
 * @returns {{turnId: string, feedback: {rating: string, at: number} | null}}
 */
export async function setTurnFeedback(chatId, turnId, input, now = Date.now()) {
  const rating = checkFeedback(chatId, turnId, input);
  const feedback = JSON.parse(await project.turnFeedback(chatId, turnId, JSON.stringify({ rating, at: now })));
  // A reply that stops being a Good example: a run learning from it stops
  // (without waiting here); the run re-checks its examples before keeping anything.
  if (rating !== 'good') {
    const { stopImprovementForChat } = await import('./improvement-runtime.mjs');
    void stopImprovementForChat(chatId, 'A reply it was learning from changed.', { wait: false }).catch(() => {});
  }
  return { turnId, feedback };
}

/**
 * Returns the edited text (or null to restore the original) or throws.
 * Plain text only: newlines and tabs are kept, other control characters are
 * refused; Windows line ends become newlines.
 */
export function checkEdit(chatId, turnId, input) {
  if (!uuid.test(String(chatId)) || !uuid.test(String(turnId))) throw Error('Invalid conversation or message.');
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => key !== 'text') || !Object.hasOwn(input, 'text') ||
      !(input.text === null || typeof input.text === 'string'))
    throw Error('Send the edited reply as text, or null to restore the original.');
  if (input.text === null) return null;
  const text = input.text.replace(/\r\n?/g, '\n').trim();
  if (!text) throw Error('The edited reply is empty.');
  if (text.length > EDIT_CHARS) throw Error(`Keep the edited reply under ${EDIT_CHARS} characters.`);
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(text)) throw Error('The edited reply can only contain plain text.');
  return text;
}

/**
 * POST /api/conversations/:id/turns/:turnId/edit  { text: string | null }
 * Saves the person's rewrite of a reply (or, with null or the original
 * text, restores the original). The same text again keeps its first time.
 * @returns {{turnId: string, feedback: object | null, edited: {text: string, at: number} | null, replyRevision: number}}
 */
export async function setTurnEdit(chatId, turnId, input, now = Date.now()) {
  const text = checkEdit(chatId, turnId, input);
  const records = JSON.parse(await project.read()), task = records['task:' + chatId];
  const before = task?.turns?.find?.(turn => turn?.id === turnId)?.feedback?.edited?.text ?? null;
  const { settingsOf } = await import('./model-improvement.mjs');
  const { allowsChatMemory } = await import('./chat-settings.mjs');
  const { editConsent } = settingsOf(records);
  const consent = text !== null && task && editConsent && allowsChatMemory(records, task) ? editConsent : null;
  const { feedback, replyRevision } = JSON.parse(await project.turnFeedback(chatId, turnId, JSON.stringify({
    edited: text === null ? null : { text, at: now, ...(consent ? { consent } : {}) },
  })));
  const edited = feedback?.edited ?? null;
  // An example a run may be learning from changed: stop it (without waiting).
  if ((edited?.text ?? null) !== before) {
    const { stopImprovementForChat } = await import('./improvement-runtime.mjs');
    void stopImprovementForChat(chatId, 'A reply it was learning from changed.', { wait: false }).catch(() => {});
  }
  return { turnId, feedback, edited, replyRevision };
}

const route = /^\/api\/conversations\/([a-f0-9-]{36})\/turns\/([a-f0-9-]{36})\/(feedback|edit)$/;
/**
 * The HTTP routes for feedback and edited replies, separate from server.mjs so it can be tested
 * with a request stream. Returns null when the path is not this route.
 * Bad JSON, an oversized body and invalid input all answer 400.
 */
export async function feedbackRoute(method, pathname, req, now = Date.now()) {
  const match = route.exec(pathname);
  if (!match || method !== 'POST') return null;
  try {
    const { jsonBody } = await import('./json-body.mjs');
    const set = match[3] === 'edit' ? setTurnEdit : setTurnFeedback;
    return { status: 200, body: await set(match[1], match[2], await jsonBody(req), now) };
  } catch (error) {
    if (error.status && error.status !== 400) throw error;
    return { status: /not found\.?$/i.test(error.message) ? 404 : 400, body: { error: error.message } };
  }
}
