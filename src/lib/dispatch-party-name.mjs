// Expand only the parenthesized legal abbreviation; an ordinary P initial
// remains part of the buyer's identity. Keep brand and location words.
import { DISPATCH_PARTY_ALIASES, DISPATCH_PARTY_ALIAS_LOOKUP_NAMES } from '../config/dispatch-party-aliases.mjs';

// Server code supplies an AsyncLocalStorage lookup. Browser consumers retain
// the deterministic spelling normalization and never load Node-only modules.
let runtimeAliasLookup;
export function configureDispatchPartyAliasLookup(lookup) { runtimeAliasLookup = lookup; }

function normalizedPartyLabel(value) {
  return String(value || '').toLowerCase()
    .replace(/\(\s*p\s*\)(?=\s*(?:ltd\b|limited\b))/g, ' private ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\b(private|pvt|limited|ltd)\b/g, '')
    .replace(/\s+/g, ' ').trim();
}

export function approvedDispatchPartyLookupName(value) {
  const normalized = normalizedPartyLabel(value);
  return Object.hasOwn(DISPATCH_PARTY_ALIAS_LOOKUP_NAMES, normalized) ? DISPATCH_PARTY_ALIAS_LOOKUP_NAMES[normalized] : null;
}

export function staticDispatchPartyKey(value) {
  const normalized = normalizedPartyLabel(value);
  return Object.hasOwn(DISPATCH_PARTY_ALIASES, normalized) ? DISPATCH_PARTY_ALIASES[normalized] : normalized;
}

export function dispatchPartyKey(value) {
  const key = staticDispatchPartyKey(value);
  return runtimeAliasLookup?.(key) || key;
}

// Display-only matching from server-provided evidence. Posting always performs
// a fresh authenticated lookup rather than trusting this saved snapshot.
export function dispatchPartyMatchesEvidence(left, right, evidence) {
  const a = staticDispatchPartyKey(left), b = staticDispatchPartyKey(right);
  if (!a || !b) return false;
  if (a === b) return true;
  if (evidence?.status !== 'verified' || !Array.isArray(evidence.aliases)) return false;
  const keys = new Set([evidence.query, ...evidence.aliases].map(staticDispatchPartyKey).filter(Boolean));
  return keys.has(a) && keys.has(b);
}
