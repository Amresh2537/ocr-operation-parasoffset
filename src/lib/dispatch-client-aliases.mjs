import { AsyncLocalStorage } from 'node:async_hooks';
import { configureDispatchPartyAliasLookup, staticDispatchPartyKey } from './dispatch-party-name.mjs';

const context = new AsyncLocalStorage();
configureDispatchPartyAliasLookup(key => context.getStore()?.keys?.has(key) ? context.getStore().canonical : key);

// No fuzzy spelling, suffix stripping, transitive groups or persistent grants.
// Only a successful ERP response can supply aliases for this operation.
export function parseClientAliases(body) {
  // Current ERP returns canonicalClientName + aliasNames and may also include
  // full client objects in aliases. Legacy responses expose only string names.
  const current = !Array.isArray(body) && Array.isArray(body?.aliasNames);
  const names = Array.isArray(body) ? body : current ? body.aliasNames : body?.aliases;
  if (!Array.isArray(names) || names.length > 200
    || names.some(name => typeof name !== 'string' || !name.trim() || name.length > 500))
    throw Object.assign(Error('ERP returned an invalid client aliases response.'), { code: 'ERP_CLIENT_ALIASES_INVALID' });
  const canonical = body?.canonicalClientName;
  if (canonical !== undefined && (typeof canonical !== 'string' || !canonical.trim() || canonical.length > 500))
    throw Object.assign(Error('ERP returned an invalid canonical client name.'), { code: 'ERP_CLIENT_ALIASES_INVALID' });
  return [...new Set([...(canonical ? [canonical] : []), ...names].map(name => name.trim()))];
}

export function clientAliasEvidence() { return context.getStore()?.evidence || null; }

export async function withClientAliases(name, load, work, { fresh = false } = {}) {
  const query = String(name || '').trim();
  const key = staticDispatchPartyKey(query);
  if (!key) return work();
  const existing = context.getStore();
  // An unavailable lookup contains only the source name, not verified aliases.
  // Let candidate lookup retry it instead of reusing that failed result.
  if (!fresh && existing?.keys.has(key) && existing.evidence.status === 'verified') return work();
  let names = [], error;
  try { names = parseClientAliases(await load(query)); }
  catch (failure) { error = failure?.code || 'ERP_CLIENT_ALIASES_UNAVAILABLE'; }
  const keys = new Set([key, ...names.map(staticDispatchPartyKey).filter(Boolean)]);
  const evidence = { query, aliases: names, checkedAt: new Date(), status: error ? 'unavailable' : 'verified', ...(error ? { error } : {}) };
  const state = { keys, canonical: [...keys].sort()[0], evidence };
  // Evaluation resumes in the parent context after candidate lookup. Carry a
  // successful recovery back to that same buyer's operation so readiness and
  // its saved evidence use the aliases that the lookup just verified. Fresh
  // write-time checks and unrelated buyers always retain their own context.
  if (!fresh && !error && existing?.keys.has(key) && existing.evidence.status === 'unavailable')
    Object.assign(existing, state);
  return context.run(state, work);
}
