import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { MongoClient, BSON } from 'mongodb';
import { tallyRecoProtected } from '../src/lib/tally-reco-import.mjs';
import { dispatchReviewSummary } from '../src/lib/dispatch-review-summary.mjs';
for (const file of ['.env.local', '.env']) if (existsSync(file)) process.loadEnvFile(file);
const dir = 'output/tally-reco-october-20261118';
const report = JSON.parse(await readFile(`${dir}/result.json`, 'utf8'));
const before = BSON.EJSON.parse(await readFile(report.backup, 'utf8'));
const input = JSON.parse(await readFile(`${dir}/parsed.json`, 'utf8'));
if (process.env.MONGODB_DB !== 'parasoffset') throw Error('Unexpected database');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 3, serverSelectionTimeoutMS: 10000 });
try {
  await client.connect(); const db = client.db('parasoffset');
  const [rows, documents, manifest, policy] = await Promise.all([
    db.collection('dispatch_lines').find({ voucherDate: { $gte: '2026-10-01', $lte: '2026-10-31' } }).toArray(),
    db.collection('dispatch_documents').find({ voucherDate: { $gte: '2026-10-01', $lte: '2026-10-31' } }).toArray(),
    db.collection('dispatch_reconciliation_imports').findOne({ _id: report.importId }),
    db.collection('dispatch_settings').findOne({ _id: 'received-automation' }),
  ]);
  if (!manifest?.readbackVerified || rows.length !== before.rows.length + report.newRows || documents.length !== before.documents.length + report.newVouchers) throw Error('Reconciliation counts differ');
  const byId = new Map(rows.map(row => [String(row._id), row]));
  const protectedRows = before.rows.filter(tallyRecoProtected);
  for (const old of protectedRows) {
    const row = byId.get(String(old._id));
    for (const key of ['voucherNumber', 'voucherDate', 'itemName', 'description', 'quantity', 'unit', 'jobReference', 'serialReference', 'challanNo', 'erpTransactionId', 'attemptId', 'processingState']) {
      if (JSON.stringify(row?.[key] ?? null) !== JSON.stringify(old[key] ?? null)) throw Error(`Protected row changed: ${old._id}/${key}`);
    }
  }
  const reviewed = rows.filter(row => row.tallyRecoImportId === report.importId);
  const newRows = reviewed.filter(row => row.sourceKind === 'tally-reco');
  const missing = {}, states = {}, conflicts = [];
  for (const row of reviewed) {
    states[row.processingState] = (states[row.processingState] || 0) + 1;
    for (const conflict of row.tallyRecoEvidence.conflicts) conflicts.push({ voucher: row.voucherNumber, item: row.itemName, ...conflict });
    if (row.quantityRole !== 'charge_only' && !['SOURCE_CANCELLED', 'SOURCE_OPTIONAL'].includes(row.processingState)) {
      for (const field of dispatchReviewSummary(row).source.filter(f => f.required && !f.available)) missing[field.label] = (missing[field.label] || 0) + 1;
    }
    if ((row.tallyRecoEvidence.changes.length || row.sourceKind === 'tally-reco' || row.tallyRecoEvidence.conflicts.length) && !row.reviewHold?.manualApprovalRequired) throw Error('Expected review hold is missing');
  }
  if (policy.sourceReviewAuthorized !== false) throw Error('Automatic source release is active');
  const dates = input.vouchers.map(v => `${v.Date.slice(0, 4)}-${v.Date.slice(4, 6)}-${v.Date.slice(6)}`).sort();
  const verification = { at: new Date(), totalOctoberDocuments: documents.length, totalOctoberLines: rows.length,
    importedEvidenceLines: reviewed.length, protectedRowsVerifiedUnchanged: protectedRows.length, newReviewLines: newRows.length,
    newPhysicalRows: newRows.filter(row => row.quantityRole === 'physical_item').length,
    newChargeRows: newRows.filter(row => row.quantityRole === 'charge_only').length,
    newAccountingRows: newRows.filter(row => row.quantityRole === 'accounting_only').length,
    cancelledNewRows: newRows.filter(row => row.processingState === 'SOURCE_CANCELLED').length,
    manualReviewRows: reviewed.filter(row => row.reviewHold?.manualApprovalRequired).length,
    sourceDateRange: { from: dates[0], to: dates.at(-1) }, states,
    requiredMissingOnActivePhysicalRows: missing, conflicts, automaticSourceReleasePaused: true,
    otherDispatchAutomationEnabled: policy.enabled, readbackVerified: true };
  await writeFile(`${dir}/verification.json`, JSON.stringify(verification, null, 2), { mode: 0o600 });
  const fieldRows = Object.entries(report.filledByField).map(([field, count]) => `| ${field} | ${count} |`).join('\n');
  const conflictRows = conflicts.map(c => `| ${c.voucher} | ${c.field} | ${String(c.existing).replaceAll('\n', ' / ').replaceAll('|', '/')} | ${String(c.incoming).replaceAll('\n', ' / ').replaceAll('|', '/')} |`).join('\n');
  const text = `# October 2026 dispatch reconciliation\n\nSource: ${input.fileName}, Vouchers and Items tabs. Workbook SHA-256: ${input.sha256}.\n\n## Verified result\n\n- ${report.sourceVouchers} October source vouchers and ${report.sourceItems} source item rows checked.\n- ${report.matchedVouchers} existing vouchers matched with ${report.matchedItems} item rows.\n- ${report.filledCells} blank values filled in ${report.updatedRows} existing items across ${report.updatedVouchers} vouchers.\n- ${report.correctedCells} item-level buyer labels corrected across two invoices (2225/2026-27 and 2251/2026-27). The prior label was GSTIN/UIN:.\n- ${report.newVouchers} new invoices added as ${report.newRows} review rows. This includes ${report.cancelledVouchers} cancelled invoices retained as cancelled.\n- ${verification.protectedRowsVerifiedUnchanged} previously recorded rows independently verified unchanged.\n- October now contains ${documents.length} documents and ${rows.length} item rows. No ERP requests were sent by the import.\n\n## Missing values filled in existing rows\n\nCounts are cells, including invoice context repeated on each item. They are not unique invoices.\n\n| Field | Blank values filled |\n| --- | ---: |\n${fieldRows}\n\n## Remaining review\n\n${verification.manualReviewRows} changed, conflicting or new rows have a manual source-review hold. Company-wide automatic release of source-review holds is paused; the existing setting for other dispatch automation remains ${policy.enabled ? 'enabled' : 'disabled'}.\n\nNew rows: ${verification.newPhysicalRows} physical item rows, ${verification.newChargeRows} charge-only rows and ${verification.newAccountingRows} incomplete accounting rows. Cancelled invoices remain cancelled. Fresh ERP order, quantity and duplicate checks are still required.\n\nRequired gaps on active physical rows: ${Object.entries(missing).map(([key, count]) => `${key}: ${count}`).join('; ') || 'none'}.\n\nThe export's DispatchDocNo is retained separately as Dispatch Document Number. It was not substituted for a linked DN or ERP challan. Missing JOB or product allocations have not been guessed.\n\n## Differences retained\n\n| Invoice | Field | Existing value retained | New export |\n| --- | --- | --- | --- |\n${conflictRows}\n\n## Coverage and source preservation\n\nWorkbook source dates run from ${dates[0]} through ${dates.at(-1)}. Two April vouchers were excluded. Existing records absent from the export, including October 30–31, remain in the database. Original source snapshots, completed ERP references and item identities were preserved. Source row numbers, incoming values, changes and conflicts are retained in each imported item's reconciliation evidence.\n\n## Review screen\n\nThe updated field values and new review entries are available through the existing Dispatch review queue; filter dates to October 1–31, 2026. The local application changes add a reconciliation totals card and per-item before/after differences. Those UI enhancements require deployment to appear on a hosted application.\n\nBackup and full machine-readable details are stored with this report. Database readback and original completed-row verification passed.\n`;
  await writeFile(`${dir}/reconciliation-report.md`, text);
  console.log(JSON.stringify(verification));
} finally { await client.close(); }
