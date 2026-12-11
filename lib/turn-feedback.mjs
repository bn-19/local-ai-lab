// Good / Needs work feedback on one reply. The rating is stored on the turn in
// the conversation record by the Project actor in one atomic update, so it
// cannot race a reply that is being saved at the same time. Phase 6 reads it
// as a tuning signal; private turns and memory-off chats stay excluded there.
import { project } from './actors.mjs';

export const FEEDBACK_RATINGS = ['good', 'needs-work'];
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

const route = /^\/api\/conversations\/([a-f0-9-]{36})\/turns\/([a-f0-9-]{36})\/feedback$/;
/**
 * The HTTP route for feedback, separate from server.mjs so it can be tested
 * with a request stream. Returns null when the path is not this route.
 * Bad JSON, an oversized body and invalid input all answer 400.
 */
export async function feedbackRoute(method, pathname, req, now = Date.now()) {
  const match = route.exec(pathname);
  if (!match || method !== 'POST') return null;
  try {
    const { jsonBody } = await import('./json-body.mjs');
    return { status: 200, body: await setTurnFeedback(match[1], match[2], await jsonBody(req), now) };
  } catch (error) {
    if (error.status && error.status !== 400) throw error;
    return { status: /not found\.?$/i.test(error.message) ? 404 : 400, body: { error: error.message } };
  }
}
