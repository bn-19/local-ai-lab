import { randomUUID } from 'node:crypto';
import { PINS_LABEL } from './conversation-context.mjs';

// Pins (redesign phase 5): short facts the person keeps in every reply of one
// chat ("Our budget is £5,000"). They are stored on the conversation record
// through the Project actor (chatPins) and packed as quoted data after the
// system instructions, never as instructions.
export const MAX_PINS = 20;
export const PIN_CHARS = 500;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Control characters other than tab and newline are dropped; runs of blank
// lines are collapsed.
export const cleanText = value => String(value).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '')
  .replace(/\n{3,}/g, '\n\n').trim();

/** Validate a pin request. Throws with a person-readable message. */
export function checkPin(chatId, input) {
  if (!uuid.test(String(chatId))) throw Object.assign(Error('Conversation not found.'), { status: 404 });
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !['id', 'text', 'turnId', 'role'].includes(key)))
    throw Error('Pin a message or a short fact.');
  if (input.id !== undefined && !uuid.test(String(input.id))) throw Error('Invalid pin.');
  if (input.turnId !== undefined && !uuid.test(String(input.turnId))) throw Error('Invalid pin.');
  if (input.role !== undefined && !['user', 'assistant'].includes(input.role)) throw Error('Invalid pin.');
  if ((input.role === undefined) !== (input.turnId === undefined)) throw Error('Invalid pin.');
  if (typeof input.text !== 'string') throw Error('Pin a message or a short fact.');
  const text = cleanText(input.text);
  if (!text) throw Error('Pin a message or a short fact.');
  if (text.length > PIN_CHARS) throw Error('A pin can be up to 500 characters. Pin a shorter part.');
  return {
    id: input.id || randomUUID(), text,
    source: input.turnId ? { turnId: input.turnId, role: input.role } : 'user',
  };
}

export async function addPin(chatId, input, now = Date.now()) {
  const pin = { ...checkPin(chatId, input), createdAt: now };
  const { project, state } = await import('./actors.mjs');
  // Pins alone must always leave room for a message: measured in UTF-8 bytes
  // like admission (the actor's own limit counts characters).
  const task = (await state())['task:' + chatId];
  const turn = pin.source?.role === 'assistant' && task?.turns?.find(item => item.id === pin.source.turnId);
  // A pin created from a rewritten reply is user context, even when sent
  // by a client that does not yet distinguish it from the model's own reply.
  if (turn?.feedback?.edited) pin.source = 'user';
  if (task?.kind === 'conversation' && task.model?.runtime !== 'none' && !pinTexts(task).includes(pin.text)) {
    const { sizedModel, currentMachine } = await import('./context-window.mjs');
    const context = sizedModel(task.model, await currentMachine()).context || 8192;
    if (!pinsFit([...pinTexts(task), pin.text], '', context)) throw Error('Pins in this chat are full. Remove one first.');
  }
  return JSON.parse(await project.chatPins(chatId, JSON.stringify({ action: 'add', pin })));
}

export async function removePin(chatId, pinId) {
  if (!uuid.test(String(chatId))) throw Object.assign(Error('Conversation not found.'), { status: 404 });
  if (!uuid.test(String(pinId))) throw Object.assign(Error('Pin not found.'), { status: 404 });
  const { project } = await import('./actors.mjs');
  return JSON.parse(await project.chatPins(chatId, JSON.stringify({ action: 'remove', id: pinId })));
}

/** What a turn packs: the text of each pin, oldest first. */
export const pinTexts = task => (Array.isArray(task?.pins) ? task.pins : [])
  .filter(pin => typeof pin?.text === 'string' && pin.text.trim()).map(pin => pin.text);

// Pins and the request must always fit together, with the system
// instructions and the longest reply a chat asks for. Measured in UTF-8 bytes
// (an upper bound on tokens), like lib/conversation-context.mjs.
export const SYSTEM_RESERVE = 2000;
export const LONGEST_REPLY = 1536;
export function pinsFit(pins, request, context) {
  if (!pins.length) return true;
  // Quoted twice: pins as JSON inside a message, and the message as JSON.
  const bytes = Buffer.byteLength(JSON.stringify(PINS_LABEL + '\n' + JSON.stringify(pins) + '\n\n' + request));
  return bytes + SYSTEM_RESERVE <= context - LONGEST_REPLY - 256;
}
export const pinsTooLarge = 'This message and the facts pinned to this chat do not fit in the model’s context together. Shorten the message or remove a pin.';
