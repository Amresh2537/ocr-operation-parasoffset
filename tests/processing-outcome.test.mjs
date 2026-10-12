import test from 'node:test';
import assert from 'node:assert/strict';
import { processingOutcome, logProcessing, processingSummary } from '../src/lib/processing-outcome.mjs';

test('safe structured outcomes redact credentials without losing document identity, codes and action', () => {
  const secret = 'private-credential-value'; const previous = process.env.TEST_API_KEY; process.env.TEST_API_KEY = secret;
  const logs = [], original = console.info; console.info = value => logs.push(value);
  try {
    const result = processingOutcome({ _id: 'doc-one', fileName: 'report.pdf', fileId: 'group-one', page: 2 }, { status: 'BLOCKED', reason: `Timeout token=${secret} Bearer ${secret}`, reasonCode: 'erp_request_failed', httpCode: 503 }, 'matching', 2);
    assert.equal(result.id, 'doc-one'); assert.equal(result.temporary, true); assert.equal(result.retried, true);
    assert.equal(JSON.stringify(result).includes(secret), false); logProcessing(result);
    assert.equal(logs.join('').includes(secret), false);
    assert.equal(processingSummary([result]).failed, 1);
  } finally { console.info = original; if (previous === undefined) delete process.env.TEST_API_KEY; else process.env.TEST_API_KEY = previous; }
});
