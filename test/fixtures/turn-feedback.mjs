// Runs the real Project actor (src/actor.ts, transpiled without the Terse
// runtime) behind lib/turn-feedback.mjs.
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('../../src/actor.ts', import.meta.url), 'utf8');
const stand = 'class Actor {}\nconst Persisted = () => {};\n';
const shimmed = source.replace(/^import \{ Actor, Persisted \} from "terse-sdk\/actor";$/m, stand);
assert.notEqual(shimmed, source, 'the actor imports its base class from terse-sdk/actor');
const { outputText } = ts.transpileModule(shimmed, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
const { Project } = await import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64'));
let actor = new Project();
let memoryAllowed = true;
const accounts = await import('../../lib/personal-accounts.mjs');
mock.module('../../lib/personal-accounts.mjs', { namedExports: { ...accounts,
  accountMemoryPolicy: () => ({ personal: true, allowed: memoryAllowed, revision: Number(memoryAllowed) }),
} });
mock.module('../../lib/actors.mjs', { namedExports: {
  project: { turnFeedback: (...args) => actor.turnFeedback(...args), put: (...args) => actor.put(...args), read: () => actor.read(), chatPins: (...args) => actor.chatPins(...args) },
  state: async () => JSON.parse(await actor.read()),
  save: (key, value) => actor.put(key, JSON.stringify(value)),
} });
const { setTurnFeedback, checkFeedback, setTurnEdit, checkEdit, EDIT_CHARS } = await import('../../lib/turn-feedback.mjs');

const chat = crypto.randomUUID(), first = crypto.randomUUID(), second = crypto.randomUUID();
const task = { id: chat, kind: 'conversation', recipeKind: 'general', request: 'Hello', turns: [
  { id: first, request: 'Hello', answer: { kind: 'text', text: 'Hi there.' } },
  { id: second, request: 'Again', answer: { kind: 'text', text: 'Hello again.' } },
] };
await actor.put('task:' + chat, JSON.stringify(task));
const turn = async id => JSON.parse(await actor.read())['task:' + chat].turns.find(item => item.id === id);

// Validation happens before the actor is reached.
for (const [id, turnId, body] of [
  ['not-a-chat', first, { rating: 'good' }], [chat, 'x', { rating: 'good' }],
  [chat, first, { rating: 'great' }], [chat, first, {}], [chat, first, null], [chat, first, ['good']],
  [chat, first, { rating: 'good', note: 'free text is not accepted' }], [chat, first, { rating: undefined }],
]) assert.throws(() => checkFeedback(id, turnId, body), /Invalid conversation|Choose good/);
assert.equal(checkFeedback(chat, first, { rating: null }), null);

// Set, repeat (idempotent, keeps the first time), change, clear, clear again.
assert.deepEqual(await setTurnFeedback(chat, first, { rating: 'good' }, 1000), { turnId: first, feedback: { rating: 'good', at: 1000 } });
assert.deepEqual(await setTurnFeedback(chat, first, { rating: 'good' }, 2000), { turnId: first, feedback: { rating: 'good', at: 1000 } });
assert.deepEqual((await turn(first)).feedback, { rating: 'good', at: 1000 });
assert.deepEqual((await setTurnFeedback(chat, first, { rating: 'needs-work' }, 3000)).feedback, { rating: 'needs-work', at: 3000 });
assert.equal((await turn(second)).feedback, undefined, 'only the rated turn changes');
assert.deepEqual(await setTurnFeedback(chat, first, { rating: null }, 4000), { turnId: first, feedback: null });
assert.equal(Object.hasOwn(await turn(first), 'feedback'), false, 'null removes the rating');
assert.deepEqual(await setTurnFeedback(chat, first, { rating: null }, 5000), { turnId: first, feedback: null });
assert.equal((await turn(first)).answer.text, 'Hi there.', 'the reply itself is untouched');

// Unknown chats and messages are refused; deleted chats too.
await assert.rejects(setTurnFeedback(chat, crypto.randomUUID(), { rating: 'good' }), /Message not found/);
await assert.rejects(setTurnFeedback(crypto.randomUUID(), first, { rating: 'good' }), /Conversation not found/);
await assert.rejects(actor.turnFeedback(chat, first, JSON.stringify({ rating: 'great', at: 1 })), /Invalid feedback/);

// A reply saved from a snapshot read before the rating keeps the rating.
const stale = JSON.parse(await actor.read())['task:' + chat];
await setTurnFeedback(chat, second, { rating: 'good' }, 6000);
const third = crypto.randomUUID();
await actor.put('task:' + chat, JSON.stringify({ ...stale, turns: [...stale.turns, { id: third, request: 'More', answer: { kind: 'text', text: 'More.' } }] }));
assert.deepEqual((await turn(second)).feedback, { rating: 'good', at: 6000 }, 'a stale save cannot erase feedback');
assert.equal((await turn(third)).answer.text, 'More.');
// ...and a save cannot invent or alter feedback either.
const current = JSON.parse(await actor.read())['task:' + chat];
await actor.put('task:' + chat, JSON.stringify({ ...current, turns: current.turns.map(item => ({ ...item, feedback: { rating: 'needs-work', at: 1 } })) }));
assert.deepEqual((await turn(second)).feedback, { rating: 'good', at: 6000 });
assert.equal((await turn(first)).feedback, undefined);

await actor.forgetConversation(chat);
await assert.rejects(setTurnFeedback(chat, second, { rating: 'good' }), /Conversation not found/);
console.log('turn feedback ok');

// The HTTP route: bad JSON, an oversized body and invalid input answer 400.
{
  const { Readable } = await import('node:stream');
  const { feedbackRoute } = await import('../../lib/turn-feedback.mjs');
  const live = crypto.randomUUID(), turnId = crypto.randomUUID();
  await actor.put('task:' + live, JSON.stringify({ id: live, kind: 'conversation', recipeKind: 'general', request: 'Hi',
    turns: [{ id: turnId, request: 'Hi', answer: { kind: 'text', text: 'Hello.' } }] }));
  const request = body => Readable.from([Buffer.from(body)]);
  const path = `/api/conversations/${live}/turns/${turnId}/feedback`;
  assert.equal(await feedbackRoute('POST', '/api/conversations/' + live + '/turns', request('{}')), null, 'other paths pass through');
  assert.equal(await feedbackRoute('GET', path, request('')), null);
  let answer = await feedbackRoute('POST', path, request('{"rating":'));
  assert.deepEqual(answer, { status: 400, body: { error: 'The request body is not valid JSON.' } });
  answer = await feedbackRoute('POST', path, request(JSON.stringify({ rating: 'good', note: 'x'.repeat(40000) })));
  assert.deepEqual(answer, { status: 400, body: { error: 'Request too large' } });
  answer = await feedbackRoute('POST', path, request('{"rating":"great"}'));
  assert.equal(answer.status, 400);
  answer = await feedbackRoute('POST', `/api/conversations/${live}/turns/${crypto.randomUUID()}/feedback`, request('{"rating":"good"}'));
  assert.equal(answer.status, 404);
  answer = await feedbackRoute('POST', `/api/conversations/${crypto.randomUUID()}/turns/${turnId}/feedback`, request('{"rating":"good"}'));
  assert.equal(answer.status, 404, 'an unknown chat');
  answer = await feedbackRoute('POST', path, request('{"rating":"good"}'), 7000);
  assert.deepEqual(answer, { status: 200, body: { turnId, feedback: { rating: 'good', at: 7000 } } });
}

// The first save of a record cannot carry feedback in. An archive restore
// keeps the person's own ratings, validated, with the tuning exclusion
// worked out again.
{
  const fresh = crypto.randomUUID(), turnId = crypto.randomUUID();
  await actor.put('task:' + fresh, JSON.stringify({ id: fresh, kind: 'conversation', recipeKind: 'general', request: 'Hi',
    turns: [{ id: turnId, request: 'Hi', answer: { kind: 'text', text: 'Hello.' }, feedback: { rating: 'good', at: 1 } }] }));
  assert.equal(Object.hasOwn(JSON.parse(await actor.read())['task:' + fresh].turns[0], 'feedback'), false, 'a first put drops feedback');
  const restored = crypto.randomUUID(), ticket = crypto.randomUUID(), receipt = crypto.randomUUID();
  const bad = crypto.randomUUID(), privateOne = crypto.randomUUID(), privateChat = crypto.randomUUID();
  await actor.workspaceRestore('begin', ticket, receipt, '{}');
  await actor.workspaceRestore('commit', ticket, receipt, JSON.stringify({
    ['task:' + restored]: { id: restored, kind: 'conversation', request: 'Hi', turns: [
      { id: turnId, request: 'Hi', answer: { kind: 'text', text: 'Hello.' }, feedback: { rating: 'needs-work', at: 1, note: 'extra' } },
      { id: bad, request: 'Odd', answer: { kind: 'text', text: 'x' }, feedback: { rating: 'great', at: 2 } },
      { id: privateOne, request: 'P', privateTurn: true, answer: { kind: 'text', text: 'x' }, feedback: { rating: 'good', at: 3 } }] },
    ['task:' + privateChat]: { id: privateChat, kind: 'conversation', request: 'Hi', useModelMemory: false, turns: [
      { id: turnId, request: 'Hi', answer: { kind: 'text', text: 'Hello.' }, feedback: { rating: 'good', at: 4, excludedFromTuning: false } }] } }));
  const after = JSON.parse(await actor.read());
  assert.deepEqual(after['task:' + restored].turns[0].feedback, { rating: 'needs-work', at: 1 }, 'a restore keeps archived feedback');
  assert.equal(Object.hasOwn(after['task:' + restored].turns[1], 'feedback'), false, 'malformed feedback is dropped');
  assert.deepEqual(after['task:' + restored].turns[2].feedback, { rating: 'good', at: 3, excludedFromTuning: true });
  assert.deepEqual(after['task:' + privateChat].turns[0].feedback, { rating: 'good', at: 4, excludedFromTuning: true }, 'the exclusion is recomputed');
}

// Ratings on private chats and private turns are marked for exclusion from tuning.
{
  const secret = crypto.randomUUID(), plain = crypto.randomUUID(), privateTurn = crypto.randomUUID();
  await actor.put('task:' + secret, JSON.stringify({ id: secret, kind: 'conversation', recipeKind: 'general', request: 'Hi', useModelMemory: false,
    turns: [{ id: plain, request: 'Hi', answer: { kind: 'text', text: 'Hello.' } }] }));
  assert.deepEqual((await setTurnFeedback(secret, plain, { rating: 'good' }, 10)).feedback, { rating: 'good', at: 10, excludedFromTuning: true });
  const open = crypto.randomUUID();
  await actor.put('task:' + open, JSON.stringify({ id: open, kind: 'conversation', recipeKind: 'general', request: 'Hi',
    turns: [{ id: privateTurn, request: 'Hi', privateTurn: true, answer: { kind: 'text', text: 'Hello.' } }] }));
  assert.deepEqual((await setTurnFeedback(open, privateTurn, { rating: 'needs-work' }, 11)).feedback, { rating: 'needs-work', at: 11, excludedFromTuning: true });
}
console.log('turn feedback route ok');

// Edited replies: the person's rewrite is validated, kept apart from the
// rating, survives a stale save and an archive restore, and can be restored.
{
  const { Readable } = await import('node:stream');
  const { feedbackRoute } = await import('../../lib/turn-feedback.mjs');
  const chatId = crypto.randomUUID(), reply = crypto.randomUUID(), other = crypto.randomUUID(), style = crypto.randomUUID();
  await actor.put('task:' + chatId, JSON.stringify({ id: chatId, kind: 'conversation', recipeKind: 'general', request: 'Plan',
    turns: [{ id: reply, request: 'Plan a day', answer: { kind: 'text', text: 'Morning: museum.' } },
      { id: style, request: 'Save style', action: 'save-style', answer: { kind: 'text', text: 'Short.' } },
      { id: other, request: 'Again', answer: { kind: 'text', text: 'Again.' } }] }));
  const read = async id => JSON.parse(await actor.read())['task:' + chatId].turns.find(item => item.id === id);

  // Validation before the actor: shape, type, emptiness, length and control characters.
  for (const body of [null, [], {}, { text: 5 }, { text: 'x', rating: 'good' }, { text: '   ' }, { text: 'x'.repeat(EDIT_CHARS + 1) },
    { text: 'bell\u0007' }, { text: 'nul\u0000' }])
    assert.throws(() => checkEdit(chatId, reply, body), /edited reply|Send the edited reply/);
  assert.throws(() => checkEdit('x', reply, { text: 'ok' }), /Invalid conversation/);
  assert.equal(checkEdit(chatId, reply, { text: ' line one\r\nline\ttwo ' }), 'line one\nline\ttwo', 'newlines and tabs are plain text');
  assert.equal(checkEdit(chatId, reply, { text: null }), null);

  // Existing unversioned records start at revision zero; an untouched restore is a no-op.
  assert.equal((await setTurnEdit(chatId, reply, { text: null }, 99)).replyRevision, 0);
  // Save, repeat (keeps the first time), then rate: the rating and the edit stay apart.
  let answer = await setTurnEdit(chatId, reply, { text: 'Morning: the science museum, then lunch.' }, 100);
  assert.deepEqual(answer, { turnId: reply, replyRevision: 1, edited: { text: 'Morning: the science museum, then lunch.', at: 100 },
    feedback: { edited: { text: 'Morning: the science museum, then lunch.', at: 100 } } });
  const repeated = await setTurnEdit(chatId, reply, { text: 'Morning: the science museum, then lunch.' }, 200);
  assert.equal(repeated.edited.at, 100);
  assert.equal(repeated.replyRevision, 1);
  assert.equal((await read(reply)).answer.text, 'Morning: museum.', 'the model reply itself is kept');
  assert.deepEqual((await setTurnFeedback(chatId, reply, { rating: 'good' }, 300)).feedback,
    { edited: { text: 'Morning: the science museum, then lunch.', at: 100 }, rating: 'good', at: 300 });
  assert.deepEqual((await setTurnFeedback(chatId, reply, { rating: null }, 400)).feedback,
    { edited: { text: 'Morning: the science museum, then lunch.', at: 100 } }, 'clearing the rating keeps the edit');
  await setTurnFeedback(chatId, reply, { rating: 'needs-work' }, 500);
  answer = await setTurnEdit(chatId, reply, { text: 'Morning: museum, then a long lunch.' }, 600);
  assert.deepEqual(answer.feedback, { rating: 'needs-work', at: 500, edited: { text: 'Morning: museum, then a long lunch.', at: 600 } });
  assert.equal(answer.replyRevision, 2, 'ratings do not change the reply revision');

  // A stale save of the chat cannot erase or invent an edit.
  const stale = JSON.parse(await actor.read())['task:' + chatId];
  await actor.put('task:' + chatId, JSON.stringify({ ...stale, turns: stale.turns.map(item => ({ ...item, feedback: { edited: { text: 'forged', at: 1 } } })) }));
  assert.equal((await read(reply)).feedback.edited.text, 'Morning: museum, then a long lunch.');
  assert.equal((await read(other)).feedback, undefined, 'a save cannot carry an edit in');

  // The actor checks again: wrong replies and bad text are refused.
  await assert.rejects(setTurnEdit(chatId, style, { text: 'A different guide.' }), /Only a text reply/);
  await assert.rejects(setTurnEdit(chatId, crypto.randomUUID(), { text: 'x' }), /Message not found/);
  await assert.rejects(actor.turnFeedback(chatId, reply, JSON.stringify({ edited: { text: 'a\u0001b', at: 1 } })), /Invalid edited reply/);
  await assert.rejects(actor.turnFeedback(chatId, reply, JSON.stringify({ edited: { text: 'x'.repeat(EDIT_CHARS + 1), at: 1 } })), /Invalid edited reply/);
  await assert.rejects(actor.turnFeedback(chatId, reply, JSON.stringify({ edited: { text: 'x' } })), /Invalid feedback/);
  const email = crypto.randomUUID(), draft = crypto.randomUUID();
  await actor.put('task:' + email, JSON.stringify({ id: email, kind: 'conversation', recipeKind: 'email', request: 'Reply',
    turns: [{ id: draft, request: 'Reply', answer: { kind: 'draft', text: 'Dear Sam' } }] }));
  await assert.rejects(setTurnEdit(email, draft, { text: 'Hi Sam' }), /Only a text reply/);

  // Saving the original text, or null, restores the original; a rating stays.
  answer = await setTurnEdit(chatId, reply, { text: '  Morning: museum.  ' }, 700);
  assert.deepEqual(answer, { turnId: reply, edited: null, feedback: { rating: 'needs-work', at: 500 }, replyRevision: 3 });
  await setTurnEdit(chatId, other, { text: 'Again, but shorter.' }, 800);
  answer = await setTurnEdit(chatId, other, { text: null }, 900);
  assert.deepEqual(answer, { turnId: other, edited: null, feedback: null, replyRevision: 2 });
  assert.equal(Object.hasOwn(await read(other), 'feedback'), false, 'nothing left means no feedback at all');

  // Private chats keep the edit, marked for exclusion from tuning.
  const secret = crypto.randomUUID(), secretTurn = crypto.randomUUID();
  await actor.put('task:' + secret, JSON.stringify({ id: secret, kind: 'conversation', recipeKind: 'general', request: 'Hi', useModelMemory: false,
    turns: [{ id: secretTurn, request: 'Hi', answer: { kind: 'text', text: 'Hello.' } }] }));
  assert.deepEqual((await setTurnEdit(secret, secretTurn, { text: 'Hey.' }, 10)).feedback, { edited: { text: 'Hey.', at: 10 }, excludedFromTuning: true });

  // An archive restore keeps a valid edit and drops a malformed one.
  const restored = crypto.randomUUID(), ticket = crypto.randomUUID(), receipt = crypto.randomUUID();
  const [one, two, three] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  await actor.workspaceRestore('begin', ticket, receipt, '{}');
  await actor.workspaceRestore('commit', ticket, receipt, JSON.stringify({ ['task:' + restored]: { id: restored, kind: 'conversation', recipeKind: 'general', request: 'Hi', turns: [
    { id: one, request: 'Hi', answer: { kind: 'text', text: 'Hello.' }, feedback: { edited: { text: 'Hi there.', at: 5, note: 'extra' } } },
    { id: two, request: 'Hi', answer: { kind: 'text', text: 'Hello.' }, feedback: { rating: 'good', at: 6, edited: { text: 'bad\u0002', at: 6 } } },
    { id: three, request: 'Hi', answer: { kind: 'text', text: 'Hello.' }, feedback: { edited: { text: 'x'.repeat(EDIT_CHARS + 1), at: 7 } } }] } }));
  const turnsAfter = JSON.parse(await actor.read())['task:' + restored].turns;
  assert.deepEqual(turnsAfter[0].feedback, { edited: { text: 'Hi there.', at: 5 } });
  assert.deepEqual(turnsAfter[1].feedback, { rating: 'good', at: 6 }, 'a malformed edit is dropped, the rating kept');
  assert.equal(Object.hasOwn(turnsAfter[2], 'feedback'), false);

  // The HTTP route.
  const request = body => Readable.from([Buffer.from(body)]);
  const path = `/api/conversations/${chatId}/turns/${reply}/edit`;
  assert.equal(await feedbackRoute('GET', path, request('')), null);
  assert.deepEqual(await feedbackRoute('POST', path, request('{"text":')), { status: 400, body: { error: 'The request body is not valid JSON.' } });
  assert.equal((await feedbackRoute('POST', path, request(JSON.stringify({ text: 'x'.repeat(40000) })))).status, 400);
  assert.equal((await feedbackRoute('POST', path, request(JSON.stringify({ text: '<b>bold</b>', extra: 1 })))).status, 400);
  assert.equal((await feedbackRoute('POST', `/api/conversations/${chatId}/turns/${crypto.randomUUID()}/edit`, request('{"text":"x"}'))).status, 404);
  answer = await feedbackRoute('POST', path, request(JSON.stringify({ text: '<b>Plain</b> text is stored as text.' })), 1000);
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.body.edited, { text: '<b>Plain</b> text is stored as text.', at: 1000 });
  assert.equal(answer.body.replyRevision, 4);
  const restoreReceipt = await feedbackRoute('POST', path, request('{"text":null}'), 1100);
  assert.equal(restoreReceipt.status, 200);
  assert.equal(restoreReceipt.body.edited, null);
  assert.equal(restoreReceipt.body.replyRevision, 5);
  assert.equal((await read(reply)).replyRevision, restoreReceipt.body.replyRevision);
  assert.equal((await feedbackRoute('POST', path, request('{"text":null}'), 1200)).body.replyRevision, 5);
}
console.log('edited replies ok');

// Saving, consent, and encrypted transfer use the actual edit/Project and
// archive paths. Models and all replies are synthetic.
{
  const { collectExamples, saveImprovementSettings, publicImprovementSettings, settingsOf } = await import('../../lib/model-improvement.mjs');
  const { sealWorkspace, openWorkspace } = await import('../../lib/workspace-archive.mjs');
  const { workspaceExportRecords, workspaceRecords } = await import('../../lib/workspace-records.mjs');
  const read = async () => JSON.parse(await actor.read());
  const save = (key, value) => actor.put(key, JSON.stringify(value));
  const change = input => saveImprovementSettings(input, { read, save });
  const examples = async id => collectExamples(await read(), [id], { personal: true, allowed: memoryAllowed });
  const cid = crypto.randomUUID(), tid = crypto.randomUUID(), offId = crypto.randomUUID();
  await save('task:' + cid, { id:cid, kind:'conversation', recipeKind:'general', request:'Plan a meeting',
    model:{ id:'qwen3:4b', runtime:'ollama', digest:'a'.repeat(64) }, personalChat:true, useModelMemory:true,
    turns:[
      { id:tid, request:'Plan a meeting', answer:{ kind:'text', text:'Use the side room.' } },
      { id:offId, request:'Plan a reading group', answer:{ kind:'text', text:'Start at noon.' } },
    ] });
  await setTurnFeedback(cid, tid, { rating:'good' }, 2);
  await setTurnEdit(cid, tid, { text:'Use the front room.' }, 3);
  const { addPin } = await import('../../lib/chat-pins.mjs');
  const pin = await addPin(cid, { turnId:tid, role:'assistant', text:'Use the front room.' }, 4);
  assert.equal(pin.pin.source,'user', 'an older client cannot pin an edited reply into the assistant-example pool');
  // The exact old Settings request cannot enroll either earlier or new edits.
  await change({ scheduleEnabled:true });
  assert.equal(publicImprovementSettings(settingsOf(await read())).includeEdits, false);
  assert.deepEqual((await examples(cid)).map(item => item.response), ['Use the side room.']);
  await change({ includeEdits:true });
  const same = await setTurnEdit(cid, tid, { text:'Use the front room.' }, 5);
  assert.deepEqual(same.edited, { text:'Use the front room.', at:3 });
  assert.deepEqual((await examples(cid)).map(item => item.response), ['Use the side room.']);
  memoryAllowed=false;
  await setTurnEdit(cid, offId, { text:'Start at seven.' }, 8);
  assert.equal((await examples(cid)).length,0);
  memoryAllowed=true;
  assert.deepEqual((await examples(cid)).map(item => item.response), ['Use the side room.']);
  const edited = await setTurnEdit(cid, tid, { text:'Use the courtyard.' }, 10);
  assert.equal(edited.edited.at,10);
  assert.deepEqual((await examples(cid)).map(item => [item.source,item.response]), [['edited','Use the courtyard.']]);
  const source = await read();
  const { records } = workspaceExportRecords({ ['task:' + cid]:source['task:' + cid] }, 'test-source');
  assert.equal(records['task:'+cid].turns[0].feedback.edited.consent, undefined);
  assert.equal(source['task:'+cid].turns[0].feedback.edited.consent, settingsOf(source).editConsent);
  const archived = await sealWorkspace({ records: workspaceRecords(records, { owner:'test-source' }).records }, new Map(), 'synthetic test passphrase');
  try {
    const opened = await openWorkspace(archived.handle, 'synthetic test passphrase');
    try {
      const ids = new Map();
      const map = old => { if (!ids.has(old)) ids.set(old, crypto.randomUUID()); return ids.get(old); };
      const { records: imported } = workspaceRecords(opened.manifest.records, { map, importing:true, owner:'test-destination' });
      const original = actor, ticket = crypto.randomUUID();
      actor = new Project();
      await change({ scheduleEnabled:true });
      await change({ includeEdits:true });
      await actor.workspaceRestore('begin', ticket, opened.receipt, '{}');
      await actor.workspaceRestore('commit', ticket, opened.receipt, JSON.stringify(imported));
      const restored = (await read())['task:'+map(cid)].turns[0].feedback.edited;
      assert.deepEqual(restored, { text:'Use the courtyard.', at:10 });
      assert.deepEqual((await examples(map(cid))).map(item => [item.source,item.response]), [['good','Use the side room.']]);
      actor = original;
    } finally { await opened.plain.close(); }
  } finally { await archived.handle.close(); }
  await change({ includeEdits:false });
  assert.equal((await read())['task:'+cid].turns[0].feedback.edited.text, 'Use the courtyard.');
  assert.deepEqual((await examples(cid)).map(item => item.response), ['Use the side room.']);
  await change({ includeEdits:true });
  assert.deepEqual((await examples(cid)).map(item => item.response), ['Use the side room.']);
  console.log('Edit eligibility, encrypted cross-account transfer and opt-out passed.');
}
