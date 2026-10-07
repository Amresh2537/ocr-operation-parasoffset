const noise = new Set(['job','name','item','reference','component','box','game','book','top','bottom','and','the','sheets','sheet','die','cutting']);
const tokens = value => [...new Set(String(value || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').split(' ').filter(token => token.length > 1 && !noise.has(token)))];
export function rankOperationItems(operations, source) {
  const targets = operations.map(operation => new Set(tokens([operation.jobName, operation.component, operation.itemName, operation.reference].filter(Boolean).join(' '))));
  const counts = new Map();
  for (const target of targets) for (const token of target) counts.set(token, (counts.get(token) || 0) + 1);
  const discriminators = new Set([...counts].filter(([,count]) => count < operations.length).map(([token]) => token));
  const facts = [source.jobName,source.jobNameSearch,source.reference,source.itemName,source.productName].map(tokens);
  // Ignore common party/header words. Distinct item words decide ties, never machine.
  const signals = [...new Set(facts.flat().filter(token => discriminators.has(token)))];
  const scores = targets.map(target => signals.length ? signals.filter(token => target.has(token)).length / signals.length : 0);
  const ordered = [...scores].sort((a,b)=>b-a);
  const clear = Boolean(signals.length && ordered[0] >= .8 && ordered[0] - (ordered[1] || 0) >= .2);
  return { scores, clear, reason: clear ? 'PDF item/name/reference matches one ERP component' : signals.length ? 'PDF item/name/reference matches multiple ERP components; reviewer must choose' : 'PDF item/name/reference does not distinguish ERP components; reviewer must choose' };
}
