import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { writeFile } from 'node:fs/promises';
const api = await import('../src/lib/dispatch-erp-client.js');
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 15000, maxPoolSize: 3 });
const report = { checkedAt: new Date(), readOnly: true, databaseWrites: 0, erpWrites: 0, checks: [], problems: [] };
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB);
  const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (db.databaseName !== 'parasoffset' || !companyKey) throw Error('Unexpected company/database');
  const rows = await db.collection('dispatch_lines').find({ companyKey, sourcePresent: true,
    $or: [{ voucherNumber: { $in: ['2918/2026-27', 'POPL/1588/26-27'] } }, { partyName: 'JAI SANTOSHI MATA WASTE PAPERS' }],
  }, { maxTimeMS: 15000 }).toArray();
  const kind = value => /delivery|^dn$/i.test(value || '');
  for (let offset = 0; offset < rows.length; offset += 3) {
    await Promise.all(rows.slice(offset, offset + 3).map(async row => {
      const check = { voucher: row.voucherNumber, state: row.processingState, transactionId: row.erpTransactionId, issues: [] };
      try {
        if (!['POSTED', 'ALREADY_RECORDED'].includes(row.processingState) || !row.erpTransactionId)
          check.issues.push('Affected entry no longer has a verified recorded status.');
        else {
          const tx = await api.getDispatchTransactionById(row.erpTransactionId);
          if (!tx || String(tx.id) !== String(row.erpTransactionId)) check.issues.push('ERP primary key not found.');
          else {
            check.erp = Object.fromEntries(['id', 'invoiceNo', 'dnNo', 'dispatchType', 'dispatchQty', 'effectiveQty', 'jobValue'].map(key => [key, tx[key]]));
            if (Number(tx.dispatchQty) !== Number(row.quantity)) check.issues.push('Source and ERP quantity differ.');
            if (kind(row.voucherTypeName)) {
              if (Number(tx.effectiveQty) !== Number(row.quantity) || tx.dnNo !== row.voucherNumber)
                check.issues.push('Physical DN identity or quantity changed.');
              if (Number(tx.jobValue || 0) !== 0) check.issues.push('DN unexpectedly carries billing value.');
            } else {
              if (tx.invoiceNo !== row.voucherNumber) check.issues.push('Invoice identity changed.');
              const invoiceRows = await api.listDispatchTransactions({ invoiceNo: row.voucherNumber });
              if (row.voucherNumber === '2918/2026-27') {
                if (tx.dispatchType !== 'Only for Invoice' || Number(tx.effectiveQty) !== 0)
                  check.issues.push('Invoice 2918 adds unexpected physical quantity.');
                const expected = (row.writePayloads || row.proposedPayloads || [])[0];
                if (expected?.jobValue != null && Number(tx.jobValue) !== Number(expected.jobValue))
                  check.issues.push('Recorded invoice billing value changed.');
              } else if (invoiceRows.length !== 1 || String(invoiceRows[0].id) !== String(tx.id))
                check.issues.push('Waste-paper invoice has missing or additional ERP rows.');
            }
          }
        }
      } catch (error) { check.issues.push(`Read inconclusive: ${error.code || error.name}`); }
      report.checks.push(check);
      report.problems.push(...check.issues.map(issue => ({ voucher: check.voucher, transactionId: check.transactionId, issue })));
    }));
    console.log(JSON.stringify({ checked: Math.min(offset + 3, rows.length), total: rows.length, problems: report.problems.length }));
  }
  const ledger = await api.listDispatchTransactions({ challanNo: '1870' });
  const physical = ledger.filter(tx => tx.dnNo === 'POPL/1588/26-27' && tx.dispatchType !== 'Only for Invoice');
  report.dnPhysical = { rows: physical.length, effectiveQuantity: physical.reduce((sum, tx) => sum + Number(tx.effectiveQty), 0),
    invoiceOwners: physical.map(tx => ({ id: tx.id, invoiceNo: tx.invoiceNo, quantity: tx.dispatchQty })) };
  if (physical.length !== 3 || report.dnPhysical.effectiveQuantity !== 6250)
    report.problems.push({ issue: 'DN 1588 physical row count or total differs from 3 rows / 6250.' });
  const billed = ledger.filter(tx => tx.invoiceNo === '2918/2026-27' && tx.dispatchType === 'Only for Invoice');
  if (billed.length !== 2 || billed.some(tx => Number(tx.effectiveQty) !== 0)
    || physical.filter(tx => ['4586', '4587'].includes(String(tx.id))).some(tx => tx.invoiceNo !== '2918/2026-27'))
    report.problems.push({ issue: 'Invoice 2918 mapping/billing rows are inconsistent.' });
  report.worker = await db.collection('dispatch_settings').findOne({ _id: 'automatic-worker' },
    { projection: { pid: 1, status: 1, heartbeatAt: 1, lastCompletedAt: 1, lastError: 1 } });
  report.policy = await db.collection('dispatch_settings').findOne({ _id: 'received-automation' }, { projection: { enabled: 1 } });
  report.states = await db.collection('dispatch_lines').aggregate([{ $match: { companyKey, sourcePresent: true } },
    { $group: { _id: '$processingState', count: { $sum: 1 } } }], { maxTimeMS: 15000 }).toArray();
  report.recentErrors = await db.collection('dispatch_lines').find({ companyKey, processingState: 'ERROR' },
    { projection: { voucherNumber: 1, lastTechnicalError: 1, evaluatedAt: 1 }, maxTimeMS: 15000 }).limit(10).toArray();
  report.verificationRequired = await db.collection('dispatch_lines').countDocuments({ companyKey, processingState: 'VERIFICATION_REQUIRED' });
  report.finishedAt = new Date();
  await writeFile('reports/dispatch-repair-safety-audit-2026-12-21.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ checked: report.checks.length, problems: report.problems, dnPhysical: report.dnPhysical,
    worker: report.worker, policy: report.policy, verificationRequired: report.verificationRequired, recentErrors: report.recentErrors }, null, 2));
} finally { await client.close(); }
