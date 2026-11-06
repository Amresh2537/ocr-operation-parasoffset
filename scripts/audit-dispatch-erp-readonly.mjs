// GET-only independent check of records labelled completed by the dispatch register.
import { readFile, writeFile } from 'node:fs/promises';
import { recordedDispatchForSource, transactionMatchesPayload } from '../src/lib/dispatch-rules.mjs';

for (const file of ['.env.local', '.env']) process.loadEnvFile(file);
const directory = 'reports/dispatch-audit-2026-11-06';
const rows = JSON.parse(await readFile(`${directory}/records.json`, 'utf8'));
const base = String(process.env.ERP_DISPATCH_BASE_URL || process.env.ERP_BASE_URL || 'https://parasfms.replit.app').replace(/\/$/, '');
const headers = { Accept: 'application/json' };
if (process.env.ERP_DISPATCH_API_KEY) headers.Authorization = `Bearer ${process.env.ERP_DISPATCH_API_KEY}`;
else if (process.env.ERP_AUTH_SERVICE_KEY) headers['x-service-key'] = process.env.ERP_AUTH_SERVICE_KEY;
else throw new Error('ERP read credentials missing');
const norm = value => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
const transactions = [];
let complete = false;
let failure = null;
for (let page = 1; page <= 20; page++) {
  try {
    const response = await fetch(`${base}/api/dispatch-service/transactions?page=${page}&pageSize=500`, { method: 'GET', headers, redirect: 'manual', signal: AbortSignal.timeout(30000) });
    if (!response.ok) { failure = { status: response.status }; break; }
    const body = await response.json();
    if (!Array.isArray(body.data)) { failure = { reason: 'Unexpected response shape' }; break; }
    transactions.push(...body.data);
    console.log(JSON.stringify({ page, received: body.data.length, total: body.total ?? null }));
    if (body.data.length < 500 || (body.total != null && transactions.length >= Number(body.total))) { complete = true; break; }
  } catch (error) { failure = { name: error.name, code: error.cause?.code || null }; break; }
}
const checks = rows.filter(row => ['POSTED', 'ALREADY_RECORDED'].includes(row.processingState)).map(row => {
  const source = { ...row, ...(row.overrides?.values || {}) };
  const isDn = /delivery/i.test(row.voucherTypeName);
  const documentMatches = transactions.filter(tx => norm(isDn ? tx.dnNo : tx.invoiceNo) === norm(row.voucherNumber));
  const payloads = row.proposedPayloads || [];
  const matched = payloads.length ? payloads.flatMap(payload => documentMatches.filter(tx => transactionMatchesPayload(tx, payload)))
    : [recordedDispatchForSource(source, documentMatches, { recoverMissingChallan: true })].filter(Boolean);
  const enough = payloads.length ? payloads.every(payload => documentMatches.some(tx => transactionMatchesPayload(tx, payload))) : matched.length === 1;
  const issues = [];
  if (!complete) issues.push('ERP list incomplete; absence cannot be established');
  if (!enough) issues.push('Exact document and physical-line match not established');
  if (matched.some(tx => String(tx.dispatchDate || '').slice(0, 10) !== row.voucherDate)) issues.push('ERP dispatch date differs from source voucher date');
  if (matched.some(tx => norm(tx.partyName) !== norm(row.partyName))) issues.push('ERP party text differs; may require alias verification');
  if (!row.verifiedAt) issues.push('Stored verification timestamp missing');
  if (row.flags?.some(flag => ['block', 'technical'].includes(flag.severity))) issues.push('Stored completed row retains blocking/technical flags');
  return { id: row._id, voucherTypeName: row.voucherTypeName, voucherNumber: row.voucherNumber, sourceLineIndex: row.sourceLineIndex, voucherDate: row.voucherDate, quantity: row.quantity, physicalMatchEstablished: enough, transactionIds: [...new Set(matched.map(tx => tx.id))], issues,
    ...(!enough ? { sameChallanCandidates: transactions.filter(tx => norm(tx.challanNo) === norm(row.challanNo)).map(tx => Object.fromEntries(['id', 'challanNo', 'invoiceNo', 'dnNo', 'itemName', 'dispatchQty', 'dispatchDate', 'jobCardNo'].map(key => [key, tx[key]]))) } : {}) };
});
const summary = { checkedAt: new Date().toISOString(), complete, failure, transactionsRead: transactions.length, completedRowsChecked: checks.length,
  physicalMatches: checks.filter(row => row.physicalMatchEstablished).length,
  rowsWithIssues: checks.filter(row => row.issues.length).length,
  caveat: 'Exact physical matches establish duplicate evidence, not complete invoice-field accuracy. Party text and invoice-vs-dispatch date differences require evidence before correction.', checks };
await writeFile(`${directory}/erp-verification.json`, `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify({ ...summary, checks: checks.filter(row => !row.physicalMatchEstablished).slice(0, 10) }, null, 2));
if (failure) process.exitCode = 1;
