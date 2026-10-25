import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { plateValidation } from '../src/lib/plate-rules.mjs';
import { plateWritePlan, tallyPlateDay } from '../src/lib/plate-erp-rules.mjs';

let responseRows, aiCalls;
const services = {
  database: async () => ({}),
  GridFSBucket: class {
    openDownloadStream() { return Readable.from([Buffer.from('%PDF-isolated-register')]); }
  },
  ObjectId: class {},
  requireAiConnection: async () => ({ provider: 'test', model: 'test' }),
  matchPlateRows: async () => { throw new Error('Extraction must not match or submit ERP jobs'); },
  generateExtractionJson: async options => {
    aiCalls.push(options);
    return options.validate({ rows: responseRows });
  },
};
const { extractPlateSource, PLATE_PROMPT } = await applicationModule('src/lib/plate-processing.js', services,
  new Set(['mongodb', 'src/lib/mongodb.js', 'src/lib/ai-settings.js', 'src/lib/ai-generation.js', 'src/lib/plate-matching.js']));
const base = {
  page: 1, jobNumber: '1414', jobDescription: 'Mudrit India Flower',
  size: '780 x 1030', specifications: 'CD CP 17mm', workDate: '2026-10-24',
  action: 'made', uncertainties: [], writtenPlates: null,
};
const formRows = [4, 2, 1].map((colours, index) => ({
  ...base, component: `${index + 1}A`, sets: 1, colours,
  rawText: '1A 4 col; 2-A 2 col C+K; 3-A BK only; 7 Plates',
}));
const spotRows = [4, 1].map((colours, index) => ({
  ...base, jobNumber: '1415', jobDescription: 'BAP calendar',
  component: index ? 'Spot white' : 'Process colours', sets: 1, colours,
  rawText: '1 set 4 col; 1 set spot white; 5 Plates',
}));
async function extract(rows) {
  responseRows = rows; aiCalls = [];
  const result = await extractPlateSource({ _id: 'register', sourceId: 'source', name: 'register.pdf' });
  assert.equal(aiCalls.length, 1);
  assert.equal(aiCalls[0].instructions, PLATE_PROMPT);
  assert.equal(aiCalls[0].stage, 'plate_register');
  assert.equal(new Set(result.map(row => row.rowId)).size, rows.length);
  return result;
}
function plans(rows) {
  const candidate = { cardId: 42, items: [{ key: 'fms:17', name: 'Exact ERP item', fmsEntryId: 17 }] };
  return rows.map(row => plateWritePlan({ contentHash: 'video-example' }, { ...row, itemKey: 'fms:17' }, candidate));
}

test('form extraction contract carries 4 + 2 + BK through validation and ERP quantities as 7, without a total row', async () => {
  const rows = await extract(formRows);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(row => plateValidation(row, null, { verifyMatch: false }).calculatedPlates), [4, 2, 1]);
  const payloads = plans(rows).map(plan => plan.payload);
  assert.deepEqual(payloads.map(payload => payload.platesCount), [4, 2, 1]);
  assert.equal(tallyPlateDay(payloads, '2026-10-24'), 7);
  assert.ok(rows.every(row => row.writtenPlates === null && row.rawText.endsWith('7 Plates')));
});

test('spot-white extraction contract carries 4 + 1 through to ERP as 5; cancelled forms add nothing', async () => {
  const rows = await extract([...spotRows, { ...formRows[2], action: 'cancelled' }]);
  const output = plans(rows).filter(Boolean).map(plan => plan.payload);
  assert.equal(output.length, 2);
  assert.equal(tallyPlateDay(output, '2026-10-24'), 5);
});

test('extraction instructions explicitly distinguish form counts, spot inks, group totals and set references', () => {
  assert.match(PLATE_PROMPT, /clearly identified individual form[\s\S]*use sets=1/);
  assert.match(PLATE_PROMPT, /BK only \/ black only means colours=1/);
  assert.match(PLATE_PROMPT, /spot white[\s\S]*colours=1/);
  assert.match(PLATE_PROMPT, /not two additional plates/);
  assert.match(PLATE_PROMPT, /Do not copy 7 into each row or create a fourth 7-plate row/);
  assert.match(PLATE_PROMPT, /disagrees with the component sum, flag the discrepancy/);
  assert.match(PLATE_PROMPT, /component Set-15, colours 4, sets null and writtenPlates null/);
  assert.match(PLATE_PROMPT, /Do not treat the letters BK alone as cancellation/);
});
