// Expand only the parenthesized legal abbreviation; an ordinary P initial
// remains part of the buyer's identity. Keep brand and location words.
import { DISPATCH_PARTY_ALIASES } from '../config/dispatch-party-aliases.mjs';

export function dispatchPartyKey(value) {
  const normalized = String(value || '').toLowerCase()
    .replace(/\(\s*p\s*\)(?=\s*(?:ltd\b|limited\b))/g, ' private ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\b(private|pvt|limited|ltd)\b/g, '')
    .replace(/\s+/g, ' ').trim();
  return Object.hasOwn(DISPATCH_PARTY_ALIASES, normalized) ? DISPATCH_PARTY_ALIASES[normalized] : normalized;
}
