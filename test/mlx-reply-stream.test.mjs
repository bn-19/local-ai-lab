import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { workerReplyStream } from '../lib/reply-stream.mjs';
import { runChatWorker } from '../lib/conversation-model.mjs';
import { runLocalProcess } from '../lib/local-process.mjs';

const plain = (executable, args) => ({ command: executable, args });
const output = { raw: 'Hello, wörld.\n☕', complete: true, adapterSHA256: null, elapsedMs: 12 };

test('worker progress lines become cumulative text, in order, and end with the saved reply', () => {
  const seen = [];
  const stream = workerReplyStream((text, state) => seen.push([text, state.done]), { maxLineChars: 200 });
  for (const line of [
    'Fetching 9 files',                               // a library message, not JSON
    '{"type":"text","text":"Hel"}',
    '{"type":"text","text":"lo"',                     // cut off
    '{"type":"text","text":"lo, "}',
    '{"type":"other","text":"x"}',                    // not a text record
    '{"type":"text","text":42}',                      // not text
    '{"type":"text","text":""}',                      // nothing new
    'null',
    '[1,2]',
    JSON.stringify({ type: 'text', text: 'x'.repeat(300) }), // longer than a line may be
    '{"type":"text","text":"wörld."}',
  ]) stream.line(line);
  assert.equal(stream.text, 'Hello, wörld.');
  stream.finish('Hello, wörld.');
  assert.deepEqual(seen, [['Hel', false], ['Hello, ', false], ['Hello, wörld.', false], ['Hello, wörld.', true]]);
});

test('a failing preview never stops the reply, and collection stops at its bound', () => {
  const stream = workerReplyStream(() => { throw Error('view'); }, { maxChars: 5 });
  stream.line('{"type":"text","text":"abc"}');
  stream.line('{"type":"text","text":"def"}');
  stream.line('{"type":"text","text":"g"}');
  assert.equal(stream.text, 'abc', 'pieces past the bound are not collected');
  assert.doesNotThrow(() => stream.finish('abcdefg'));
  assert.doesNotThrow(() => workerReplyStream(undefined).line('{"type":"text","text":"a"}'));
});

async function fakeWorker(run, lines) {
  // Prints progress (and noise) on stdout and stderr, then writes output.json
  // the way the MLX worker does.
  const script = `const fs=require('node:fs'),path=require('node:path');
const [run,lines,out]=process.argv.slice(1);
for(const line of JSON.parse(lines))process.stdout.write(line+'\\n');
process.stderr.write('a warning\\n');
fs.writeFileSync(path.join(run,'output.json'),out);`;
  const calls = [];
  const launch = (command, args, options) => {
    calls.push({ args, options });
    return runLocalProcess(process.execPath, ['-e', script, run, JSON.stringify(lines), JSON.stringify(output)],
      { ...options, marker: undefined });
  };
  return { calls, launch };
}

test('a plain-text MLX reply streams through the wrapper and returns the same result as a whole reply', async () => {
  const run = await mkdtemp(path.join(tmpdir(), 'local-lab-mlx-stream-'));
  try {
    const lines = ['Loading model', '{"type":"text","text":"Hello, "}', 'not json {', '{"type":"text","text":"wörld.\\n"}', '{"type":"text","text":"☕"}'];
    const seen = [];
    const streamed = await fakeWorker(run, lines);
    const messages = [{ role: 'user', content: 'Hi' }];
    const result = await runChatWorker('python', run, { messages, onText: (text, state) => seen.push([text, state.done]),
      jobId: 'job-1', command: plain, launch: streamed.launch });
    assert.deepEqual(streamed.calls[0].args, ['-I', 'scripts/mlx-reply-stream.py', run]);
    assert.equal(typeof streamed.calls[0].options.onStdoutLine, 'function');
    assert.deepEqual(streamed.calls[0].options.marker, { path: '.local-lab/training-runtime-active.json', jobId: 'job-1' });
    assert.deepEqual(seen, [['Hello, ', false], ['Hello, wörld.\n', false], ['Hello, wörld.\n☕', false], ['Hello, wörld.\n☕', true]]);

    const whole = await fakeWorker(run, lines);
    const unstreamed = await runChatWorker('python', run, { messages, jobId: 'job-1', command: plain, launch: whole.launch });
    assert.deepEqual(whole.calls[0].args, ['-I', 'scripts/email-chat-worker.py', run]);
    assert.equal(whole.calls[0].options.onStdoutLine, undefined);
    assert.deepEqual(result, unstreamed);
    assert.deepEqual(result, output);

    // A preview that throws on every update still returns the reply.
    const failing = await fakeWorker(run, lines);
    assert.deepEqual(await runChatWorker('python', run, { messages, onText: () => { throw Error('view'); },
      command: plain, launch: failing.launch }), output);
  } finally {
    await rm(run, { recursive: true, force: true });
  }
});

test('structured MLX replies never stream', async () => {
  const run = await mkdtemp(path.join(tmpdir(), 'local-lab-mlx-schema-'));
  try {
    const seen = [];
    const fake = await fakeWorker(run, ['{"type":"text","text":"{\\"a\\":1}"}']);
    const result = await runChatWorker('python', run, { onText: text => seen.push(text), command: plain, launch: fake.launch });
    assert.deepEqual(fake.calls[0].args, ['-I', 'scripts/email-chat-worker.py', run]);
    assert.equal(fake.calls[0].options.onStdoutLine, undefined);
    assert.deepEqual(seen, []);
    assert.deepEqual(result, output);
  } finally {
    await rm(run, { recursive: true, force: true });
  }
});

const python = spawnSync('python3', ['--version']).status === 0 ? 'python3' : null;

// Runs the real wrapper and the real, unchanged worker against a stand-in for
// mlx and mlx_lm (MLX itself needs Apple Silicon).
test('the wrapper reports the worker\'s own reply while it is written', { skip: !python && 'python3 is unavailable' }, async () => {
  const fake = await mkdtemp(path.join(tmpdir(), 'local-lab-fake-mlx-'));
  await mkdir(path.resolve('.local-lab/reports'), { recursive: true });
  const run = await mkdtemp(path.resolve('.local-lab/reports', 'stream-test-'));
  try {
    await mkdir(path.join(fake, 'mlx'));
    await mkdir(path.join(fake, 'mlx_lm'));
    await writeFile(path.join(fake, 'mlx', '__init__.py'), '');
    await writeFile(path.join(fake, 'mlx', 'core.py'), 'def set_memory_limit(n): pass\ndef set_cache_limit(n): pass\n');
    await writeFile(path.join(fake, 'mlx_lm', 'sample_utils.py'), 'def make_sampler(temp): return None\n');
    await writeFile(path.join(fake, 'mlx_lm', '__init__.py'), `from types import SimpleNamespace
class Tokenizer:
    def apply_chat_template(self, messages, **kwargs): return [1, 2, 3]
def load(path, adapter_path=None, trust_remote_code=False):
    print("Fetching 9 files")
    return object(), Tokenizer()
def stream_generate(model, tokenizer, prompt, sampler, max_tokens):
    pieces = ["Hel", "lo, ", "w\\u00f6rld.", "\\n\\u2615 {\\"type\\": \\"text\\"}", ""]
    for i, text in enumerate(pieces):
        yield SimpleNamespace(text=text, finish_reason="stop" if i == len(pieces) - 1 else None)
`);
    await writeFile(path.join(run, 'input.json'), JSON.stringify({ model: '/nonexistent', adapter: null, system: 'S', brief: {}, budget: null,
      messages: [{ role: 'user', content: 'Hi' }] }));
    // The test cannot use -I: the stand-in packages come from PYTHONPATH.
    const command = (executable, args) => ({ command: executable, args: args.filter(arg => arg !== '-I') });
    const launch = (executable, args, options) => runLocalProcess(executable, args,
      { ...options, marker: undefined, env: { ...options.env, PYTHONPATH: fake } });
    const seen = [];
    const streamed = await runChatWorker(python, run, { messages: [{ role: 'user', content: 'Hi' }],
      onText: (text, state) => seen.push([text, state.done]), command, launch });
    const reply = 'Hello, wörld.\n☕ {"type": "text"}';
    assert.equal(streamed.raw, reply);
    assert.equal(streamed.complete, true);
    assert.deepEqual(seen.map(([text]) => text), ['Hel', 'Hello, ', 'Hello, wörld.', reply, reply]);
    assert.deepEqual(seen.map(([, done]) => done), [false, false, false, false, true]);
    const whole = await runChatWorker(python, run, { command, launch });
    assert.deepEqual({ ...whole, elapsedMs: 0 }, { ...streamed, elapsedMs: 0 }, 'the wrapper changes nothing the worker writes');
    assert.equal(JSON.parse(await readFile(path.join(run, 'output.json'), 'utf8')).raw, reply);
  } finally {
    await rm(run, { recursive: true, force: true });
    await rm(fake, { recursive: true, force: true });
  }
});

// A failed worker's message is saved on the job record, so the streamed
// preview (model text on stdout) must not end up in it; stderr still explains
// the failure. Without a preview, stdout stays in the message as before.
test('a failing streamed reply keeps the preview text out of the saved error', async () => {
  const script = `process.stdout.write(JSON.stringify({type:'text',text:'SECRET PREVIEW'})+'\\n');
process.stderr.write('Traceback: worker failed\\n');process.exit(1);`;
  const streamed = runLocalProcess(process.execPath, ['-e', script], { onStdoutLine: () => {} });
  await assert.rejects(streamed, error => {
    assert.match(error.message, /Local process failed \(1\): Traceback: worker failed/);
    assert.doesNotMatch(error.message, /SECRET PREVIEW/);
    return true;
  });
  await assert.rejects(runLocalProcess(process.execPath, ['-e', script]), /SECRET PREVIEW/);
});
