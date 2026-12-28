// One-time corrections explicitly approved by the user on 28 December 2026.
// ERP writes remain in the normal verified posting flow. --bill-780 requires
// a fresh invoice-only summary with zero added quantity for existing DN #4780.
import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { effectiveDispatchSource } from '../src/lib/dispatch-effective-source.mjs';
const { saveDispatchOverride, previewManualDispatchLine, submitManualDispatchLine } = await import('../src/lib/dispatch-processing.js');
const { findFmsEntries, listDispatchTransactions, getClientAliases, getDispatchTransactionById, readDispatchItemBalance } = await import('../src/lib/dispatch-erp-client.js');
const { parseClientAliases } = await import('../src/lib/dispatch-client-aliases.mjs');

if (process.env.MONGODB_DB !== 'parasoffset') throw Error('Expected parasoffset database.');
const apply = process.argv.includes('--apply');
const bill780 = process.argv.includes('--bill-780');
if (bill780 && !apply) throw Error('--bill-780 requires --apply.');
const invoice = '2951/2026-27', dn = 'POPL/1559/26-27';
const expected = [
  { originalSerial: '2483', serial: '2489', quantity: 780, amount: 15210, entryId: 16161, item: 'JD IT (B/W)' },
  { originalSerial: '2484', serial: '2490', quantity: 840, amount: 16380, entryId: 16162, item: 'VERSACE (BLACK BOX)' },
];
const actor = { type: 'user', userId: 'explicit-user-invoice-2951-2026-12-28' };
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 2, serverSelectionTimeoutMS: 12000, socketTimeoutMS: 20000 });
try {
  await client.connect();
  const db = client.db('parasoffset');
  const rows = await db.collection('dispatch_lines').find({ voucherNumber: invoice, sourcePresent: true }).sort({ sourceLineIndex: 1 }).toArray();
  if (rows.length !== 2) throw Error('Invoice item count changed.');
  const aliases = parseClientAliases(await getClientAliases('IQRA ENTERPRISES'));
  const entries = await findFmsEntries({ jobNo: '1254', voucherDate: '2026-12-22' });
  const targets = expected.map(spec => {
    const row = rows.find(row => String(row.serialReference) === spec.originalSerial);
    if (!row) throw Error('Original serial changed.');
    const source = effectiveDispatchSource(row);
    if (row.partyName !== 'IQRA ENTERPRISES' || source.voucherDate !== '2026-12-22'
      || String(source.jobReference) !== '1254' || Number(source.quantity) !== spec.quantity
      || Number(source.amount) !== spec.amount || String(source.linkedDnNos).trim() !== dn
      || ![spec.originalSerial, spec.serial].includes(String(source.serialReference))) throw Error('Invoice source changed.');
    const target = entries.filter(entry => Number(entry.id) === spec.entryId && Number(entry.jobNo) === 1254
      && Number(entry.serialNumber) === Number(spec.serial) && Number(entry.jobCardId) === 1355
      && entry.itemName === spec.item && aliases.includes(entry.partyName));
    if (target.length !== 1) throw Error('Approved ERP item/alias is no longer confirmed.');
    return { row, source, spec };
  });
  const ledger = await listDispatchTransactions({ jobCardNo: '1254' });
  console.log(JSON.stringify({ event: 'verified', apply, aliases,
    mappings: expected.map(spec => ({ from: spec.originalSerial, to: spec.serial, quantity: spec.quantity, amount: spec.amount })),
    deliveries: ledger.filter(tx => tx.dnNo === dn).map(tx => ({ id: tx.id, item: tx.itemName, quantity: tx.effectiveQty, invoice: tx.invoiceNo })) }));
  if (apply) for (const { row, source, spec } of targets) {
    if (['POSTED', 'ALREADY_RECORDED'].includes(row.processingState)) continue;
    if (row.attemptId || row.erpTransactionId) throw Error('Verify existing write before correcting references.');
    const result = String(source.serialReference) === spec.serial ? row : await saveDispatchOverride(db, String(row._id), {
      version: row.version, values: { serialReference: spec.serial }, quantitySplits: row.overrides?.quantitySplits || [],
      processWithUpload: false,
      note: `User approved S.No correction ${spec.originalSerial} -> ${spec.serial} on invoice ${invoice}. ERP item ${spec.entryId} and IQRA/KNIT INDIA aliases verified. Billing only; do not add delivery quantity.`,
    }, actor);
    console.log(JSON.stringify({ event: 'corrected', id: String(result._id), state: result.processingState,
      serial: effectiveDispatchSource(result).serialReference, flags: result.flags, payloads: result.proposedPayloads,
      additionalPhysicalQuantity: result.invoiceBilling?.additionalPhysicalQuantity }));
  }
  if (bill780) {
    const row = await db.collection('dispatch_lines').findOne({ _id: targets[0].row._id });
    if (!['POSTED', 'ALREADY_RECORDED'].includes(row.processingState)) {
      const preview = await previewManualDispatchLine(db, String(row._id), { version: row.version }, actor);
      if (!preview.canSubmit || preview.mode !== 'INVOICE_ONLY' || preview.additionalPhysicalQuantity !== 0
        || Number(preview.invoiceAmount) !== 15210 || Number(preview.documentQuantity) !== 780
        || preview.linkedDocuments.length !== 1 || Number(preview.linkedDocuments[0].id) !== 4780
        || Number(preview.resultingDispatched) !== Number(preview.alreadyDispatched))
        throw Error('Billing preview does not preserve the existing delivery. No ERP request sent.');
      console.log(JSON.stringify({ event: 'billing_preview', preview }));
      const posted = await submitManualDispatchLine(db, String(row._id), {
        version: row.version, summaryToken: preview.token,
        corrections: { note: 'User explicitly approved invoice 2951 billing value 15210 against verified DN transaction 4780. Add zero physical quantity; preserve the existing 780-piece delivery.' },
      }, actor);
      console.log(JSON.stringify({ event: 'billing_result', state: posted.processingState, transactionId: posted.erpTransactionId, flags: posted.flags }));
      if (!['POSTED', 'ALREADY_RECORDED'].includes(posted.processingState)) throw Error('Billing is not verified. Do not resend; inspect the saved attempt.');
    }
    const [physical, transactions, balance] = await Promise.all([
      getDispatchTransactionById(4780), listDispatchTransactions({ jobCardNo: '1254' }),
      readDispatchItemBalance(entries.find(entry => Number(entry.id) === 16161)),
    ]);
    // The original DN also receives invoiceNo as an ownership link; only the
    // separate zero-quantity billing transaction counts as an invoice entry.
    const bills = transactions.filter(tx => tx.invoiceNo === invoice && tx.itemName === 'JD IT (B/W)'
      && tx.dispatchType === 'Only for Invoice');
    if (bills.length !== 1 || Number(bills[0].jobValue) !== 15210 || Number(bills[0].effectiveQty) !== 0
      || Number(physical.dispatchQty) !== 780 || Number(physical.effectiveQty) !== 780 || physical.invoiceNo !== invoice)
      throw Error('Final invoice/delivery readback differs. Do not resend; verify the saved attempt.');
    console.log(JSON.stringify({ event: 'billing_verified', invoice: bills[0],
      delivery: { id: physical.id, quantity: physical.dispatchQty, physicalQuantity: physical.effectiveQty }, balance }));
  }
} catch (error) {
  console.error(JSON.stringify({ error: error.name, code: error.code, message: String(error.message).slice(0, 500) }));
  process.exitCode = 1;
} finally { await client.close(); }
