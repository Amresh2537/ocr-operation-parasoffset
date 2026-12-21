import { randomUUID } from 'node:crypto';
import { dispatchSourceReferences } from '../../bridge/dispatch-references.mjs';
import { dispatchSourcePostingBlock } from './dispatch-review-summary.mjs';
import { allocatePairedInvoiceValues } from './dispatch-invoice-billing.mjs';
import { dispatchPartyKey } from './dispatch-party-name.mjs';

const done = row => ['POSTED', 'ALREADY_RECORDED'].includes(row.processingState);
const fail = message => Object.assign(new Error(message), { status: 409, code: 'DISPATCH_REVIEW_HOLD' });
const normal = value => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\b(pvt|private|limited|ltd)\b/g, '').replace(/\s+/g, ' ').trim();
const signature = rows => JSON.stringify(rows.map(row => [String(row._id), row.version, row.processingState, row.sourceFingerprint]).sort());
const refs = row => [...new Set(String(dispatchSourceReferences(row).linkedDnNos || '').split(/[\s,]+/).filter(Boolean))];
const sourceSnapshot = row => {
  const source = dispatchSourceReferences(row);
  return JSON.stringify([...['voucherNumber', 'voucherTypeName', 'voucherDate', 'partyName', 'itemName', 'description',
    'jobReference', 'serialReference', 'quantity', 'unit', 'rate', 'amount', 'poNumber', 'challanNo', 'linkedDnNos']
    .map(key => String(source[key] ?? '')), String(row.invoiceBilling?.jobValue ?? '')]);
};
const chargeSignature = rows => JSON.stringify(rows.map(row => [String(row._id), sourceSnapshot(row)]).sort());

// A single referenced delivery and invoice share the same physical ERP rows.
// Attach billing with primary-key PATCH; never create an invoice-only duplicate.
// Multi-DN invoices continue through the existing verified allocation flow.
export async function postPairedInvoice(db, rows, options, io) {
  if (!rows.length || /delivery|^dn$/i.test(rows[0].voucherTypeName || '')) return null;
  const items = rows.filter(row => row.quantityRole !== 'charge_only');
  const references = [...new Set(items.flatMap(refs))];
  if (references.length !== 1 || items.some(row => refs(row).length !== 1)) return null;
  if (items.every(done)) return rows;
  if (items.some(row => row.processingState === 'VERIFICATION_REQUIRED' && row.pairedWrite))
    return verifyPairedInvoice(db, rows, options.actor, io);
  if (items.some(row => done(row) || row.attemptId || ['SOURCE_CHANGED_AFTER_POST', 'POSTING', 'VERIFICATION_REQUIRED', 'FORCE_CLOSED', 'REJECTED', 'SOURCE_REMOVED', 'SOURCE_CANCELLED'].includes(row.processingState)))
    throw fail('Resolve the existing invoice write or changed source before linking its delivery.');
  const sourceBlock = items.map(dispatchSourcePostingBlock).find(Boolean);
  if (sourceBlock) throw fail(sourceBlock);
  const reference = references[0];
  const documents = await db.collection('dispatch_documents').find({ companyKey: rows[0].companyKey, voucherNumber: reference }).toArray();
  const notes = documents.filter(doc => /delivery|^dn$/i.test(doc.voucherTypeName || ''));
  if (notes.length !== 1 || ['SOURCE_CANCELLED', 'SOURCE_REMOVED'].includes(notes[0].documentState)) throw fail(`Delivery ${reference} is missing, cancelled or ambiguous.`);
  const note = notes[0];
  let dnRows = await db.collection('dispatch_lines').find({ companyKey: note.companyKey, voucherGuid: note.voucherGuid, sourcePresent: true }).toArray();
  if (!dnRows.length || note.voucherDate > rows[0].voucherDate) throw fail('Delivery items are missing or dated after the invoice.');
  // A recorded DN may supply separate invoices for different products. Use
  // the invoice-only writer and its verified per-item DN IDs for that case.
  const physicalNotes = dnRows.filter(row => row.quantityRole !== 'charge_only');
  if (physicalNotes.every(done) && items.every(row => row.proposedPayloads?.length)
    && items.flatMap(row => row.proposedPayloads).length < physicalNotes.flatMap(row => row.proposedPayloads || []).length)
    return null;
  const evaluated = [];
  for (const row of items) evaluated.push(await io.evaluate(row._id));
  const allowed = new Set(['dn_referenced_never_written', 'qty_exceeds_pending', 'qty_exceeds_order', 'multi_chalan_dedup_gap']);
  if (evaluated.some(row => !row.proposedPayloads?.length || row.flags?.some(flag => ['block', 'technical'].includes(flag.severity) && !allowed.has(flag.code))))
    throw fail(`Invoice source or ERP item matching is unresolved; no delivery was posted. ${evaluated.flatMap(row => (row.flags || [])
      .filter(flag => ['block', 'technical'].includes(flag.severity) && !allowed.has(flag.code)).map(flag => flag.reason)).join(' ')}`);
  for (const [index, row] of dnRows.entries()) if (!done(row)) dnRows[index] = await io.evaluate(row._id);
  const invoicePayloads = evaluated.flatMap(row => row.proposedPayloads || []);
  if (rows.some(row => row.quantityRole === 'charge_only' && Number(row.amount) !== 0)
    && evaluated.some(row => row.invoiceBilling?.jobValue == null)) throw fail('Invoice charges need an explicit product billing allocation before linking the delivery.');
  // Resolve every value before creating an unrecorded DN.
  const values = allocatePairedInvoiceValues(evaluated, { charges: rows.filter(row => row.quantityRole === 'charge_only') });
  const expectedInvoice = [...evaluated, ...rows.filter(row => row.quantityRole === 'charge_only')];
  if (evaluated.some(row => row.proposedPayloads.some(payload => dispatchPartyKey(payload.partyName) !== dispatchPartyKey(row.partyName))))
    throw fail('Invoice and ERP order parties differ. A quantity rule cannot authorize a wrong-party match.');
  const dnPayloads = dnRows.filter(row => row.quantityRole !== 'charge_only').flatMap(row => row.proposedPayloads || []);
  const sameItem = (a, b) => String(a.dispatchOrderId) === String(b.dispatchOrderId)
    && String(a.jobCardNo) === String(b.jobCardNo) && normal(a.itemName) === normal(b.itemName)
    && dispatchPartyKey(a.partyName) === dispatchPartyKey(b.partyName) && Number(a.dispatchQty) === Number(b.dispatchQty);
  const used = new Set();
  const allocations = invoicePayloads.map(payload => {
    const matches = dnPayloads.map((dn, index) => ({ dn, index })).filter(({ dn, index }) => !used.has(index) && sameItem(payload, dn));
    if (matches.length !== 1) throw fail('Invoice and delivery need a unique, equal JOB/product/order/party/quantity allocation.');
    used.add(matches[0].index);
    return { invoice: payload, dn: matches[0].dn };
  });
  if (used.size !== dnPayloads.length) throw fail('Invoice does not cover the complete delivery allocation.');
  if (dnRows.some(row => !done(row) && (row.processingState !== 'READY_TO_POST' || dispatchSourcePostingBlock(row))))
    throw fail('The linked delivery has an unresolved quantity, source or ERP conflict.');
  if (!dnRows.every(done)) {
    if (options.receivedPushRunId) throw fail('The linked delivery must finish its own authorized queue step first.');
    await io.postDelivery(note, { voucherGuid: rows[0].voucherGuid, signature: signature(expectedInvoice) });
    dnRows = await db.collection('dispatch_lines').find({ companyKey: note.companyKey, voucherGuid: note.voucherGuid, sourcePresent: true }).toArray();
    if (!dnRows.every(row => done(row) || row.quantityRole === 'charge_only')) throw fail('Delivery write needs verification before invoice linking.');
  }
  const token = randomUUID(), locked = [];
  try {
    for (const guid of [...new Set([rows[0].voucherGuid, note.voucherGuid])].sort()) {
      const document = await db.collection('dispatch_documents').findOneAndUpdate({ companyKey: note.companyKey, voucherGuid: guid,
        $or: [{ writeLock: { $exists: false } }, { 'writeLock.expiresAt': { $lt: new Date() } }] },
      { $set: { writeLock: { attemptId: token, expiresAt: new Date(Date.now() + 5 * 60_000) } } }, { returnDocument: 'after' });
      if (!document || ['SOURCE_CANCELLED', 'SOURCE_REMOVED'].includes(document.documentState)) throw fail('Invoice or delivery is being synced, cancelled or posted. Recheck before retrying.');
      locked.push(guid);
    }
    const currentInvoice = await db.collection('dispatch_lines').find({ companyKey: note.companyKey, voucherGuid: rows[0].voucherGuid, sourcePresent: true }).toArray();
    const currentDn = await db.collection('dispatch_lines').find({ companyKey: note.companyKey, voucherGuid: note.voucherGuid, sourcePresent: true }).toArray();
    if (signature(currentInvoice) !== signature(expectedInvoice)
      || signature(currentDn) !== signature(dnRows)) throw fail('Invoice or delivery source changed before linking. Recheck the latest allocation.');
    const transactions = await io.list({ challanNo: allocations[0].dn.challanNo });
    const targets = new Set();
    const planned = [];
    for (const { invoice, dn } of allocations) {
      const matches = transactions.filter(tx => tx.id != null && !targets.has(String(tx.id)) && String(tx.dnNo) === reference
        && sameItem(invoice, tx) && Number(tx.effectiveQty) === Number(tx.dispatchQty)
        && String(tx.dispatchDate).slice(0, 10) <= rows[0].voucherDate
        && (!tx.invoiceNo || tx.invoiceNo === rows[0].voucherNumber));
      if (matches.length !== 1) throw fail('Fresh ERP delivery does not uniquely match the invoice, or belongs to another invoice.');
      let tx = matches[0];
      if (io.details) tx = await io.details(tx);
      if (typeof tx.isBillable !== 'boolean') throw fail('ERP billing eligibility is unavailable; refresh the existing delivery before invoice linking.');
      targets.add(String(tx.id));
      let patch = { invoiceNo: rows[0].voucherNumber,
        dnNo: reference, linkedDnNos: reference, dispatchType: 'Invoice', rate: String(invoice.rate || '0'),
        jobValue: values.get(invoice), isBillable: true };
      let instructionAudit = [];
      if (io.instructions) {
        const owner = evaluated.find(row => row.proposedPayloads.includes(invoice));
        const policy = await io.instructions(dispatchSourceReferences(owner), [{ ...tx, ...patch }]);
        patch = Object.fromEntries(Object.keys(patch).filter(key => Object.hasOwn(policy.payloads[0], key)).map(key => [key, policy.payloads[0][key]]));
        instructionAudit = policy.applied;
      }
      planned.push({ transactionId: tx.id, baseline: tx, patch, instructionAudit });
    }
    // Document-number collisions are checked independently of quantity rules.
    const existingInvoice = await io.list({ invoiceNo: rows[0].voucherNumber });
    if (existingInvoice.some(tx => !targets.has(String(tx.id)))) throw fail('Another ERP dispatch already uses this invoice; no second dispatch will be created.');
    const claimed = [];
    try {
      for (const row of evaluated) {
        const plans = row.proposedPayloads.map(payload => planned[allocations.findIndex(a => a.invoice === payload)]);
        claimed.push(await io.save(row, { processingState: 'VERIFICATION_REQUIRED', attemptId: token,
          pairedWrite: { reference, noteGuid: note.voucherGuid, plans, sourceFingerprint: row.sourceFingerprint,
            sourceSnapshot: sourceSnapshot(row), chargeSnapshot: chargeSignature(expectedInvoice.filter(row => row.quantityRole === 'charge_only')), at: new Date() } }));
      }
      for (const row of claimed) await io.audit(row, { outcome: 'POSTING', attemptId: token,
        apiCall: { method: 'PATCH', plans: row.pairedWrite.plans }, message: 'Link invoice to verified physical DN transactions; counted quantity is unchanged.', resolved: false });
    } catch (error) {
      // No ERP request has been sent yet, so release only our unsent intents.
      for (const row of claimed) await io.save(row, { processingState: 'REVIEW_REQUIRED', attemptId: null, pairedWrite: null });
      throw error;
    }
    for (const plan of planned) {
      try { await io.patch(plan.transactionId, plan.patch, { idempotencyKey: `${token}:${plan.transactionId}` }); }
      catch { break; } // Unknown/partial outcomes are read back, never resent.
    }
    return await verifyPairedInvoice(db, claimed, options.actor, io);
  } finally {
    for (const guid of locked) await db.collection('dispatch_documents').updateOne({ companyKey: note.companyKey, voucherGuid: guid, 'writeLock.attemptId': token }, { $unset: { writeLock: '' } });
  }
}

export async function verifyPairedInvoice(db, rows, actor, io) {
  const result = [];
  for (const row of rows) {
    if (!row.pairedWrite || done(row)) { result.push(row); continue; }
    if (!Array.isArray(row.pairedWrite.plans) || !row.pairedWrite.plans.length) throw fail('The original paired invoice verification plan is missing; reconcile its existing ERP entry.');
    const verified = [];
    let physicalVerified = 0;
    let reason = 'The existing invoice attachment does not yet match fresh ERP readback. No update or dispatch will be resent.';
    for (const plan of row.pairedWrite.plans) {
      const ledger = await io.list({ challanNo: plan.baseline.challanNo });
      let tx = ledger.find(tx => String(tx.id) === String(plan.transactionId));
      if (tx && io.details) tx = await io.details(tx);
      if (tx && tx.dnNo === row.pairedWrite.reference && Number(tx.effectiveQty) > 0
        && ['id', 'challanNo', 'dispatchOrderId', 'jobCardNo', 'itemName', 'partyName', 'dispatchQty', 'effectiveQty'].every(key =>
          ['dispatchQty', 'effectiveQty'].includes(key) ? Number(tx[key]) === Number(plan.baseline[key])
            : String(tx[key] ?? '') === String(plan.baseline[key] ?? ''))) physicalVerified++;
      if (tx && tx.isBillable !== true)
        reason = `ERP transaction ${tx.id} remains nonbillable, so its invoice billing cannot be verified. Use the audited billing correction workflow to update this existing transaction, then verify again. No replacement dispatch or resend is allowed.`;
      if (tx && tx.isBillable === true && Object.entries({ ...plan.baseline, ...plan.patch }).every(([key, value]) =>
        // Server-managed metadata is not part of a dispatch identity.
        !['id', 'challanNo', 'dispatchOrderId', 'jobCardNo', 'itemName', 'partyName', 'dispatchQty', 'effectiveQty', 'dispatchDate', ...Object.keys(plan.patch)].includes(key)
        || (['dispatchQty', 'effectiveQty', 'rate', 'jobValue'].includes(key) ? Number(tx[key]) === Number(value) : String(tx[key] ?? '') === String(value ?? '')))) verified.push(tx);
    }
    if (verified.length !== row.pairedWrite.plans.length) {
      const completeSource = !dispatchSourcePostingBlock(row) && row.sourceFingerprint === row.pairedWrite.sourceFingerprint;
      const obsolete = new Set(['dn_referenced_never_written', 'tally_sheet_review', 'source_manual_review', 'source_review_approval']);
      const flags = physicalVerified === row.pairedWrite.plans.length && completeSource
        ? (row.flags || []).filter(flag => !obsolete.has(flag.code)) : row.flags || [];
      const changed = row.lastTechnicalError !== reason || flags.length !== (row.flags || []).length;
      result.push(changed ? await io.save(row, { lastTechnicalError: reason, flags }) : row);
      continue;
    }
    const [document, charges] = await Promise.all([
      db.collection('dispatch_documents').findOne({ companyKey: row.companyKey, voucherGuid: row.voucherGuid }),
      db.collection('dispatch_lines').find({ companyKey: row.companyKey, voucherGuid: row.voucherGuid, sourcePresent: true, quantityRole: 'charge_only' }).toArray(),
    ]);
    const closed = ['SOURCE_CANCELLED', 'SOURCE_REMOVED', 'SOURCE_OPTIONAL', 'FORCE_CLOSED', 'REJECTED'];
    const sourceChanged = row.sourcePresent === false || !document || closed.includes(document.documentState) || document.isCancelled
      || closed.includes(row.processingState) || row.processingState === 'SOURCE_CHANGED_AFTER_POST'
      || row.sourceFingerprint !== row.pairedWrite.sourceFingerprint || dispatchSourcePostingBlock(row)
      || (row.pairedWrite.sourceSnapshot && sourceSnapshot(row) !== row.pairedWrite.sourceSnapshot)
      || (row.pairedWrite.chargeSnapshot != null ? chargeSignature(charges) !== row.pairedWrite.chargeSnapshot : charges.length > 0)
      || (document.alterId != null && row.sourceAlterId != null && Number(document.alterId) !== Number(row.sourceAlterId));
    const state = sourceChanged ? row.sourcePresent === false ? 'SOURCE_REMOVED' : document?.isCancelled ? 'SOURCE_CANCELLED'
      : closed.includes(document?.documentState) ? document.documentState : closed.includes(row.processingState) ? row.processingState : 'SOURCE_CHANGED_AFTER_POST' : 'POSTED';
    const holdReason = 'The earlier invoice attachment is verified in ERP, but its current source changed or became unavailable. Reconcile the existing transaction before posting a revision.';
    const flags = sourceChanged ? [...(row.flags || []).filter(flag => flag.code !== 'source_changed_after_post'),
      { code: 'source_changed_after_post', severity: 'block', reason: holdReason }] : [];
    const saved = await io.save(row, { processingState: state, erpTransactionId: verified[0].id, erpTransactions: verified,
      proposedPayloads: verified, writePayloads: verified, verifiedAt: new Date(), lastTechnicalError: '',
      flags, pairedWrite: { ...row.pairedWrite, verifiedAt: new Date() } });
    await io.audit(saved, { actor, outcome: state, transactionId: verified[0].id,
      message: sourceChanged ? holdReason : 'Invoice and delivery verified on the same ERP transaction(s); physical quantity was counted once.', resolved: !sourceChanged });
    result.push(saved);
  }
  return result;
}
