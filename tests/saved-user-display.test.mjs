import test from 'node:test';
import assert from 'node:assert/strict';
import { savedUserLabel, safeUserName, erpUserName, resolveSavedUserRows, userNameForAudit } from '../src/lib/saved-user-display.mjs';
import { duplicateMessage } from '../src/lib/production-duplicate.mjs';
import { savedHistory } from '../src/lib/entry-history.mjs';
import { reportCsv, reportRecords } from '../src/lib/save-report.mjs';
import { createSessionJwt, verifySessionJwt } from '../src/lib/jwt-session.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
const actorId = 'f78e5aa3-82fe-4d99-8cf7-98ba56c96e23';
const otherId = 'e2102ca7-d250-4a8e-bcf9-3c45d6eec325';
const base = { id: 'saved-row', status: 'SAVED', completionId: 4630, selectedOperationId: 8268, jobCardNumber: 269, savedBy: actorId };

test('saved row and CSV display ERP name while preserving immutable audit UUID', () => {
  const row = { ...base, savedByDisplayName: 'Production Reviewer', savedByNameStatus: 'resolved' };
  assert.equal(savedHistory(row).savedBy, 'Production Reviewer');
  assert.equal(savedUserLabel(row), 'Production Reviewer');
  assert.match(reportCsv([row]), /Production Reviewer/); assert.doesNotMatch(reportCsv([row]), new RegExp(actorId));
  assert.equal(row.savedBy, actorId);
  assert.match(duplicateMessage(row), /Production Reviewer/); assert.doesNotMatch(duplicateMessage(row), new RegExp(actorId));
});
test('unresolved legacy/new saves and ID-like name fields never display UUID and remain unverified', () => {
  for (const row of [base, { ...base, savedByDisplayName: actorId }, { savedBy: '507f1f77bcf86cd799439011' }, { savedBy: '123' }, {}]) {
    assert.equal(savedUserLabel(row), 'Unknown user (unverified)');
    assert.equal(savedHistory(row).savedBy, 'Unknown user (unverified)');
    assert.doesNotMatch(reportCsv([row]), new RegExp(actorId));
  }
  assert.equal(safeUserName('Unknown user (unverified)'), null);
  assert.equal(erpUserName({ displayName: actorId, username: 'erp-reviewer', phone: '919876543210' }), 'erp-reviewer');
});
test('historical saves resolve from directory, attempt audit, sibling stored names, and matching viewer only', async () => {
  const db = memorySaveDb({ erp_user_display_names: [{ _id: actorId, displayName: 'ERP Username' }], production_save_attempts: [{ actor: otherId, actorDisplayName: 'Earlier Reviewer' }] });
  const source = [base, { ...base, id: 'other', savedBy: otherId }];
  const resolved = await resolveSavedUserRows(source, { db, sessionUser: { userId: 'unrelated', displayName: 'Viewer' } });
  assert.deepEqual(resolved.map(savedUserLabel), ['ERP Username', 'Earlier Reviewer']);
  assert.equal(source[0].savedByDisplayName, undefined); assert.equal(resolved[0].savedBy, actorId);
  const sibling = await resolveSavedUserRows([base, { ...base, id: 'new', savedByDisplayName: 'Known Reviewer' }]);
  assert.equal(savedUserLabel(sibling[0]), 'Known Reviewer');
  const unknown = await resolveSavedUserRows([base], { sessionUser: { userId: otherId, displayName: 'Different Verifier' } });
  assert.equal(unknown[0].savedByNameStatus, 'unverified'); assert.equal(savedUserLabel(unknown[0]), 'Unknown user (unverified)');
});
test('completion 4630 resolves exact scoped ERP completion through shared read-only operation GET', async () => {
  const calls = []; const rows = await resolveSavedUserRows([base, { ...base, id: 'second', completionId: 4631 }], { readOperation: async path => {
    calls.push(path); return { code: 200, body: { completions: [{ id: 4630, operationId: 8268, jobCardNumber: 269, createdByName: 'ERP Saved User', createdByUserId: actorId }] } };
  } });
  assert.deepEqual(calls, ['/api/schedule/operations/8268']);
  assert.equal(savedUserLabel(rows[0]), 'ERP Saved User'); assert.equal(rows[0].savedBy, actorId);
  assert.equal(savedUserLabel(rows[1]), 'Unknown user (unverified)');
});
test('wrong completion, different actor/JC/operation, ambiguous readback, or unavailable ERP cannot invent saver name', async () => {
  for (const completion of [{ id: 999, createdByName: 'Wrong Record' }, { id: 4630, createdByName: 'Different Actor', createdByUserId: otherId }, { id: 4630, createdByName: 'Different Creator', createdBy: otherId }, { id: 4630, jobCardNumber: 888, createdByName: 'Wrong JC' }, { id: 4630, operationId: 777, createdByName: 'Wrong Operation' }]) {
    const [row] = await resolveSavedUserRows([base], { readOperation: async () => ({ code: 200, body: { completions: [completion] } }) });
    assert.equal(savedUserLabel(row), 'Unknown user (unverified)');
  }
  for (const readOperation of [async () => { throw Error('Mock unavailable'); }, async () => ({ code: 403 }), async () => ({ code: 200, body: { completions: [{ id: 4630, createdByName: 'A' }, { id: 4630, createdByName: 'B' }] } })]) {
    const [row] = await resolveSavedUserRows([base], { readOperation }); assert.equal(row.savedByNameStatus, 'unverified');
  }
});
test('trial history retains its own saver name independently of current live saver in report and CSV', async () => {
  const rows = await resolveSavedUserRows([{ ...base, savedByDisplayName: 'Live User', trialSaveHistory: [{ status: 'TRIAL_SAVED', savedBy: otherId, savedByDisplayName: 'Trial User' }] }]);
  assert.deepEqual(reportRecords(rows).map(savedUserLabel), ['Trial User', 'Live User']);
  const csv = reportCsv(rows); assert.match(csv, /Trial User/); assert.match(csv, /Live User/); assert.doesNotMatch(csv, new RegExp(`${actorId}|${otherId}`));
});
test('authenticated ERP display name survives signed JWT, old sessions remain valid, and ID-only name is ignored', () => {
  const secret = 'test-only-session-secret-with-more-than-32-characters';
  const identity = { userId: actorId, phone: '919876543210' };
  const token = createSessionJwt({ ...identity, displayName: 'ERP Reviewer' }, secret);
  assert.equal(verifySessionJwt(token, secret).user.displayName, 'ERP Reviewer');
  assert.equal(verifySessionJwt(createSessionJwt(identity, secret), secret).user.userId, actorId);
  assert.equal(verifySessionJwt(createSessionJwt({ ...identity, displayName: actorId }, secret), secret).user.displayName, undefined);
});
test('audit name lookup uses authenticated name or stored ERP profile and gracefully falls back', async () => {
  const db = memorySaveDb({ erp_user_display_names: [{ _id: actorId, displayName: 'Stored ERP Name' }] });
  assert.equal(await userNameForAudit(db, { userId: actorId }), 'Stored ERP Name');
  assert.equal(await userNameForAudit(db, { userId: actorId, username: 'Current ERP Name' }), 'Current ERP Name');
  assert.equal(await userNameForAudit(db, { userId: otherId }), null);
});
