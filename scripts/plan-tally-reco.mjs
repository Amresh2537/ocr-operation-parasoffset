import { readFile, writeFile } from 'node:fs/promises';
import { BSON } from 'mongodb';
import { tallyRecoPlan } from '../src/lib/tally-reco-import.mjs';
const dir = 'output/tally-reco-october-20261118';
const input = JSON.parse(await readFile(`${dir}/parsed.json`, 'utf8'));
const snapshot = BSON.EJSON.parse(await readFile(`${dir}/database-snapshot.ejson`, 'utf8'));
const result = tallyRecoPlan(input, snapshot.documents, snapshot.rows);
const changed = result.plans.flatMap(plan => plan.mapped.filter(item => item.changes.length));
const countFields = changes => changes.reduce((counts, change) => ({ ...counts, [change.field]: (counts[change.field] || 0) + 1 }), {});
const summary = { sourceVouchers: input.vouchers.length, sourceItems: input.items.length, matchedVouchers: result.plans.length,
  matchedItems: result.plans.reduce((n, plan) => n + plan.parsed.lines.length, 0), protectedRows: result.protectedRows.length,
  changedRows: changed.length, changedVouchers: result.plans.filter(plan => plan.mapped.some(item => item.changes.length)).length,
  changesByField: countFields(changed.flatMap(item => item.changes)),
  newVouchers: result.unmatched.length, newItems: result.unmatched.reduce((n, plan) => n + plan.lines.length, 0),
  conflictsByField: countFields(result.plans.flatMap(plan => plan.mapped.flatMap(item => item.conflicts))), errors: result.errors,
  conflictExamples: result.plans.flatMap(plan => plan.mapped.filter(item => item.conflicts.length).map(item => ({ voucher: plan.parsed.voucher.Number, line: item.incoming.sourceLineIndex, conflicts: item.conflicts }))).slice(0, 12),
};
await writeFile(`${dir}/plan-summary.json`, JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary));
