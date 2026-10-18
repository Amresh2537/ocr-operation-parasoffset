import { erpGroupKey } from './erp-groups.mjs';
import { uniqueJobCards, candidateMatch, hasJobNumber, matchesJobNumber, scopeCardOperations } from './job-card-match.mjs';
import { mapCandidates } from './erp-mapping';
import { rejectionReason } from './erp-rejection.mjs';
const clipped = (value, max = 300) => String(value || '').slice(0, max);
export async function loadGroupAiContext({ db, key, read, model }) {
  const rows = (await db.collection('entries').find({}).toArray()).filter(row => erpGroupKey(row) === key && !['REJECTED', 'CANCELLED', 'IGNORED', 'SUPERSEDED'].includes(row.status));
  const terms = [...new Set(rows.flatMap(row => [row.jobNumber, row.jobCardNumber || row.autoReadiness?.suggestedJobCardNumber, row.jobNameSearch || row.jobName || row.clientName]).filter(Boolean).map(term => clipped(term, 100)))].slice(0, 6);
  const [searches, machineResult, rules] = await Promise.all([Promise.all(terms.map(term => read(`/api/job-cards?search=${encodeURIComponent(term)}`))), read('/api/schedule/machines'), db.collection('learned_rules').find({ active: true }).toArray()]);
  if (machineResult.code !== 200 || !Array.isArray(machineResult.body) || searches.some(result => result.code !== 200 || !Array.isArray(result.body))) throw new Error('ERP candidates unavailable');
  let allCards = uniqueJobCards(searches.flatMap(result => result.body));
  if (rows.some(row => hasJobNumber(row) && !allCards.some(card => matchesJobNumber(card, row)))) {
    const inventory = await read('/api/job-cards');
    if (inventory.code !== 200 || !Array.isArray(inventory.body)) throw new Error('ERP Job No. inventory unavailable');
    allCards = uniqueJobCards([...allCards.map(card => card.raw), ...inventory.body]);
  }
  const cards = allCards.map(card => ({ ...card, idMatch: rows.some(row => matchesJobNumber(card, row)), score: Math.max(0, ...rows.map(row => candidateMatch(card, row).score)), pinned: rows.some(row => card.cardKey === (row.jobCardKey || row.autoReadiness?.suggestedJobCardKey)) })).sort((left, right) => Number(right.idMatch) - Number(left.idMatch) || Number(right.pinned) - Number(left.pinned) || right.score - left.score).slice(0, 20);
  const operationCards = cards.filter(card => !card.closed).slice(0, 3);
  const uniqueNumbers = [...new Set(operationCards.map(card => card.jobCardNumber))];
  const results = await Promise.all(uniqueNumbers.map(jc => read(`/api/schedule/operations?status=all&jobCardNumber=${jc}`)));
  if (results.some(result => result.code !== 200 || !Array.isArray(result.body))) throw new Error('ERP operations unavailable');
  const mapped = mapCandidates([], machineResult.body);
  const machines = mapped.machines;
  const operations = operationCards.flatMap(card => mapCandidates(scopeCardOperations(results[uniqueNumbers.indexOf(card.jobCardNumber)].body, card, allCards.filter(item => item.jobCardNumber === card.jobCardNumber)), machineResult.body).operations.map(op => ({ cardKey: card.cardKey, jobCardNumber: card.jobCardNumber, operationId: Number(op.operationId), operationName: op.operationName, component: clipped(op.component), itemName: clipped(op.itemName), reference: clipped(op.reference), jobName: clipped(op.jobName), machineName: op.machineName, status: results[uniqueNumbers.indexOf(card.jobCardNumber)].body.find(raw => Number(raw.operationKey) === Number(op.operationId))?.status || 'unknown', pendingQty: op.pendingQty }))).slice(0, 80);
  const parties = [...new Set(cards.map(card => card.clientName).filter(Boolean))];
  const input = {
    source: 'Existing stored JSON/transcribed PDF rows only. No extraction or PDF files.',
    rows: rows.slice(0, 100).map(row => ({ jobNumber: row.jobNumber || null, jobName: clipped(row.originalSource?.jobName || row.jobName), clientName: clipped(row.originalSource?.clientName || row.sourceParty || row.clientName), quantity: row.quantity ?? null, workDate: clipped(row.workDate, 20), shift: clipped(row.shift, 10), status: row.status, reference: clipped(row.reference), processType: clipped(row.processType, 100), sourceMachineName: clipped(row.sourceMachineName, 100), hints: clipped([row.rawHeaderText, row.originalSource?.rawText || row.rawText].filter(Boolean).join(' | '), 600), issueCodes: [...new Set([...(row.groupReviewHolds || []).map(hold => hold.code), row.submissionError?.reasonCode, row.duplicateBlockedReason ? 'duplicate' : null].filter(Boolean))], rejection: row.submissionError ? rejectionReason(row.submissionError.reasonCode, row.submissionError.validatorReason).message : null })),
    cards: cards.map(card => ({ cardKey: card.cardKey, jobCardNumber: card.jobCardNumber, jobNumber: card.jobNumber, jobName: clipped(card.jobName), clientName: clipped(card.clientName), financialYear: card.financialYear, references: card.references.map(item => clipped(item, 100)).slice(0, 5), closed: card.closed })),
    operations, machines: machines.map(machine => ({ id: machine.id, name: machine.name })).slice(0, 100), parties,
  };
  return { rows, cards, operations, machines, parties, rules, input, model };
}
