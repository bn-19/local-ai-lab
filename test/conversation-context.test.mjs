import assert from 'node:assert/strict';
import test from 'node:test';
import { conversationMessages, describeContext, fitHistory, generateInContext } from '../lib/conversation-context.mjs';
import { recoverMissingContext } from '../lib/context-search.mjs';

const system = 'Answer the latest request.';
const chatInput = (history, request) => fitHistory({ history, request }, system, 4096, 768, true);
const exchange = (id, request, response) => ({ id, request, response });
const long = exchange('paste', 'Read the pasted notes.', 'A separately filed reference. '.repeat(150));
const last = exchange('recent', 'Acknowledge the notes.', 'Done.');

test('a vague correction survives with its source and the latest request stays last', () => {
  const history = [
    exchange('day', 'The orchestra rehearsal is on Monday.', 'Understood.'),
    exchange('change', 'Actually, make that Tuesday.', 'Updated.'),
    long, last,
  ];
  const question = 'Which day is the orchestra rehearsal?';
  const packed = chatInput(history, question);
  const messages = conversationMessages(system, packed);
  assert.equal(messages[0].content, system);
  assert.equal(messages.at(-1).content, question);
  assert.deepEqual(packed.history, [{ request: last.request, response: last.response }]);
  assert.deepEqual(packed.earlierExchanges.map(e => e.turn), [1, 2]);
  const info = describeContext(packed, history);
  assert.deepEqual(info.sources.map(ref => ref.turnId), ['day', 'change']);
  assert.equal(history[1].request.slice(info.sources[1].request[0], info.sources[1].request[0] + info.sources[1].request[1]), 'Actually, make that Tuesday.');
  assert.equal(history.length, 4);
});

test('retrieve an assistant passage buried inside a long answer while preserving exact whitespace', () => {
  const answer = 'A quiet morning. '.repeat(270) + 'The instrument rack held exactly two lutes.\n  The lute case was green.' + ' Later the doors closed.'.repeat(60);
  const history = [exchange('long-answer','Describe the storeroom.',answer), long, last];
  const question = 'What was in the instrument rack and what color was the lute case?';
  const packed = chatInput(history, question);
  const source = describeContext(packed, history).sources.find(ref => ref.turnId === 'long-answer');
  const [start, length] = source.response;
  assert.ok(start > 4000);
  assert.equal(answer.slice(start, start + length), packed.earlierExchanges[0].assistant);
  assert.match(packed.earlierExchanges[0].assistant, /two lutes\.\n  The lute case was green/);
});

test('a standing instruction remains available across subjects and a later correction follows it', () => {
  const history = [
    exchange('rule', 'For the rest of this chat, end greetings with Pine.', 'Understood.'),
    exchange('update', 'Actually, end them with Larch.', 'Understood.'),
    long, last,
  ];
  const packed = chatInput(history, 'Welcome a new volunteer in one sentence.');
  assert.deepEqual(packed.earlierExchanges.map(e => e.user), [history[0].request, history[1].request]);
  const fresh = chatInput([], 'Welcome a new volunteer in one sentence.');
  assert.equal(fresh.earlierExchanges, undefined);
  assert.equal(describeContext(fresh, []), undefined);
});

test('Unicode, escaping and omitted personal notes are charged to the serialized model input', () => {
  const history = [
    exchange('museum', '博物館で青い陶器を見ました。', '記録しました。'),
    exchange('padding', 'A separate job.', '\\"'.repeat(5000)),
    last,
  ];
  const request = '博物館の陶器は何色でしたか？';
  const packed = chatInput(history, request);
  assert.ok(packed.earlierExchanges.some(turn => turn.user.includes('青い陶器')));
  const supplied = ['word '.repeat(900)];
  const limited = fitHistory({ history, request, earlierUserMessages: supplied }, system, 2048, 768, true);
  assert.deepEqual(limited.earlierUserMessages, []);
  assert.equal(supplied.length, 1);
  assert.ok(Buffer.byteLength(JSON.stringify(conversationMessages(system, limited))) <= 2048 - 768 - 128);
  assert.equal(limited.request, request);
});

test('short chats preserve their original messages and unrelated long chats keep the recent exchange', () => {
  const short = chatInput([last], 'OK?');
  assert.deepEqual(conversationMessages(system,short).map(m => m.content), [system,last.request,last.response,'OK?']);
  assert.equal(describeContext(short, [last]), undefined);
  const packed = chatInput([long, last], 'Pick a roadside flower.');
  assert.equal(packed.earlierExchanges, undefined);
  assert.deepEqual(describeContext(packed, [long, last]), {used:1,total:2});
});

test('the MLX tokenizer can admit full history and only a real context overflow retries with excerpts', async () => {
  const full = { history:[exchange('early','Opening day is Tuesday.','OK'),long,last], request:'What is opening day?' };
  const model = {runtime:'mlx',context:4096};
  const run = generate => generateInContext(full,system,model,768,true,generate);
  const accepted = await run(async input => input.history.length);
  assert.equal(accepted.result,3);
  const attempts = [];
  const retried = await run(async input => {
    attempts.push(input);
    if (attempts.length === 1) throw Object.assign(Error('Over tokenizer limit'), {code:'MODEL_CONTEXT_OVERFLOW'});
    return 'Tuesday';
  });
  assert.equal(retried.input, attempts[1]);
  assert.deepEqual(attempts.map(input=>input.history.length),[3,1]);
  assert.equal(retried.input.earlierExchanges[0].user,full.history[0].request);
  let calls = 0;
  await assert.rejects(run(async () => { calls++; throw Error('Device was cancelled'); }), /cancelled/);
  assert.equal(calls,1);
  const ollama = await generateInContext(full,system,{...model,runtime:'ollama'},768,true,async input=>input.history.length);
  assert.equal(ollama.result,1);
});

test('a local search can select an omitted source, and only the original words reach the answer', async () => {
  const history = [exchange('source','I left the parcel at the grocer.','OK.'), long, last];
  const full = {history,request:'Where was my delivery deposited?'};
  const model = {runtime:'ollama',context:4096};
  const first = {input:chatInput(history,full.request),result:{value:'UNKNOWN',elapsedMs:2}};
  let retryInput;
  const recovered = await recoverMissingContext(full,first,new AbortController().signal,
    async ({ question, excerpts }) => {
      assert.match(question,/delivery deposited/);
      const matched = excerpts.find(item => item.user.includes('parcel'));
      return {value:{turn:matched.turn,quote:'the grocer',extra:'unverified detail'},elapsedMs:3};
    }, search =>
      generateInContext(full,system,model,768,true,async input => {
        retryInput = input;
        return {value:'At the grocer.',elapsedMs:7};
      },search));
  assert.equal(recovered.expandedSearch,true);
  assert.equal(recovered.result.elapsedMs,12);
  assert.equal(recovered.input.earlierExchanges[0].user,history[0].request);
  assert.doesNotMatch(JSON.stringify(conversationMessages(system,retryInput)), /unverified detail/);
  assert.match(conversationMessages(system,retryInput).at(-1).content, /Verbatim supporting phrase: "the grocer"[\s\S]*Where was my delivery deposited\?$/);
  const lookup = () => assert.fail('Lookup must stay within eligible, omitted history');
  const signal = new AbortController().signal;
  const empty = {input:{history:[]},result:first.result};
  assert.equal(await recoverMissingContext({...full,history:[]},empty,signal,lookup,lookup),empty);
  assert.equal(await recoverMissingContext({...full,request:'Which password did I choose for Hazelbrook?'},first,signal,lookup,lookup),first);
  const answered = {...first,result:{value:'At the grocer.',elapsedMs:2}};
  assert.equal(await recoverMissingContext(full,answered,signal,lookup,lookup),answered);
  const fabricated = await recoverMissingContext(full,first,signal,async () => ({value:{turn:99999},elapsedMs:1}),lookup);
  assert.equal(fabricated.input,first.input);
  await assert.rejects(recoverMissingContext(full,first,signal,async () => { throw Error('Device unavailable'); },lookup),/Device unavailable/);
  const cancelled = new AbortController();
  await assert.rejects(recoverMissingContext(full,first,cancelled.signal,async () => {
    cancelled.abort();
    throw new SyntaxError('unreadable response');
  },lookup),/abort/i);
});
