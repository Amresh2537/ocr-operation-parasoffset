// Mongo reads and ERP GET requests only. Never evaluates through a write service.
import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { readFile, writeFile } from 'node:fs/promises';
import { effectiveDispatchSource } from '../src/lib/dispatch-effective-source.mjs';
import { evaluateDispatchRules } from '../src/lib/dispatch-rules.mjs';
import { dispatchDocumentIdentity } from '../src/lib/dispatch-document-identity.mjs';
import { dispatchUsageReferences, dispatchReferenceUsage } from '../src/lib/dispatch-reference-usage.mjs';
import { fiscalStart, fmsEntriesForDispatchSource } from '../src/lib/dispatch-fiscal-year.mjs';
import { withClientAliases, clientAliasEvidence } from '../src/lib/dispatch-client-aliases.mjs';
import { dispatchSourcePostingBlock } from '../src/lib/dispatch-review-summary.mjs';
import { planSourceInvoiceBilling } from '../src/lib/dispatch-invoice-billing.mjs';
import { planDeliveryReconciliation } from '../src/lib/dispatch-delivery-reconciliation.mjs';

const client = new MongoClient(process.env.MONGODB_URI, {
  maxPoolSize: 2, serverSelectionTimeoutMS: 15000, socketTimeoutMS: 30000,
});
const counts = rows => Object.fromEntries([...Map.groupBy(rows, row => row.processingState)]
  .map(([state, group]) => [state || 'UNKNOWN', group.length]));
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
  const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const scope = { ...(companyKey ? { companyKey } : {}), sourcePresent: true,
    voucherDate: { $gte: '2026-04-01', $lte: '2026-12-24' } };
  const fields = ['companyKey', 'voucherGuid', 'voucherNumber', 'voucherTypeName', 'voucherDate', 'partyName',
    'itemName', 'description', 'quantity', 'rate', 'amount', 'unit', 'jobReference', 'serialReference',
    'challanNo', 'linkedDnNos', 'poNumber', 'flags', 'overrides', 'processingState', 'attemptId',
    'sourcePresent', 'sourceFingerprint', 'quantityRole', 'invoiceContext', 'invoiceBilling', 'invoiceQuantityRole',
    'erpTransactionId', 'erpTransactions', 'existingDispatch', 'proposedPayloads', 'writePayloads',
    'reportOnly', 'syncMode', 'reviewHold', 'amendment', 'sourceBeforeChange', 'version', 'verifiedAt',
    'tallySheetPendingReconciliation', 'tallySheetConflicts', 'tallySheetEvidence'];
  const [states, policy, rows, partyNames] = await Promise.all([
    db.collection('dispatch_lines').aggregate([{ $match: scope },
      { $group: { _id: '$processingState', count: { $sum: 1 } } }], { maxTimeMS: 15000 }).toArray(),
    db.collection('dispatch_settings').findOne({ _id: 'received-automation' }, {
      projection: { enabled: 1, companyKey: 1, updatedAt: 1 }, maxTimeMS: 15000 }),
    db.collection('dispatch_lines').find({ ...scope, partyName: /knit.*india|iqra|ikra/i }, {
      projection: Object.fromEntries(fields.map(field => [field, 1])), maxTimeMS: 15000 }).toArray(),
    db.collection('dispatch_lines').distinct('partyName', { ...scope, partyName: /iq|ikra|ekra/i }),
  ]);
  const report = { checkedAt: new Date().toISOString(), scope, readOnly: true,
    databaseWrites: 0, erpWrites: 0, policy, states, partyNames,
    partyStates: counts(rows), aprilMayStates: counts(rows.filter(row => row.voucherDate < '2026-06-01')), rows };
  await writeFile('/tmp/previous-year-dispatch-source.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, rows: rows.map(row => ({ id: row._id, date: row.voucherDate,
    voucher: row.voucherNumber, party: row.partyName, state: row.processingState,
    job: row.jobReference, serial: row.serialReference, quantity: row.quantity,
    previousYearConfirmed: Boolean(row.overrides?.previousYearJob),
    flags: row.flags?.map(flag => flag.code) })) }, null, 2));
  if (process.argv.includes('--verify-report')) {
    const path = 'reports/previous-year-already-used-audit-2026-12-24.json';
    const fresh = JSON.parse(await readFile(path, 'utf8'));
    const erp = await import('../src/lib/dispatch-erp-client.js');
    const { verifyLinkedNotes } = await import('../src/lib/dispatch-linked-notes.js');
    const candidates = fresh.evaluated.filter(row => row.storedState === 'REVIEW_REQUIRED' && row.freshOutcome === 'READY_TO_POST');
    const documents = [];
    const cache = new Map();
    const readTransactions = filters => {
      const key = JSON.stringify(filters);
      if (!cache.has(key)) cache.set(key, erp.listDispatchTransactions(filters));
      return cache.get(key);
    };
    for (const [voucher, items] of Map.groupBy(candidates, row => row.voucher)) {
      const lines = items.map(item => ({ ...effectiveDispatchSource(rows.find(row => String(row._id) === item.id)),
        proposedPayloads: structuredClone(item.payloads) }));
      let reason;
      try { await verifyLinkedNotes(db, lines, { attachTransactionIds: true, readTransactions }); }
      catch (error) { reason = error.message; }
      documents.push({ voucher, rows: items.length, linkedDnVerified: !reason, reason,
        payloads: !reason ? lines.flatMap(line => line.proposedPayloads) : undefined });
    }
    // The mere existence of the same JOB number in an older year does not
    // invalidate a current-year allocation produced by the normal rules.
    for (const row of fresh.evaluated) {
      if (['POSTED', 'ALREADY_RECORDED'].includes(row.storedState) || row.freshOutcome === 'READY_TO_POST') row.previousYearConfirmationRequired = false;
      const stored = rows.find(item => String(item._id) === row.id);
      row.ruleReadyCandidate = row.storedState === 'REVIEW_REQUIRED' && row.freshOutcome === 'READY_TO_POST'
        && !stored?.attemptId && !stored?.erpTransactionId && !row.sourceBlock && !row.billingError;
      if (row.ruleReadyCandidate) row.linkedDnVerification = documents.find(document => document.voucher === row.voucher);
    }
    for (const [summary, group] of [[fresh.overall, fresh.evaluated],
      [fresh.aprilMay, fresh.evaluated.filter(row => row.date < '2026-06-01')],
      ...Object.entries(fresh.byParty).map(([party, summary]) => [summary, fresh.evaluated.filter(row => row.party === party)])]) {
      summary.pendingRuleReadyCandidates = group.filter(row => row.ruleReadyCandidate).length;
      summary.previousYearConfirmationRequired = group.filter(row => row.previousYearConfirmationRequired).length;
      summary.linkedDnVerifiedCandidates = group.filter(row => row.ruleReadyCandidate && row.linkedDnVerification?.linkedDnVerified).length;
    }
    fresh.linkedDnChecks = { checkedAt: new Date().toISOString(), documents };
    await writeFile(path, JSON.stringify(fresh, null, 2));
    console.log(JSON.stringify({ overall: fresh.overall, aprilMay: fresh.aprilMay,
      byParty: fresh.byParty, linkedDnChecks: fresh.linkedDnChecks }, null, 2));
  }
  if (process.argv.includes('--fresh')) {
    const erp = await import('../src/lib/dispatch-erp-client.js');
    const [orders, transactions] = await Promise.all([erp.listDispatchOrders(), erp.listDispatchTransactions()]);
    console.log(JSON.stringify({ stage: 'fresh_erp_loaded', orders: orders.length, transactions: transactions.length }));
    const jobs = [...new Set(rows.map(effectiveDispatchSource).map(row => row.jobReference).filter(value => /^\d+$/.test(String(value))))];
    const entries = new Map(), failures = [];
    let next = 0;
    await Promise.all(Array.from({ length: 3 }, async () => {
      while (next < jobs.length) {
        const jobNo = jobs[next++];
        try { entries.set(String(jobNo), await erp.findFmsEntries({ jobNo, includePreviousYears: true })); }
        catch (error) { failures.push({ jobNo, code: error.code, status: error.status }); }
      }
    }));
    const evaluated = [], aliases = [];
    for (const [party, group] of Map.groupBy(rows, row => row.partyName)) {
      await withClientAliases(party, erp.getClientAliases, async () => {
        aliases.push(clientAliasEvidence());
        for (const row of group) {
          let source = effectiveDispatchSource(row);
          const siblings = rows.filter(other => other.voucherGuid === row.voucherGuid && other.companyKey === row.companyKey && String(other._id) !== String(row._id));
          let billingError;
          try {
            const plan = planSourceInvoiceBilling([source, ...siblings.map(effectiveDispatchSource)]);
            const billing = plan?.items.find(item => String(item.row._id) === String(row._id))?.billing;
            if (billing) source = { ...source, invoiceBilling: billing };
          } catch (error) { billingError = error.message; }
          const identity = dispatchDocumentIdentity(source);
          const usage = dispatchReferenceUsage(dispatchUsageReferences({ challanNo: source.challanNo,
            dnNo: identity.dnNo, linkedDnNos: source.linkedDnNos }), transactions);
          const allEntries = entries.get(String(source.jobReference)) || [];
          const previous = allEntries.filter(entry => fiscalStart(entry.date) != null && fiscalStart(entry.date) < fiscalStart(source.voucherDate));
          const currentEntries = fmsEntriesForDispatchSource(allEntries, source);
          const result = evaluateDispatchRules({ source, orders, transactions, jobEntries: currentEntries,
            overrides: row.overrides || {}, strictDocument: true, siblingSources: siblings.map(effectiveDispatchSource),
            missingJobInvoiceMode: 'automatic' });
          let delivery;
          try { delivery = planDeliveryReconciliation(source, transactions); }
          catch (error) { billingError ||= error.message; }
          const sourceBlock = dispatchSourcePostingBlock(source);
          const completed = ['POSTED', 'ALREADY_RECORDED'].includes(row.processingState);
          const previousNeedsConfirmation = !completed && previous.length > 0 && !row.overrides?.previousYearJob
            && !['ALREADY_RECORDED', 'READY_TO_POST'].includes(result.outcome);
          const candidate = !completed && !row.attemptId && !row.erpTransactionId && !sourceBlock && !billingError
            && !previousNeedsConfirmation && result.outcome === 'READY_TO_POST';
          evaluated.push({ id: String(row._id), party, date: row.voucherDate, voucher: row.voucherNumber,
            type: row.voucherTypeName, quantity: row.quantity, item: row.itemName, description: row.description,
            job: source.jobReference, serial: source.serialReference, storedState: row.processingState,
            referenceAlreadyUsed: usage.some(ref => ref.count > 0), usage,
            freshOutcome: result.outcome, flags: result.flags, payloads: result.payloads,
            sourceBlock, billingError, delivery: delivery ? { mode: delivery.mode, outcome: delivery.outcome, issues: delivery.issues } : null,
            ruleReadyCandidate: candidate,
            previousYearJobCandidates: previous.map(entry => ({ id: entry.id, jobNo: entry.jobNo, serialNumber: entry.serialNumber,
              date: entry.date, party: entry.partyName, item: entry.itemName })),
            previousYearConfirmationRequired: previousNeedsConfirmation,
            linkedDnVerificationRequired: Boolean(source.linkedDnNos),
            existingTransactionIds: result.existingTransaction ? [result.existingTransaction.id] : result.existingTransactions?.map(tx => tx.id),
          });
        }
      });
    }
    const summarize = group => ({ total: group.length,
      storedStates: counts(group.map(row => ({ processingState: row.storedState }))),
      referencesAlreadyUsed: group.filter(row => row.referenceAlreadyUsed).length,
      freshAlreadyRecorded: group.filter(row => row.freshOutcome === 'ALREADY_RECORDED').length,
      freshRuleReady: group.filter(row => row.freshOutcome === 'READY_TO_POST').length,
      pendingRuleReadyCandidates: group.filter(row => row.ruleReadyCandidate).length,
      pendingWithPreviousYearJobs: group.filter(row => !['POSTED', 'ALREADY_RECORDED'].includes(row.storedState) && row.previousYearJobCandidates.length).length,
      previousYearConfirmationRequired: group.filter(row => row.previousYearConfirmationRequired).length,
    });
    const fresh = { checkedAt: new Date().toISOString(), scope, readOnly: true, erpWrites: 0, databaseWrites: 0,
      caveat: 'Rule-ready means read-only rule matching only; full voucher, linked-DN, balance, billing and write-time checks still apply. A reference match is usage evidence, not a duplicate-goods determination.',
      ordersRead: orders.length, transactionsRead: transactions.length, failures, aliases,
      overall: summarize(evaluated),
      aprilMay: summarize(evaluated.filter(row => row.date < '2026-06-01')),
      byParty: Object.fromEntries([...Map.groupBy(evaluated, row => row.party)].map(([party, group]) => [party, summarize(group)])),
      evaluated };
    const path = 'reports/previous-year-already-used-audit-2026-12-24.json';
    await writeFile(path, JSON.stringify(fresh, null, 2));
    console.log(JSON.stringify({ ...fresh, evaluated: undefined, reportPath: path }, null, 2));
  }
} finally { await client.close(); }
