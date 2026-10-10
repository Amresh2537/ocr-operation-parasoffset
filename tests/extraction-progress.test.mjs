import test from 'node:test';
import assert from 'node:assert/strict';
import { nextExtractionPage, recoverExtractionRows } from '../src/lib/extraction-progress.mjs';
import { canRetryExtraction } from '../src/lib/extraction-policy.js';

test('resume chooses first unfinished page including gaps; fresh extraction resets coverage', () => {
  assert.deepEqual(nextExtractionPage({ completedPages: [1, 3, 3, 30] }, 20), { page: 2, completedPages: [1, 3] });
  assert.equal(nextExtractionPage({ completedPages: [1, 2] }, 2).page, null);
  assert.equal(nextExtractionPage({ completedPages: [1, 2] }, 20, true).page, 1);
  assert.equal(canRetryExtraction({ status: 'FAILED', attempts: 3 }), true, 'old whole-PDF retry limit does not block migration');
  assert.equal(canRetryExtraction({ status: 'PARTIAL', extractionMode: 'page-checkpoint-v1', pageAttempts: 3 }), false);
  assert.equal(canRetryExtraction({ status: 'PARTIAL', extractionMode: 'page-checkpoint-v1', pageAttempts: 1 }), true);
});

test('truncated output preserves only whole schema-valid row objects, including braces inside evidence', () => {
  const validate = row => { if (!row.page || !row.rawText) throw Error('invalid'); return row; };
  const text = '{"complete":true,"entries":[{"page":1,"rawText":"a } bracket \\\" quoted","uncertainties":["unclear"]},{"page":1},{"page":1,"rawText":"unfinished';
  const recovered = recoverExtractionRows(text, validate);
  assert.equal(recovered.complete, false);
  assert.equal(recovered.entries.length, 1);
  assert.equal(recovered.entries[0].page, 1);
  assert.throws(() => recoverExtractionRows('{"entries":[{"page":', validate), /no complete/);
});
