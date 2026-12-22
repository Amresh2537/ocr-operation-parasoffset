import { createHash } from 'node:crypto';
import { ObjectId } from 'mongodb';
import { dispatchSourceReferences } from '../../bridge/dispatch-references.mjs';
import { normalizeStoredDispatchLine } from './dispatch-source-refresh.mjs';
import { expandDispatchSources } from './dispatch-source-compression.mjs';
import { requestDispatchPolicyRecheck } from './dispatch-policy-recheck.mjs';

const collection = 'dispatch_learning_rules';
const normalize = value => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const sourceText = source => [source.itemName, source.description, source.source?.description,
  source.source?.stockItemName, source.source?.narration, source.source?.orderTerms].filter(Boolean).join('\n');
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const productMatches = (source, phrase) => [source.itemName, ...String(source.description || '').split(/\r?\n/),
  ...String(source.source?.description || '').split(/\r?\n/)].some(title => normalize(title) === normalize(phrase));
const jobsAfterLabel = (source, label) => [...sourceText(source).matchAll(new RegExp(`(?:^|[^\\p{L}\\p{N}])${escape(label).replace(/\s+/g, '\\s+')}\\s*[:#=-]?\\s*(0*[1-9][0-9]*)(?![\\p{L}\\p{N}/.-])`, 'giu'))]
  .map(match => Number(match[1])).filter(Number.isSafeInteger);
const scope = source => ({ companyKey: String(source.companyKey || '').trim(), buyerKey: normalize(source.partyName) });
const hasJob = source => Boolean(String(source.jobCardNo || source.jobReference || '').trim());
export const dispatchLearningSource = row => dispatchSourceReferences(normalizeStoredDispatchLine(expandDispatchSources(row)));
export const dispatchLearningRuleView = rule => Object.fromEntries(['_id', 'companyKey', 'buyer', 'kind', 'sourceText', 'targetItemName', 'mode', 'active', 'version', 'note', 'exampleId', 'createdAt', 'updatedAt'].filter(key => rule[key] !== undefined).map(key => [key === '_id' ? 'id' : key, rule[key]]));

export async function listDispatchLearningRules(db, { companyKey, buyer, includeInactive = false } = {}) {
  const filter = { ...(companyKey ? { companyKey } : {}), ...(buyer ? { buyerKey: normalize(buyer) } : {}), ...(!includeInactive ? { active: true } : {}) };
  return db.collection(collection).find(filter, { maxTimeMS: 5000 }).sort({ updatedAt: -1 }).limit(200).toArray();
}

export function matchDispatchLearning(source, rules) {
  const scoped = scope(source);
  const empty = { source, applied: [], conflict: false, reviewRequired: false };
  // Explicit source references and reviewer assignments remain authoritative.
  if (!scoped.companyKey || !scoped.buyerKey || hasJob(source) || source.orderId || source.serialReference) return empty;
  const matches = rules.filter(rule => rule.active && rule.companyKey === scoped.companyKey && rule.buyerKey === scoped.buyerKey
    && (rule.kind === 'product_alias' ? productMatches(source, rule.sourceText) : rule.kind === 'job_label' && jobsAfterLabel(source, rule.sourceText).length));
  const jobs = [...new Set(matches.filter(rule => rule.kind === 'job_label').flatMap(rule => jobsAfterLabel(source, rule.sourceText)))];
  const products = [...new Set(matches.filter(rule => rule.kind === 'product_alias').map(rule => normalize(rule.targetItemName)))];
  const conflict = jobs.length > 1 || products.length > 1;
  const applied = matches.map(rule => ({ id: rule._id, version: rule.version, kind: rule.kind, mode: rule.mode, sourceText: rule.sourceText, targetItemName: rule.targetItemName }));
  return { source: conflict ? source : { ...source, ...(jobs.length ? { jobCardNo: jobs[0] } : {}),
    ...(products.length ? { learnedProductName: matches.find(rule => rule.kind === 'product_alias').targetItemName } : {}) },
    applied, conflict, reviewRequired: matches.some(rule => rule.mode !== 'automatic') };
}

export async function applyDispatchLearning(db, source) {
  if (!scope(source).companyKey || !scope(source).buyerKey || hasJob(source) || source.orderId || source.serialReference) return matchDispatchLearning(source, []);
  const rules = await db.collection(collection).find({ ...scope(source), active: true }, { maxTimeMS: 5000 }).limit(201).toArray();
  if (rules.length > 200) throw fail('Too many learning rules for this buyer. Disable unused rules before rechecking.', 409);
  return matchDispatchLearning(source, rules);
}

export async function dispatchLearningExample(db, id, version) {
  if (!ObjectId.isValid(id)) throw fail('Invalid example entry ID.');
  const row = await db.collection('dispatch_lines').findOne({ _id: new ObjectId(id) }, { maxTimeMS: 5000 });
  if (!row) throw fail('Example entry not found.', 404);
  if (version !== undefined && Number(row.version || 0) !== version) throw fail('Example changed. Read its latest version before teaching a rule.', 409);
  return { row, source: dispatchLearningSource(row) };
}

export async function teachDispatchLearningRule(db, input, actor, listOrders) {
  const { row, source } = await dispatchLearningExample(db, input.id, input.version);
  const scoped = scope(source);
  if (!scoped.companyKey || !scoped.buyerKey) throw fail('The example needs a company and invoice buyer.');
  if (!['product_alias', 'job_label'].includes(input.kind) || !['review', 'automatic'].includes(input.mode)) throw fail('Unsupported learning rule type or mode.');
  const phrase = String(input.sourceText || '').trim();
  if (phrase.length < 2 || phrase.length > 200 || !String(input.note || '').trim()) throw fail('Supply a source phrase and your explanation.');
  const genericWords = new Set(['printed', 'box', 'boxes', 'sheet', 'sheets', 'book', 'books', 'card', 'cards', 'shade', 'material', 'label', 'labels', 'tag', 'tags']);
  if (input.kind === 'product_alias' && (normalize(phrase).split(' ').length < 2 || !normalize(phrase).split(' ').some(word => /\p{L}/u.test(word) && !genericWords.has(word)))) throw fail('Use a specific product phrase with at least two words, including a product or brand name.');
  const confirmedPayload = ['READY_TO_POST', 'POSTED', 'ALREADY_RECORDED'].includes(row.processingState) && row.proposedPayloads?.length === 1 ? row.proposedPayloads[0] : null;
  const job = row.overrides?.values?.jobCardNo || row.automaticMatch?.jobCardNo || row.existingDispatch?.jobCardNo || source.jobCardNo || source.jobReference || confirmedPayload?.jobCardNo;
  if (!/^\d+$/.test(String(job || '')) || Number(job) <= 0) throw fail('Confirm the example JC in ERP before teaching this rule.');
  const orderId = row.overrides?.values?.orderId || row.automaticMatch?.orderId || row.existingDispatch?.dispatchOrderId || confirmedPayload?.dispatchOrderId;
  if (!orderId) throw fail('Save a confirmed ERP order on the example before teaching this rule.');
  const orders = await listOrders({ jobCardNo: String(job) });
  const order = orders.find(order => String(order.id) === String(orderId) && Number(order.jobCardNo) === Number(job));
  if (!order?.itemName) throw fail('The confirmed order could not be verified in live ERP.');
  if (input.kind === 'product_alias' && !productMatches(source, phrase)) throw fail('The phrase must match a complete original example item or description line.');
  if (input.kind === 'job_label') {
    const jobs = [...new Set(jobsAfterLabel(source, phrase))];
    if (jobs.length !== 1 || jobs[0] !== Number(job)) throw fail('This label must identify exactly the confirmed JC in the example.');
  }
  // Do not activate a rule using a source or correction changed during ERP I/O.
  await dispatchLearningExample(db, input.id, input.version);
  const targetItemName = input.kind === 'product_alias' ? String(order.itemName).trim() : undefined;
  const _id = createHash('sha256').update(JSON.stringify([scoped.companyKey, scoped.buyerKey, input.kind, normalize(phrase)])).digest('hex');
  const now = new Date();
  const rule = { _id, ...scoped, buyer: row.partyName, kind: input.kind, sourceText: phrase, ...(targetItemName ? { targetItemName } : {}),
    mode: input.mode, active: true, version: 1, note: input.note.trim(), exampleId: input.id, exampleVersion: input.version,
    createdBy: actor, createdAt: now, updatedAt: now };
  try { await db.collection(collection).insertOne(rule); }
  catch (error) {
    if (error.code !== 11000) throw error;
    const existing = await db.collection(collection).findOne({ _id });
    if (existing?.targetItemName !== targetItemName || existing?.mode !== input.mode || !existing?.active) {
      if (input.ruleVersion !== existing?.version) throw fail('A different or inactive rule exists. Read its latest version and pass ruleVersion to replace it.', 409);
      const replacement = { ...rule };
      for (const key of ['_id', 'createdBy', 'createdAt']) delete replacement[key];
      const changed = await db.collection(collection).updateOne({ _id, version: input.ruleVersion }, { $set: { ...replacement, version: input.ruleVersion + 1, updatedBy: actor } });
      if (!changed.modifiedCount) throw fail('Rule changed concurrently. Read its latest version.', 409);
      await requestDispatchPolicyRecheck(db, { companyKey: scoped.companyKey, partyName: row.partyName });
      return dispatchLearningRuleView(await db.collection(collection).findOne({ _id }));
    }
    return dispatchLearningRuleView(existing);
  }
  await requestDispatchPolicyRecheck(db, { companyKey: scoped.companyKey, partyName: row.partyName });
  return dispatchLearningRuleView(rule);
}

export async function setDispatchLearningRule(db, { ruleId, version, active, mode }, actor) {
  const result = await db.collection(collection).updateOne({ _id: ruleId, version }, { $set: { active, ...(mode ? { mode } : {}), updatedBy: actor, updatedAt: new Date(), version: version + 1 } });
  if (!result.modifiedCount) throw fail('Rule not found or changed. Read its latest version before updating.', 409);
  const saved = await db.collection(collection).findOne({ _id: ruleId });
  await requestDispatchPolicyRecheck(db, { companyKey: saved.companyKey, partyName: saved.buyer });
  return dispatchLearningRuleView(saved);
}

export async function assertDispatchLearningCurrent(db, lines) {
  const applied = lines.flatMap(row => row.appliedLearningRules || []);
  if (!applied.length) return;
  const rules = await db.collection(collection).find({ _id: { $in: [...new Set(applied.map(rule => rule.id))] }, active: true }, { maxTimeMS: 5000 }).toArray();
  for (const row of lines) {
    const scoped = scope(row);
    for (const reference of row.appliedLearningRules || []) {
      if (!rules.some(rule => rule._id === reference.id && rule.version === reference.version && rule.mode === 'automatic'
        && rule.companyKey === scoped.companyKey && rule.buyerKey === scoped.buyerKey)) {
        throw fail('A matching learning rule changed or was disabled. Recheck this entry before posting.', 409);
      }
    }
  }
}
