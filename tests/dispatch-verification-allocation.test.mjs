import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

test('one ERP result cannot mark two identical attempted lines posted during settlement or later verification', async () => {
  let requests = 0;
  const payload = { challanNo: 'C1', jobCardNo: 90, itemName: 'Book', dispatchQty: '100', dispatchOrderId: 90, partyName: 'School' };
  const rows = [0, 1].map(index => ({ _id: new ObjectId(), sourceLineIndex: index, companyKey: 'paras', voucherGuid: 'v1', sourcePresent: true,
    partyName: 'School', processingState: 'READY_TO_POST', version: 1, syncMode: 'LIVE', reportOnly: false, proposedPayloads: [{ ...payload }] }));
  const db = memorySaveDb({ dispatch_lines: rows, dispatch_documents: [{ companyKey: 'paras', voucherGuid: 'v1', documentState: 'RECEIVED' }] });
  const { postDispatchVoucher, verifyDispatchLine } = await applicationModule('src/lib/dispatch-processing.js', {
    dispatchWritesEnabled: () => true, dispatchWriteMode: () => 'legacy-batch', appendDispatchAudit: async () => {},
    checkDispatchDuplicate: async () => null,
    listDispatchOrders: async () => [{ id: 90, jobCardNo: 90, itemName: 'Book', partyName: 'School', orderQty: '1000', pendingQty: '1000' }],
    listDispatchTransactions: async () => [],
    verifyDispatchPayloads: async () => ({ complete: false, verified: requests ? [{ ...payload, id: 7 }] : [], missing: [payload] }),
    recordDispatchPayloads: async () => { requests++; return { status: 200 }; },
  }, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  const settled = await postDispatchVoucher(db, 'paras', 'v1');
  assert.equal(settled[0].processingState, 'POSTED');
  assert.equal(settled[1].processingState, 'VERIFICATION_REQUIRED');
  assert.equal(settled[1].erpTransactionId, null);
  const retried = await verifyDispatchLine(db, rows[1]._id);
  assert.equal(retried.processingState, 'VERIFICATION_REQUIRED');
  assert.equal(retried.verificationMissing.length, 1);
  assert.equal(requests, 1, 'verification must not resend the batch');
  assert.equal(db.state.dispatch_lines.filter(row => row.processingState === 'POSTED').length, 1);
});
