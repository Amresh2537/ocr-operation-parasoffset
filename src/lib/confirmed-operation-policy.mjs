// Client confirmed 2026-10-04. These families are distinct even on one machine.
const compact = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g, '');
export function confirmedUvTarget(value) {
  const text = compact(value);
  if (['scodix', 'scodixuv', 'scodexuv'].includes(text)) return 'SCODIX';
  if (['spotuv', 'spotultraviolet'].includes(text)) return 'SPOT UV';
  return null;
}
export function conflictingOperationAlias(source, target) {
  const required = confirmedUvTarget(source);
  return Boolean(required && (confirmedUvTarget(target) || String(target || '').trim().toUpperCase()) !== required);
}
export function safeOperationAliasLines(aliases) {
  return String(aliases || '').split(/\r?\n/).filter(line => {
    const pair = line.split(/\s*(?:=>|=)\s*/);
    return pair.length !== 2 || (!conflictingOperationAlias(pair[0], pair[1]) && !conflictingOperationAlias(pair[1], pair[0]));
  }).join('\n');
}
