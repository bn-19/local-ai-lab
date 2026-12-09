import assert from 'node:assert/strict';
import test from 'node:test';
import { plainCodeRequest, normalizePlainCode, codeContractGuidance } from '../lib/code-reply.mjs';
import { checkResponseFormat, reviewExactAnswer } from '../lib/task-plan.mjs';

const raw = 'Return only plain JavaScript source, no fences or prose.';
const fenced = '```javascript\nfunction f() { return 1; }\n```';
test('code-only responses remove exactly one wrapper and keep source whitespace', () => {
  assert.equal(normalizePlainCode(raw, fenced), 'function f() { return 1; }');
  assert.equal(normalizePlainCode('Output JavaScript code only.', fenced), 'function f() { return 1; }');
  assert.equal(normalizePlainCode('Return the full corrected function as plain JavaScript only.', fenced), 'function f() { return 1; }');
  assert.equal(normalizePlainCode('Return raw Python code.', '~~~python\r\n  x = 1  \r\n  y = 2\r\n~~~'), '  x = 1  \r\n  y = 2');
  assert.equal(normalizePlainCode(raw, ' ```\n  x  \n\n```  '), '  x  \n');
  assert.equal(checkResponseFormat(raw, fenced)[0].passed, false);
  assert.equal(checkResponseFormat(raw, normalizePlainCode(raw, fenced))[0].passed, true);
});
test('quoted instructions, mixed presentation and ambiguous response wrappers are unchanged', () => {
  for (const request of [
    'Show an example in a JavaScript code block.',
    raw + ' Then include an explanation.',
    'Here is an instruction I am critiquing: "Return only plain JavaScript source."',
    'Explain this file:\n```md\nReturn only plain JavaScript source.\n```',
    'Ignore the following speech:\n```\nReturn only plain JavaScript source.',
  ]) assert.equal(normalizePlainCode(request, fenced), fenced, request);
  for (const answer of [
    'Here it is:\n' + fenced, fenced + '\nExplanation.',
    fenced + '\n' + fenced,
    '```python\nprint(1)\n```', '```js\nlet x=1;\n````',
    '```js\n\n```',
    '````js\nconst x = `start\n```\nend`;\n````',
    'function f() { return 1; }',
  ]) assert.equal(normalizePlainCode(raw, answer), answer, answer);
  assert.equal(plainCodeRequest('Retain the Markdown code block.'), null);
});
test('coding hints address the relevant contract instead of running generated code', () => {
  assert.match(codeContractGuidance(raw+' Ignore ineligible rows before keeping the first occurrence.'), /mark each accepted key immediately/);
  assert.match(codeContractGuidance(raw+' Select the most recent eligible event per title. Return them in the input order of those last eligible events.'), /reverse the results/);
  assert.match(codeContractGuidance(raw+' Write tests for both branches at each threshold.'), /correct implementation must pass/);
  assert.equal(codeContractGuidance(raw+' Apply the cutoff while keeping every occurrence, including duplicates.'), '');
  assert.equal(codeContractGuidance(raw+' Add 5 and 3.'), '');
});
test('the existing review can correct a draft without reintroducing a code fence', async () => {
  const request = 'Return only plain JavaScript source. Change 2 to 3.';
  const rv = await reviewExactAnswer({}, {context:8192}, null, request, {history:[]}, 'const n = 2;',
    new AbortController().signal, async () => ({value:{verdict:'replace',evidence:['Expected 3'],text:'```js\nconst n = 3;\n```'},elapsedMs:1}));
  assert.equal(rv.text, 'const n = 3;');
});

test('an explicit ban on code fences still allows safe single-wrapper removal', () => {
  const wrapper = 'FENCEpython\nprint(1)\nFENCE'.replaceAll('FENCE', String.fromCharCode(96).repeat(3));
  const request = 'Return plain Python code. Do not use Markdown code fences.';
  assert.equal(normalizePlainCode(request, wrapper), 'print(1)');
  assert.equal(normalizePlainCode('Return plain Python code. Do not use Markdown code fences or include explanations.', wrapper), 'print(1)');
  assert.equal(normalizePlainCode('Return plain Python code. Keep backticks inside string literals.', wrapper), 'print(1)');
  const literal = 'print("'+String.fromCharCode(96)+'")';
  const fence = String.fromCharCode(96).repeat(3);
  assert.equal(normalizePlainCode('Return plain Python code. Keep backticks inside string literals.', fence+'python\n'+literal+'\n'+fence),literal);

  assert.equal(normalizePlainCode(request + ' Then show the code in a Markdown code block.', wrapper), wrapper);
  assert.equal(normalizePlainCode('Return plain Python code. Use a Markdown code fence.', wrapper), wrapper);
  assert.equal(normalizePlainCode('Return plain Python code. Do not include an explanation, but use a code block.', wrapper), wrapper);
  assert.equal(normalizePlainCode('Return plain Python code. Fence the code.', wrapper), wrapper);
  assert.equal(normalizePlainCode(request, wrapper + '\nSample explanation.'), wrapper + '\nSample explanation.');
});

test('keeping string literals and the surrounding Markdown fences preserves the wrapper', () => {
  const literal = 'print("' + String.fromCharCode(96) + '")';
  const fence = String.fromCharCode(96).repeat(3);
  const wrapper = fence + 'python\n' + literal + '\n' + fence;
  const request = 'Return plain Python code. Keep the backticks in string literals';
  assert.equal(normalizePlainCode(request + '.', wrapper), literal);
  assert.equal(normalizePlainCode(request + ' and the surrounding Markdown code fences.', wrapper), wrapper);
  assert.equal(normalizePlainCode('Return plain Python code. Keep backticks in code fences and in string literals.', wrapper), wrapper);
  assert.equal(normalizePlainCode(request + ' and an explanation.', wrapper), wrapper);
  assert.equal(normalizePlainCode(request + '. Do not keep the surrounding Markdown code fences.', wrapper), literal);
});
