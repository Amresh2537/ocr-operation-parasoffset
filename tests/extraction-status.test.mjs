import test from 'node:test';
import assert from 'node:assert/strict';
import { extractionStatus } from '../src/lib/extraction-status.mjs';

const configured = { openai: true, googleConnected: true };

test('zero queued plus five extracted names the separate unfinished PDF and preserved page coverage', () => {
  const files = Array.from({ length: 5 }, (_, index) => ({ id: `complete-${index}`, name: `${index}.pdf`, status: 'EXTRACTED' }));
  files.push({ id: 'partial', name: 'unfinished.pdf', status: 'PARTIAL', entryCount: 8, completedPages: [1, 2], totalPages: 3 });
  const result = extractionStatus(files, { configured });
  assert.equal(result.waiting, 0); assert.equal(result.extracted, 5); assert.equal(result.attention.length, 1);
  assert.equal(result.attention[0].name, 'unfinished.pdf'); assert.equal(result.attention[0].completedPages, 2);
  assert.match(result.attention[0].action, /Resume unfinished/);
});

test('supplied JSON never offers an OCR retry; exhausted retry limits and failure causes remain visible', () => {
  const result = extractionStatus([
    { id: 'json', name: 'printing (6).pdf', status: 'PARTIAL', entryCount: 45 },
    { id: 'exhausted', name: 'ocr.pdf', status: 'FAILED', extractionMode: 'page-checkpoint-v1', pageAttempts: 3, error: 'Timeout on page 2' },
  ], { configured });
  assert.match(result.attention[0].action, /automatic OCR is disabled/);
  assert.match(result.attention[1].action, /Retry limit reached/);
  assert.equal(result.attention[1].error, 'Timeout on page 2');
});

test('an extraction request error alone does not claim partial data or saved rows', () => {
  const result = extractionStatus([], { error: 'AI configuration missing' });
  assert.equal(result.title, 'Extraction request needs attention'); assert.equal(result.detail, 'AI configuration missing');
  assert.equal(result.attention.length, 0);
  assert.equal(extractionStatus([{ name: 'complete.pdf', status: 'EXTRACTED' }]).visible, false);
});
