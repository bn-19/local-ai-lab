import test from 'node:test';
import assert from 'node:assert/strict';
import { validateToolRequest, validateWholeFileScope } from '../lib/reusable-tools.mjs';

test('whole-file sales setup rejects requested date filters rather than substituting a whole-file total', () => {
  for (const request of [
    'Total sales for April', 'Total sales for May', 'May sales only', 'Sales April to May',
    'Show 5/1 to 5/31 revenue', 'Show Q2 revenue', 'Give me the month-end sales total for the entire file',
  ]) {
    assert.throws(() => validateToolRequest({ request }), /No calculation was run/, request);
  }
  for (const request of ['May I see total sales?', 'How much sales revenue including refunds?', 'Sales for the entire CSV']) {
    assert.equal(validateToolRequest({ request }), request);
    assert.doesNotThrow(() => validateWholeFileScope(request));
  }
});
