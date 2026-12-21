import { createHash } from 'node:crypto';
import { z } from 'zod';
import { requestDispatchPolicyRecheck } from './dispatch-policy-recheck.mjs';
import { applyDispatchValuePolicy, dispatchValueFields } from './dispatch-value-policy.mjs';

const fail = message => Object.assign(Error(message), { status: 409, code: 'STANDING_INSTRUCTION_BLOCKED' });
export const backendSupportRequiredMessage = 'First add support for this instruction to the existing backend rule system, then save an enforced rule, preview and recheck before processing. Guidance alone cannot authorize processing.';
export function dispatchRuleCapabilities() {
  return { standingInstructionActions: ['omit_fields', 'require_fields', 'hold', 'non_job_dispatch'],
    dedicatedRuleTools: { quantityTolerance: 'dispatch_set_posting_rule', parsingLearning: 'dispatch_teach_learning_rule' },
    unsupported: { saveAs: 'guidance', processingBlocked: true, nextAction: backendSupportRequiredMessage },
    safeguards: ['No arbitrary code execution', 'No fabricated billing or identity', 'Duplicate, buyer and linked-DN checks remain required'] };
}
const scalar = z.union([z.string().max(1000), z.number().finite(), z.boolean(), z.null()]);
export const instructionFields = ['companyKey', 'voucherNumber', 'voucherTypeName', 'voucherDate', 'partyName', 'itemName',
  'description', 'quantity', 'unit', 'rate', 'amount', 'jobReference', 'serialReference', 'lotReference', 'poNumber',
  'challanNo', 'linkedDnNos', 'dispatchType', 'invoiceNo', 'dnNo', 'poNo', 'itemCode', 'dispatchQty', 'effectiveQty',
  'jobCardNo', 'isBillable', 'remarks', ...dispatchValueFields];
const field = z.enum([...new Set(instructionFields)]);
const condition = z.object({ target: z.enum(['source', 'payload']).default('source'), field,
  operator: z.enum(['equals', 'not_equals', 'contains', 'starts_with', 'in', 'not_in', 'gt', 'gte', 'lt', 'lte', 'present', 'absent']),
  value: z.union([scalar, z.array(scalar).min(1).max(50)]).optional(),
}).strict().superRefine((value, context) => {
  if (!['present', 'absent'].includes(value.operator) && value.value === undefined)
    context.addIssue({ code: 'custom', message: 'This comparison needs a value.' });
  if (['in', 'not_in'].includes(value.operator) && !Array.isArray(value.value))
    context.addIssue({ code: 'custom', message: 'Membership needs a list of values.' });
  if (['gt', 'gte', 'lt', 'lte'].includes(value.operator) && typeof value.value !== 'number')
    context.addIssue({ code: 'custom', message: 'Numeric comparisons need a number.' });
});
// Rules may withhold optional values or add holds, never invent billing or identity.
const optionalFields = [...dispatchValueFields, 'poNo', 'itemCode', 'unit', 'remarks'];
const action = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('omit_fields'), fields: z.array(z.enum(optionalFields)).min(1).max(30) }).strict(),
  z.object({ kind: z.literal('require_fields'), target: z.enum(['source', 'payload']).default('source'), fields: z.array(field).min(1).max(30), message: z.string().trim().min(1).max(500) }).strict(),
  z.object({ kind: z.literal('hold'), message: z.string().trim().min(1).max(500) }).strict(),
  z.object({ kind: z.literal('non_job_dispatch'), partyName: z.string().trim().min(1).max(300),
    itemName: z.string().trim().min(1).max(300) }).strict(),
]);
export const standingInstructionInput = {
  companyKey: z.string().trim().min(1).max(200), ruleId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,99}$/),
  version: z.number().int().nonnegative(), instruction: z.string().trim().min(1).max(4000),
  mode: z.enum(['enforced', 'guidance']), active: z.boolean(),
  match: z.enum(['all', 'any']).default('all'), conditions: z.array(condition).max(30).default([]),
  actions: z.array(action).max(20).default([]), note: z.string().trim().min(1).max(1000),
};
const inputSchema = z.object(standingInstructionInput).strict().superRefine((input, context) => {
  if (input.mode === 'enforced' && !input.actions.length) context.addIssue({ code: 'custom', message: `An enforced instruction needs supported executable actions. ${backendSupportRequiredMessage}` });
  if (input.mode === 'guidance' && input.actions.length) context.addIssue({ code: 'custom', message: 'Guidance has no backend actions; use enforced mode to execute actions.' });
  if (input.match === 'any' && !input.conditions.length) context.addIssue({ code: 'custom', message: 'Any-match needs at least one condition.' });
  if (input.actions.some(action => action.kind === 'non_job_dispatch') && input.companyKey === '*')
    context.addIssue({ code: 'custom', message: 'Non-job dispatch requires an exact company, client and item; it cannot be global.' });
  if (input.actions.some(action => action.kind === 'non_job_dispatch') && input.conditions.some(condition => condition.target === 'payload'))
    context.addIssue({ code: 'custom', message: 'Non-job dispatch selection uses source conditions; payload requirements must be separate actions.' });
});
export const invoiceValuesInstruction = { ruleId: 'system.invoice-values-only', version: 1, companyKey: '*', active: true,
  mode: 'enforced', builtIn: true, instruction: 'Delivery notes/challans without an invoice carry physical quantities only. Do not send rate, amount, job value, taxable value or taxes from a DN or job card. Invoice values are attached only from a verified invoice, without another physical dispatch.' };

export async function listStandingInstructions(db, { companyKey, includeInactive = false } = {}) {
  const rows = await db.collection('dispatch_standing_instructions').find({ ...(companyKey ? { companyKey: { $in: [companyKey, '*'] } } : {}),
    ...(!includeInactive ? { active: true } : {}) }, { maxTimeMS: 8000 }).limit(201).toArray();
  if (rows.length > 200) throw fail('Standing instruction limit exceeded; review company rules before posting.');
  return rows.filter(row => (includeInactive || row.active === true) && (!companyKey || [companyKey, '*'].includes(row.companyKey)))
    .sort((a, b) => String(a._id).localeCompare(String(b._id)));
}

export function standingInstructionView(rule) {
  const { ruleId, companyKey, version, instruction, active, mode, match, conditions, actions, builtIn } = rule;
  return { ruleId, companyKey, version, instruction, active, mode, match, conditions, actions, ...(builtIn ? { builtIn } : {}),
    execution: mode === 'guidance' ? 'assistant_guidance_only' : 'backend_enforced',
    requiresBackendSupport: mode === 'guidance', processingBlocked: Boolean(active && mode === 'guidance'),
    ...(mode === 'guidance' ? { nextAction: backendSupportRequiredMessage } : {}) };
}

export async function saveStandingInstruction(db, raw, actor) {
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success) throw fail(parsed.error.issues.map(issue => issue.message).join(' '));
  if (!actor?.userId || !['user', 'mcp'].includes(actor.type)) throw fail('An authenticated user instruction is required.');
  const input = parsed.data;
  if (input.ruleId.startsWith('system.')) throw fail('Built-in document and posting safeguards cannot be changed by a standing instruction.');
  const _id = createHash('sha256').update(JSON.stringify([input.companyKey, input.ruleId])).digest('hex');
  const collection = db.collection('dispatch_standing_instructions');
  const before = await collection.findOne({ _id });
  if (Number(before?.version || 0) !== input.version) throw fail('Standing instruction changed. Read its latest version before saving.');
  if (!before && await collection.countDocuments({ companyKey: input.companyKey }) >= 200) throw fail('This company already has 200 standing instructions.');
  const { note, ...definition } = input;
  const next = { ...definition, version: input.version + 1, updatedAt: new Date(), updatedBy: actor };
  const event = { version: next.version, at: next.updatedAt, actor, note, before: before ? standingInstructionView(before) : null,
    after: standingInstructionView(next) };
  if (before) {
    const updated = await collection.updateOne({ _id, version: input.version }, { $set: next, $push: { history: event } });
    if (updated.matchedCount !== 1) throw fail('Standing instruction changed. Read its latest version before saving.');
  } else {
    try { await collection.insertOne({ _id, ...next, history: [event] }); }
    catch (error) { if (error.code === 11000) throw fail('Standing instruction changed. Read its latest version before saving.'); throw error; }
  }
  await requestDispatchPolicyRecheck(db, { companyKey: input.companyKey });
  return standingInstructionView(next);
}

const present = value => value != null && String(value).trim() !== '';
const comparable = value => typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase() : value;
function matchesCondition(condition, source, payload) {
  const actual = (condition.target === 'payload' ? payload : source)[condition.field];
  const expected = condition.value;
  const equal = (a, b) => comparable(a) === comparable(b);
  switch (condition.operator) {
    case 'present': return present(actual);
    case 'absent': return !present(actual);
    case 'equals': return equal(actual, expected);
    case 'not_equals': return !equal(actual, expected);
    case 'in': return expected.some(value => equal(actual, value));
    case 'not_in': return !expected.some(value => equal(actual, value));
    case 'contains': return present(actual) && String(comparable(actual)).includes(String(comparable(expected)));
    case 'starts_with': return present(actual) && String(comparable(actual)).startsWith(String(comparable(expected)));
    default: {
      if (!present(actual) || !Number.isFinite(Number(actual))) return false;
      return ({ gt: () => Number(actual) > expected, gte: () => Number(actual) >= expected,
        lt: () => Number(actual) < expected, lte: () => Number(actual) <= expected })[condition.operator]();
    }
  }
}

export function standingInstructionMatches(rule, source, payload = {}) {
  return rule.active && [source.companyKey, '*'].includes(rule.companyKey)
    && (rule.match === 'any' ? rule.conditions.some(condition => matchesCondition(condition, source, payload))
      : rule.conditions.every(condition => matchesCondition(condition, source, payload)));
}

export function applyStandingInstructions(source, payloads, rules) {
  const flags = [], applied = new Map(), guidance = new Map();
  const addFlag = (rule, message) => flags.push({ code: 'standing_instruction_hold', severity: 'block', reason: `${rule.ruleId}: ${message}` });
  const holdGuidance = rule => {
    const key = `${rule.companyKey}:${rule.ruleId}`;
    if (guidance.has(key)) return;
    guidance.set(key, standingInstructionView(rule));
    flags.push({ code: 'unsupported_standing_instruction', severity: 'block', reason: `${rule.ruleId}: ${backendSupportRequiredMessage}` });
  };
  // Show source-scoped support requirements even before ERP matching produces
  // a payload. Payload-dependent conditions are checked against real payloads.
  for (const rule of rules) if (rule.mode === 'guidance' && rule.conditions.every(condition => condition.target !== 'payload')
    && standingInstructionMatches(rule, source)) holdGuidance(rule);
  const next = payloads.map(original => {
    const payload = applyDispatchValuePolicy(original);
    const matching = rules.filter(rule => standingInstructionMatches(rule, source, original));
    for (const rule of matching) {
      const key = `${rule.companyKey}:${rule.ruleId}`;
      if (rule.mode === 'guidance') {
        holdGuidance(rule);
        continue;
      }
      applied.set(key, { ruleId: rule.ruleId, version: rule.version, companyKey: rule.companyKey });
      for (const action of rule.actions) if (action.kind === 'omit_fields') for (const field of action.fields) delete payload[field];
    }
    // Requirements inspect the final payload after every omission, independent of rule order.
    for (const rule of matching.filter(rule => rule.mode === 'enforced')) for (const action of rule.actions) {
      if (action.kind === 'hold') addFlag(rule, action.message);
      if (action.kind === 'require_fields' && action.fields.some(field => !present((action.target === 'payload' ? payload : source)[field]))) addFlag(rule, action.message);
    }
    return payload;
  });
  return { payloads: next, flags: [...new Map(flags.map(flag => [flag.reason, flag])).values()], applied: [...applied.values()], guidance: [...guidance.values()] };
}
