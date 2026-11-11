// Read-only parity checks: no indexes, source changes, bridge or ERP calls.
import { MongoClient } from 'mongodb';
import { writeFile } from 'node:fs/promises';
import { dispatchListQuery, dispatchJobMatches, dispatchJobs, dispatchTextMatches, dispatchStateMatches } from '../src/lib/dispatch-entry-list.mjs';
import { dispatchEntrySortPipeline, dispatchEntryPagePipeline } from '../src/lib/dispatch-entry-page.mjs';
process.loadEnvFile('.env.local');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 1, compressors: ['zlib'], connectTimeoutMS: 30000, serverSelectionTimeoutMS: 30000, socketTimeoutMS: 90000 });
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
  const collection = db.collection('dispatch_lines');
  const fields = ['voucherNumber', 'voucherDate', 'partyName', 'itemName', 'description', 'challanNo', 'linkedDnNos', 'jobReference', 'lotReference', 'serialReference', 'poNumber', 'processingState', 'overrides.values.jobCardNo', 'automaticMatch.jobCardNo', 'suggestedMatch.jobCardNo', 'existingDispatch.jobCardNo', 'proposedPayloads.jobCardNo', 'erpTransactions.jobCardNo', 'source.description', 'source.stockItemName', 'source.narration', 'source.orderTerms', 'sourceOriginal.description'];
  const rows = await collection.find({}, { projection: Object.fromEntries(fields.map(field => [field, 1])), batchSize: 500, maxTimeMS: 15000 }).toArray();
  const available = rows.filter(row => row.voucherDate >= '2026-04-01');
  const cases = [{ name: 'all', params: {} }];
  for (const field of ['voucherNumber', 'itemName', 'challanNo', 'linkedDnNos', 'jobReference', 'lotReference', 'serialReference', 'poNumber']) {
    const sample = available.find(row => row[field]);
    if (sample) cases.push({ name: `document-search:${field}`, params: { search: String(sample[field]).slice(0, 100).toLowerCase() } });
  }
  const sample = available.find(row => row.partyName && dispatchJobs(row).length);
  if (sample) {
    const job = dispatchJobs(sample)[0];
    cases.push({ name: 'client', params: { client: sample.partyName.slice(0, 100).toLowerCase() } });
    cases.push({ name: 'job', params: { job } }, { name: 'job-card-label', params: { job: `JOB CARD NO.: ${job}` } });
    cases.push({ name: 'combined', params: { search: sample.voucherNumber, client: sample.partyName.slice(0, 100), job, from: sample.voucherDate, to: sample.voucherDate, state: sample.processingState } });
  }
  const states = ['ALL', 'PENDING', 'COMPLETED', 'NEEDS_VERIFICATION', 'UNPROCESSED', 'REVIEW_REQUIRED', 'ERROR', 'READY_TO_POST', 'VERIFICATION_REQUIRED', 'POSTED', 'ALREADY_RECORDED', 'REJECTED', 'SOURCE_CANCELLED', 'SOURCE_REMOVED', 'SOURCE_CHANGED_AFTER_POST', 'POSTING', 'SOURCE_OPTIONAL'];
  for (const state of states) cases.push({ name: `status:${state}`, params: { state } });
  for (const view of ['entries', 'review']) {
    const date = available[0]?.voucherDate || '2026-04-01';
    cases.push({ name: `${view}:single-document-date`, params: { view, from: date, to: date } });
    cases.push({ name: `${view}:pre-April-cutoff`, params: { view, from: '2026-02-01' } });
  }
  const result = { checkedAt: new Date().toISOString(), databaseMutations: 0, rowsChecked: rows.length, checks: [] };
  const pending = new Set(['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR', 'POSTING', 'VERIFICATION_REQUIRED', 'SOURCE_CHANGED_AFTER_POST', 'SOURCE_CANCELLED', 'SOURCE_REMOVED']);
  for (const { name, params } of cases) {
    const { filter } = dispatchListQuery(new URLSearchParams(params));
    const expected = available.filter(row => (!params.from || row.voucherDate >= params.from)
      && (!params.to || row.voucherDate <= params.to)
      && (params.view !== 'review' || pending.has(row.processingState))
      && dispatchStateMatches(row, params.state || 'ALL')
      && (!params.client || String(row.partyName || '').toLowerCase().includes(params.client.toLowerCase()))
      && dispatchTextMatches(row, params.search)
      && dispatchJobMatches(row, params.job)).map(row => String(row._id)).sort();
    const actual = (await collection.find(filter, { projection: { _id: 1 }, maxTimeMS: 15000 }).toArray()).map(row => String(row._id)).sort();
    const passed = JSON.stringify(actual) === JSON.stringify(expected);
    result.checks.push({ name, passed, expectedRows: expected.length, actualRows: actual.length });
    console.log(JSON.stringify(result.checks.at(-1)));
    if (!passed) throw new Error(`Filter parity failed: ${name}. Concurrent processing may have changed a status; investigate before treating it as a filter bug.`);
  }
  for (const direction of ['asc', 'desc']) {
    const { filter, sort, pageSize } = dispatchListQuery(new URLSearchParams({ direction }));
    const sorted = await collection.aggregate(dispatchEntrySortPipeline(filter, sort), { maxTimeMS: 15000, collation: { locale: 'en', numericOrdering: true } }).toArray();
    const ordered = sorted.every((row, index) => !index || (direction === 'asc' ? sorted[index - 1].voucherDate <= row.voucherDate : sorted[index - 1].voucherDate >= row.voucherDate));
    if (!ordered) throw new Error('Document date sort failed');
    const seen = new Set();
    for (let offset = 0; offset < sorted.length; offset += pageSize) {
      const page = await collection.aggregate(dispatchEntryPagePipeline({ filter, sort, page: offset / pageSize + 1, pageSize, projection: { _id: 1 } }), { maxTimeMS: 15000, collation: { locale: 'en', numericOrdering: true } }).toArray();
      if (JSON.stringify(page.map(row => String(row._id))) !== JSON.stringify(sorted.slice(offset, offset + pageSize).map(row => String(row._id)))) throw new Error('Page sort/order changed');
      for (const row of page) { if (seen.has(String(row._id))) throw new Error('Duplicate entry across pages'); seen.add(String(row._id)); }
    }
    result.checks.push({ name: `date-sort-and-all-pages:${direction}`, passed: true, rows: seen.size });
    console.log(JSON.stringify(result.checks.at(-1)));
  }
  await writeFile('reports/dispatch-register-filter-verification-2026-11-11.json', JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ passed: result.checks.length, rowsChecked: result.rowsChecked, databaseMutations: 0 }));
} catch (error) {
  console.error(JSON.stringify({ failure: { name: error.name, message: error.message } }));
  process.exitCode = 1;
} finally { await client.close(); }
