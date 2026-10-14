import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

let historyReads = 0;
const db = { collection: name => ({ find: () => ({ limit() { return this; }, toArray: async () => {
  if (name === 'entries') historyReads += 1;
  return [];
} }) }) };
const { matchingSkills } = await applicationModule('src/lib/learned-rules-store.js',
  { database: async () => db }, new Set(['src/lib/mongodb.js']));
const source = { fileName: 'printing.pdf', sourceGroup: 'printing', sourceParty: 'Example',
  sourceOperationMissing: true, sourceMachineName: 'CD-102-4', page: 2 };

test('explicit reviewer operation selection skips history while retaining matching guidance', async () => {
  historyReads = 0;
  const result = await matchingSkills({ ...source, processType: 'PRINTING', selectedOperationId: 18966,
    operationConfirmedByReviewer: true }, { matchingInstructions: 'Check source' });
  assert.equal(historyReads, 0);
  assert.equal(result.matchingInstructions, 'Check source');
  assert.equal(result.inferredOperation, null);
});

test('missing unconfirmed operation still loads history for suggestions', async () => {
  historyReads = 0;
  await matchingSkills(source, {});
  assert.equal(historyReads, 1);
});
