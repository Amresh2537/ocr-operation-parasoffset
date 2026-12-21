import test from 'node:test';
import assert from 'node:assert/strict';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { applyStandingInstructions, listStandingInstructions, saveStandingInstruction } from '../src/lib/dispatch-standing-instructions.mjs';

const actor = { type: 'mcp', userId: 'owner' };
const input = { companyKey: 'paras', ruleId: 'packing-reference', version: 0, active: true, mode: 'enforced',
  instruction: 'For Keebo invoices, require the PO number before dispatch posting.',
  conditions: [{ field: 'partyName', operator: 'contains', value: 'Keebo' }],
  actions: [{ kind: 'require_fields', target: 'source', fields: ['poNumber'], message: 'Confirm the customer PO first.' }], note: 'Explicit user instruction' };
const source = { companyKey: 'paras', partyName: 'Keebo Edutainment Private Limited', quantity: 10 };
const payload = { dispatchType: 'Invoice', invoiceNo: 'INV1', dispatchQty: '10', rate: '5', jobValue: '50' };

test('new business rules persist, apply on the next read, audit revisions and can be disabled without code changes', async () => {
  const db = memorySaveDb();
  assert.equal((await saveStandingInstruction(db, input, actor)).version, 1);
  let rules = await listStandingInstructions(db, { companyKey: 'paras' });
  assert.match(applyStandingInstructions(source, [payload], rules).flags[0].reason, /PO first/);
  assert.deepEqual(applyStandingInstructions({ ...source, poNumber: 'PO1' }, [payload], rules).flags, []);
  assert.deepEqual(applyStandingInstructions({ ...source, partyName: 'Another buyer' }, [payload], rules).applied, []);
  await assert.rejects(saveStandingInstruction(db, input, actor), /latest version/);
  await saveStandingInstruction(db, { ...input, version: 1, active: false }, actor);
  rules = await listStandingInstructions(db, { companyKey: 'paras' });
  assert.deepEqual(rules, []);
  assert.equal((await listStandingInstructions(db, { companyKey: 'paras', includeInactive: true }))[0].history.length, 2);
});

test('unsupported prose is recorded as guidance and holds matching processing until backend support exists', async () => {
  const db = memorySaveDb();
  const saved = await saveStandingInstruction(db, { ...input, mode: 'guidance', actions: [],
    instruction: 'When reviewing a seasonal launch, explain the customer context and ask me about unusual packing.' }, actor);
  assert.equal(saved.execution, 'assistant_guidance_only');
  assert.equal(saved.requiresBackendSupport, true);
  assert.equal(saved.processingBlocked, true);
  assert.match(saved.nextAction, /First add support.*then save an enforced rule/);
  const policy = applyStandingInstructions(source, [payload], await listStandingInstructions(db));
  assert.equal(policy.guidance.length, 1);
  assert.equal(policy.flags[0].code, 'unsupported_standing_instruction');
  assert.equal(policy.flags[0].severity, 'block');
  assert.deepEqual(policy.applied, []);
  await assert.rejects(saveStandingInstruction(db, { ...input, actions: [] }, actor), /executable actions/);
});

test('unsupported guidance is scoped and a versioned executable replacement or disable releases the hold', async () => {
  const db = memorySaveDb();
  const guidance = { ...input, mode: 'guidance', actions: [] };
  await saveStandingInstruction(db, guidance, actor);
  let rules = await listStandingInstructions(db);
  assert.deepEqual(applyStandingInstructions({ ...source, partyName: 'Other customer' }, [payload], rules).flags, []);
  assert.deepEqual(applyStandingInstructions({ ...source, companyKey: 'other' }, [payload], rules).flags, []);
  await saveStandingInstruction(db, { ...input, version: 1 }, actor);
  rules = await listStandingInstructions(db);
  assert.deepEqual(applyStandingInstructions({ ...source, poNumber: 'PO1' }, [payload], rules).flags, []);
  await saveStandingInstruction(db, { ...guidance, version: 2, active: false }, actor);
  assert.deepEqual(applyStandingInstructions(source, [payload], await listStandingInstructions(db)).flags, []);
});

test('field omissions run before requirements regardless of rule order and never alter source or quantities', async () => {
  const db = memorySaveDb();
  await saveStandingInstruction(db, { ...input, ruleId: 'omit-po', conditions: [], actions: [{ kind: 'omit_fields', fields: ['poNo'] }] }, actor);
  await saveStandingInstruction(db, { ...input, ruleId: 'require-po', conditions: [],
    actions: [{ kind: 'require_fields', target: 'payload', fields: ['poNo'], message: 'Conflicting PO rules need review.' }] }, actor);
  const rules = await listStandingInstructions(db);
  const original = { ...payload, poNo: 'PO1' };
  for (const ordering of [rules, [...rules].reverse()]) {
    const policy = applyStandingInstructions(source, [original], ordering);
    assert.equal(policy.payloads[0].poNo, undefined);
    assert.equal(policy.payloads[0].dispatchQty, '10');
    assert.equal(policy.flags.length, 1);
    assert.equal(policy.applied.length, 2);
  }
  assert.equal(original.poNo, 'PO1');
});

test('company scopes, global rules, any-match and numerical conditions are deterministic', async () => {
  const db = memorySaveDb();
  await saveStandingInstruction(db, { ...input, companyKey: '*', ruleId: 'large-quantities', match: 'any',
    conditions: [{ field: 'quantity', operator: 'gt', value: 100 }, { target: 'payload', field: 'dispatchType', operator: 'in', value: ['Material Return'] }],
    actions: [{ kind: 'hold', message: 'Review large quantities or returns.' }] }, actor);
  const rules = await listStandingInstructions(db, { companyKey: 'another-company' });
  assert.equal(rules.length, 1);
  assert.equal(applyStandingInstructions({ ...source, quantity: 101 }, [payload], rules).flags.length, 1);
  assert.equal(applyStandingInstructions(source, [{ ...payload, dispatchType: 'Material Return' }], rules).flags.length, 1);
  assert.equal(applyStandingInstructions(source, [payload], rules).flags.length, 0);
  await saveStandingInstruction(db, input, actor);
  assert.equal((await listStandingInstructions(db, { companyKey: 'another-company' })).length, 1);
});

test('rules cannot inject executable code, remove identities or invent invoice amounts', async () => {
  for (const action of [{ kind: 'omit_fields', fields: ['dispatchQty'] }, { kind: 'set_fields', rate: 20 },
    { kind: 'eval', script: 'process.env' }]) {
    await assert.rejects(saveStandingInstruction(memorySaveDb(), { ...input, actions: [action] }, actor));
  }
  await assert.rejects(saveStandingInstruction(memorySaveDb(), { ...input, ruleId: 'system.invoice-values-only' }, actor), /Built-in/);
  await assert.rejects(saveStandingInstruction(memorySaveDb(), input, { type: 'system' }), /authenticated/);
  await assert.rejects(saveStandingInstruction(memorySaveDb(), { ...input, conditions: [{ field: 'quantity', operator: 'gt' }] }, actor), /value|number/);
});
