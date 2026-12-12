import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { catalog } from '../lib/model-catalog.mjs';
import { selectTextSetup } from '../lib/conversation-model.mjs';
import { conversationPlan } from '../lib/conversations.mjs';
import { checkResponseFormat, conversationMessages, fitHistory, generationBudget, keepRequestedWording, normalizeLabelledRows, makeTaskPlan, responseGuidance, responseTokens, reviewExactAnswer, understandTask } from '../lib/task-plan.mjs';
import { checkedExamples } from '../lib/task-tuning.mjs';
import { macFacts } from './fixtures/mac-profiles.mjs';
import { conversationKind } from '../web/src/task-routing.js';

const machine = macFacts(32, 16, 70);
const environment = { machine, runtimes:{ollama:{ready:true}}, models:[] };
const cold = { modelCached:false, runtimeReady:false, setupDownloadBytes:180_000_000 };
const select = (request, env=environment, cached=cold, bound) => selectTextSetup('general',request,bound,env,cached);

test('an explicit verbatim revision preserves the requested passage and keeps the new work', () => {
  const original = 'The doors open at noon. We will bring the programs.';
  const revised = keepRequestedWording('Keep the first sentence unchanged, and make the second a question.', original, 'Doors open at noon. Who will bring the programs?');
  assert.equal(revised.text, 'The doors open at noon. Who will bring the programs?');
  assert.equal(revised.checks[0].passed, true);
  assert.equal(keepRequestedWording('Leave the last paragraph verbatim.', 'Old options\n\nContact Robin.', 'New options\nwith pricing\n\nAsk Robin.').text, 'New options\nwith pricing\n\nContact Robin.');
  assert.equal(keepRequestedWording('Preserve the second line word for word.', 'One\nTwo\nThree', 'A\nB\nC').text, 'A\nTwo\nC');
  const partial = keepRequestedWording('Keep the first sentence unchanged.', original, 'Who brings programs?');
  assert.equal(partial.text, 'Who brings programs?');
  assert.equal(partial.checks[0].passed, false);
  assert.deepEqual(keepRequestedWording("Don't keep the first sentence unchanged.", original, 'New start.'), {text:'New start.', checks:[]});
});

test('download review, model changes and exact replay are enforced before work is queued', () => {
  const probe=spawnSync(process.execPath,['--experimental-test-module-mocks',fileURLToPath(new URL('./fixtures/planned-conversation.mjs',import.meta.url))],{encoding:'utf8',timeout:15000});
  assert.equal(probe.status,0,probe.stdout+probe.stderr);
});

test('the same Mac plans unrelated work from the actual request and binds consent to the reviewed download', () => {
  const code = 'Write a Python function for sorting sheet music.';
  const setup = select(code), cached = select(code,{...environment,models:[catalog[1]]});
  assert.equal(setup.model.id,catalog[1].id);
  assert.equal(cached.model.id,setup.model.id); assert.equal(cached.downloadGB,0);
  const warm=select(code,environment,{modelCached:true,runtimeReady:true,setupDownloadBytes:0});
  assert.equal(warm.model.runtime,'mlx');assert.equal(warm.downloadGB,0);
  assert.notEqual(makeTaskPlan('general',code,setup).key,makeTaskPlan('general',code,cached).key);
  const ordinary = select('Teach me a memory technique for learning names.');
  assert.equal(ordinary.model.runtime,'mlx');
  assert.equal(select('Suggest a dress code for our recital.').model.runtime,'mlx');
  assert.equal(select(code,environment,cold,ordinary.model).model.id,ordinary.model.id);
  assert.equal(select('Train a model for Python examples.').model.runtime,'mlx');
  // An 8 GB Mac tunes the smaller reviewed base; below 8 GB nothing tunes.
  const eight = select('Tune a local model for short labels.',{...environment,machine:macFacts(8, 8, 70)});
  assert.equal(eight.error, null); assert.equal(eight.model.id, 'Qwen/Qwen3-1.7B-MLX-4bit');
  assert.match(select('Tune a local model for short labels.',{...environment,machine:macFacts(6, 6, 70)}).error,/about 8 GB in all/);
  assert.equal(select('Teach me a memory technique.',{...environment,machine:{...machine,availableMemoryGB:4}}).model.id,catalog[1].id);
  assert.match(select(code,{...environment,machine:{...machine,freeDiskGB:0}}).error,/disk/);
});

test('long chats keep whole recent exchanges and the current request while preserving the saved history', () => {
  const history=[{request:'old',response:'x'.repeat(7000)},{request:'recent',response:'Keep the flute.'}];
  const input={request:'Revise the schedule.',history,taskBrief:{deliverable:'Schedule'}};
  const packed=fitHistory(input,'system',4096,768);
  assert.deepEqual(packed.history,[history[1]]);assert.equal(input.history.length,2);
  assert.deepEqual(packed.taskBrief,input.taskBrief);assert.equal(packed.request,input.request);
});

test('follow-ups reach the model as the last user message with separate assistant history', () => {
  const messages=conversationMessages('Local chat',{ history:[{request:'Earlier topic',response:'Earlier answer'}],
    request:'A different question',taskBrief:{objective:'Original topic'} });
  assert.deepEqual(messages.map(m=>m.role),['system','user','assistant','user']);
  assert.equal(messages.at(-1).content,'A different question');
});

test('a review can correct a numerical answer without breaking an explicit requested format', async () => {
  const signal=new AbortController().signal;
  const run = text => reviewExactAnswer({}, {}, {}, 'Return valid JSON for 2 plus 3.', [], '4', signal,
    async()=>({value:{verdict:'replace',evidence:['2 + 3 = 5'],text},elapsedMs:8}));
  assert.equal((await run('5')).text,'5');
  assert.equal((await run('The answer is five.')).text,'4');
});

test('planned code replies communicate the evidence contract to the MLX reviewer', () => {
  const fixture = fileURLToPath(new URL('./fixtures/mlx-review-conversation.mjs', import.meta.url));
  const probe = spawnSync(process.execPath, ['--experimental-test-module-mocks', fixture], { encoding: 'utf8', timeout: 15000 });
  assert.equal(probe.status, 0, probe.stdout + probe.stderr);
});

test('unsupported output is explained before setup while text about the same subject uses chat', async () => {
  assert.match((await conversationPlan({request:'Render a short video of a lighthouse.'})).error,/storyboard/);
  assert.equal(conversationKind('Create a video script about a lighthouse.'),'general');
  assert.equal(conversationKind('Draw a watercolor of a lighthouse.'),'image');
  assert.equal(conversationKind('Teach me to recognize a musical rest.'),'general');
});

test('the model interprets arbitrary goals, malformed specifications fall back and cancellation propagates',async () => {
  const request='Create a rehearsal schedule for a quartet.', spec={objective:'Schedule a rehearsal',deliverable:'Schedule',constraints:[]};
  const controller=new AbortController();
  const run=value=>understandTask({}, {}, {}, request,controller.signal,async (_j,_m,_b,input)=>{assert.equal(input.request,request);return {value};});
  assert.deepEqual(await run(spec),spec);assert.equal(await run({objective:'guess'}),null);
  controller.abort();await assert.rejects(run(spec),/abort/i);
});

test('inference budgets grow with context and observable output constraints can be checked across subjects', () => {
  assert.equal(generationBudget({context:8192},300,responseTokens('Answer in one sentence.')).contextTokens,2048);
  assert.equal(generationBudget({context:8192},5000,responseTokens('Give a detailed answer.')).contextTokens,8192);
  assert.deepEqual(checkResponseFormat('Explain it in three bullets.','- a\n- b\n- c').map(c=>c.passed),[true]);
  assert.equal(checkResponseFormat('Return valid JSON.','a plain sentence')[0].passed,false);
  assert.equal(checkResponseFormat('Use under 3 words.','one two three')[0].passed,false);
});

test('task tuning uses separate examples and rejects duplicate test requests', () => {
  const pairs=Array.from({length:6},(_,i)=>({request:'Part '+i,response:'A'}));
  assert.deepEqual(checkedExamples(pairs),pairs);
  assert.throws(()=>checkedExamples(pairs.slice(0,4)),/6 to 12/);
  assert.throws(()=>checkedExamples([...pairs,{...pairs[0],request:' PART  0 '}]),/different request/);
});

test('checks discrete numeric rows only for explicit output lines', () => {
  const request = 'Return only two lines in the format Item: total.';
  assert.deepEqual(checkResponseFormat(request, 'Red: 8\nBlue: -1.25').map(c=>c.passed), [true,true]);
  assert.deepEqual(checkResponseFormat(request, 'Item: Red 8, Blue -1.25').map(c=>c.passed), [false,false]);
  assert.deepEqual(checkResponseFormat('Print JSON. Read only two lines of the file.', '{}'), []);
});

test('flags a generic tutoring prompt only when the learner asked for a hint', () => {
  assert.equal(checkResponseFormat('Give me the first hint as a question.', 'What is the first step you would take?')[0].passed,false);
  assert.deepEqual(checkResponseFormat('Give me the first hint as a question.', 'Which number could you subtract from both sides?').map(c=>c.passed),[true,true]);
  assert.deepEqual(checkResponseFormat("Don't give hints. Solve it.", 'The answer is 3.'),[]);
});

test('normalizes repeated numeric field prefixes without changing amounts', () => {
 const request='Return only two lines in the format Project: total.';
 assert.equal(normalizeLabelledRows(request,'Project: Orchid, 8\nProject: Maple, -6.25'),'Orchid: 8\nMaple: -6.25');
 assert.equal(normalizeLabelledRows(request,'Project: Orchid, 8\nProject: Orchid, 1'),'Project: Orchid, 8\nProject: Orchid, 1');
 assert.equal(normalizeLabelledRows(request,'Project: 8\nOther: 5'),'Project: 8\nOther: 5');
 assert.equal(checkResponseFormat('I subtracted 2. Give me the next hint.', 'After subtracting 2, what would be the next step?')[0].passed,false);
});


test('short direct drafts keep the requested name with Unicode-aware exact boundaries', () => {
  assert.equal(responseGuidance('Write one brief thank-you sentence to Rowan for returning my book.').oneSentence,true);
  const prompt = 'Write a warm one-sentence note to Amélie for watering the plants.';
  assert.equal(responseGuidance(prompt).recipient, 'Amélie');
  for (const [answer, expected] of [
    ['Amélie, thanks for watering the plants!', true],
    ['Ame\u0301lie, thanks for watering the plants!', true],
    ['Amélien, thanks for watering the plants!', false],
    ['Thanks for watering the plants!', false],
  ]) assert.equal(checkResponseFormat(prompt, answer)[0].passed, expected, answer);
  assert.equal(responseGuidance('Draft a short message for Samira Chen inviting her to the Cedar Room on Friday.').recipient,'Samira Chen');
  assert.equal(responseGuidance('Write exactly one sentence addressed to Rowan by name, thanking Rowan for returning my book. Start with Rowan’s name. No subject line.').recipient,'Rowan');
  assert.deepEqual(checkResponseFormat(prompt, 'Amélie, thank you for watering the plants. I appreciate it.').map(c=>c.passed),[true,false]);
  assert.equal(responseGuidance('Can you write a short note to Amélie for watering the plants?').recipient,'Amélie');
  assert.equal(responseGuidance('Can you write a short note to Amélie…').recipient,'Amélie');
  const noSubject = responseGuidance('Write a short note to Amélie. Do not include a subject line.');
  assert.equal(noSubject.recipient,'Amélie');
  assert.equal(noSubject.noSubject,true);
  const opening = 'Write one sentence to Rowan for returning my book. Start with Rowan’s name.';
  assert.equal(checkResponseFormat(opening, 'Thanks, Rowan!')[0].passed, false);
  assert.equal(checkResponseFormat(opening, 'Rowan, thanks!')[0].passed, true);
  for (const request of [
    'Write a note for Monday announcing the change.',
    'Write a note to Rowan and Casey for lending me a book.',
    'Write a note to Rowan for returning the book. Do not use a name.',
    'Can you write a note to Rowan? Do not include a subject line. Redact the name.',
    'Write a short note to Amélie. Do not include a subject line or use a name.',
    'Write a short note to Amélie and Rowan. Do not include a subject line.',
    'Write one sentence explaining why Rowan left.',
    'Write a note addressed to Rowan, thanking Casey for returning the book.',
    'Change the name to Casey.',
  ]) assert.equal(responseGuidance(request).recipient,null,request);
});
