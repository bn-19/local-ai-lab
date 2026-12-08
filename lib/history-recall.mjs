import { chatMemory, memoryKey, supportsMemory } from './chat-settings.mjs';
import { bestPassage, contextPassages, contextTerms, termWeights } from './context-passages.mjs';
const broadRecall =
  /\b(?:what|which|summari[sz]e|recap|list|remind)\b.{0,75}\b(?:previous|earlier|last time|asked before|other chats?|discussed|talked about)\b/i;
export function historyRecall(records, task, request, savedPolicy) {
  if (!supportsMemory(task) || task.useModelMemory === false) return [];
  const policy = savedPolicy ?? chatMemory(records, task);
  if (!policy.enabled || !policy.accountAllows || (!task.personalChat && !policy.includeEarlierChats))
    return [];
  const scope = memoryKey(task),
    query = contextTerms(request),
    broad = broadRecall.test(request);
  const chats = Object.entries(records)
    .filter(
      ([key, other]) =>
        key.startsWith('task:') &&
        other.kind === 'conversation' &&
        other.id !== task.id &&
        supportsMemory(other) &&
        other.useModelMemory !== false &&
        (other.personalChat || policy.includeEarlierChats),
    )
    .map(([, chat]) => {
      // Older untuned chats have one provable identity. After a weight change,
      // only a stamp made when the turn ran can attribute it to this model.
      const turns = chat.turns ?? [];
      const legacyScope =
        chat.prepared?.binding?.adapter || turns.some((turn) => turn.action === 'tune')
          ? null
          : memoryKey(chat);
      const eligible = turns.filter(
        (turn) =>
          !turn.privateTurn &&
          !['fresh', 'save-style', 'tune'].includes(turn.action) &&
          (turn.memoryScope ?? legacyScope) === scope &&
          typeof turn.request === 'string',
      );
      return { id: chat.id, turns: eligible.slice(-16) };
    })
    .filter((chat) => chat.turns.length)
    .sort((a, b) => (b.turns.at(-1).at ?? 0) - (a.turns.at(-1).at ?? 0))
    .slice(0, 64);
  const candidates = [];
  for (const chat of chats) {
    for (const turn of chat.turns) {
      const snippets = contextPassages(turn.request.slice(0, 4000).replace(/\s+/g, ' ').trim());
      if (snippets.length) candidates.push({ chatId: chat.id, turnId: turn.id, at: turn.at ?? 0, snippets });
    }
  }
  const frequencies = termWeights(query, candidates.map(item => item.snippets));
  const ranked = candidates
    .map((item) => {
      const { text: excerpt, offset: start, score } = bestPassage(item.snippets, frequencies);
      return { chatId: item.chatId, turnId: item.turnId, at: item.at, score, excerpt, start };
    })
    .filter((item) => item.score > 0 || broad)
    .sort((a, b) => b.score - a.score || b.at - a.at);
  return ranked.slice(0, 2).map(({ chatId, turnId, excerpt, start }) => ({
    chatId,
    turnId,
    excerpt,
    start,
    length: excerpt.length,
  }));
}
