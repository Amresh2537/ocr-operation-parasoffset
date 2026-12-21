import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb, matches } from './helpers/memory-save-db.mjs';
import { transactionMatchesPayload } from '../src/lib/dispatch-rules.mjs';
import { saveStandingInstruction } from '../src/lib/dispatch-standing-instructions.mjs';

const payload = { challanNo: '110', invoiceNo: '772/2026-27', jobCardNo: 900,
  itemName: 'History 6', dispatchQty: '100', dispatchDate: '2026-04-01', partyName: 'School', dispatchOrderId: 900 };
let transactions, writes, readOptions, writeGate;
const services = {
  listDispatchOrders: async ({jobCardNo}) => [{ id: Number(jobCardNo), jobCardNo, itemName: 'History 6', partyName: 'School', orderQty: '1000', pendingQty: '1000' }],
  listDispatchTransactions: async () => transactions,
  dispatchWritesEnabled: () => true, dispatchWriteMode: () => 'legacy-batch',
  checkDispatchDuplicate: async () => null, appendDispatchAudit: async () => {},
  verifyDispatchPayloads: async (payloads, options) => {
    readOptions.push(options);
    const verified = [], missing = [];
    for (const value of payloads) {
      const found = transactions.find(row => transactionMatchesPayload(row, value, options));
      if (found) verified.push(found); else missing.push(value);
    }
    return { complete: missing.length === 0, verified, missing };
  },
  recordDispatchPayloads: async payloads => {
    writes++;
    if (writeGate) await writeGate();
    transactions = payloads.map((value, index) => ({ ...value, id: index + 1 }));
    return { status: 200 };
  },
};
const { postDispatchLine, postDispatchVoucher, verifyDispatchLine } = await applicationModule('src/lib/dispatch-processing.js', services,
  new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
function setup(extra = {}) {
  transactions = []; writes = 0; readOptions = []; writeGate = null;
  const row = { _id: new ObjectId(), companyKey: 'paras', voucherGuid: 'v1', sourcePresent: true,
    partyName: 'School', sourceAlterId: 1, version: 1, processingState: 'READY_TO_POST', reportOnly: false, syncMode: 'LIVE',
    proposedPayloads: [payload], ...extra };
  const db = memorySaveDb({ dispatch_lines: [row], dispatch_documents: [{ companyKey: 'paras', voucherGuid: 'v1', alterId: 1 }] });
  const collection = db.collection.bind(db);
  db.collection = name => ({ ...collection(name), countDocuments: async query => (db.state[name] || []).filter(row => matches(row, query)).length });
  return db;
}

test('guidance saved after an entry becomes ready blocks its cached posting before any ERP write', async () => {
  const db = setup();
  await saveStandingInstruction(db, { companyKey: 'paras', ruleId: 'unsupported-client-rule', version: 0,
    active: true, mode: 'guidance', instruction: 'New dispatch behavior requires a backend implementation.',
    conditions: [], actions: [], note: 'Explicit user instruction' }, { type: 'mcp', userId: 'owner' });
  const result = await postDispatchLine(db, db.state.dispatch_lines[0]._id, { actor: { type: 'mcp', userId: 'owner' } });
  assert.equal(result.processingState, 'REVIEW_REQUIRED');
  assert.match(result.flags.map(flag => flag.reason).join(' '), /First add support/);
  assert.equal(result.attemptId, null, 'a refused, unsent intent must not become an uncertain ERP write');
  assert.equal(result.writePayloads, null);
  assert.equal(writes, 0);
});

test('uncertain received-data writes keep strict document verification after a later retry', async () => {
  const db = setup({ processingState: 'VERIFICATION_REQUIRED', attemptId: 'old', writePayloads: [payload], reportOnly: true });
  transactions = [{ ...payload, id: 1, dispatchDate: '2026-04-02' }];
  const row = await verifyDispatchLine(db, db.state.dispatch_lines[0]._id);
  assert.equal(row.processingState, 'VERIFICATION_REQUIRED');
  assert.equal(readOptions[0].strictDocument, true);
  assert.equal(writes, 0);
});

test('verification cannot overwrite a source-change hold with POSTED', async () => {
  const db = setup({ processingState: 'SOURCE_CHANGED_AFTER_POST', attemptId: 'old', writePayloads: [payload] });
  transactions = [{ ...payload, id: 1 }];
  await assert.rejects(verifyDispatchLine(db, db.state.dispatch_lines[0]._id), /source|state|pending|uncertain/i);
  assert.equal(db.state.dispatch_lines[0].processingState, 'SOURCE_CHANGED_AFTER_POST');
  assert.equal(readOptions.length, 0);
});

test('verification leaves an active voucher writer alone', async () => {
  const db = setup({ processingState: 'POSTING', attemptId: 'active', writePayloads: [payload] });
  db.state.dispatch_documents[0].writeLock = { attemptId: 'active', expiresAt: new Date(Date.now() + 60_000) };
  await assert.rejects(verifyDispatchLine(db, db.state.dispatch_lines[0]._id), /progress|active|lock/i);
  assert.equal(db.state.dispatch_lines[0].processingState, 'POSTING');
  assert.equal(readOptions.length, 0);
});

test('single-item writes hold the same source lease as multi-item writes until settlement', async () => {
  const db = setup();
  let release, started;
  const waiting = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  writeGate = async () => { started(); await gate; };
  const pending = postDispatchLine(db, db.state.dispatch_lines[0]._id, { expectedVersion: 1 });
  await waiting;
  try { assert.ok(db.state.dispatch_documents[0].writeLock); }
  finally { release(); await pending; }
  assert.equal(db.state.dispatch_documents[0].writeLock, undefined);
  assert.equal(writes, 1);
});

test('a source sibling added before the lease is acquired invalidates the old posting snapshot', async () => {
  const db = setup();
  const collection = db.collection.bind(db);
  let added = false;
  db.collection = name => {
    const result = collection(name);
    if (name === 'dispatch_documents') {
      const claim = result.findOneAndUpdate.bind(result);
      result.findOneAndUpdate = async (...args) => {
        if (!added) {
          added = true;
          db.state.dispatch_lines.push({ ...db.state.dispatch_lines[0], _id: new ObjectId(), processingState: 'UNPROCESSED' });
        }
        return claim(...args);
      };
    }
    return result;
  };
  await assert.rejects(postDispatchVoucher(db, 'paras', 'v1'), /source|changed|snapshot/i);
  assert.equal(writes, 0);
  assert.equal(db.state.dispatch_documents[0].writeLock, undefined);
});

test('a partially recorded batch cannot be resent when the coarse duplicate endpoint returns no evidence', async () => {
  const db = setup();
  db.state.dispatch_lines.push({ ...db.state.dispatch_lines[0], _id: new ObjectId(), proposedPayloads: [{ ...payload, jobCardNo: 901, dispatchOrderId: 901 }] });
  transactions = [{ ...payload, id: 1 }];
  const result = await postDispatchVoucher(db, 'paras', 'v1');
  assert.equal(writes, 0);
  assert.ok(result.every(row => row.processingState !== 'POSTED'));
  assert.equal(result.find(row => row.proposedPayloads[0].jobCardNo === 901).processingState, 'REVIEW_REQUIRED');
});

test('direct posting cannot bypass the April business-date boundary', async () => {
  const db = setup({ voucherDate: '2026-02-01' });
  await assert.rejects(postDispatchLine(db, db.state.dispatch_lines[0]._id), /April|date|scope/i);
  assert.equal(writes, 0);
  assert.equal(db.state.dispatch_lines[0].attemptId, undefined);
});
