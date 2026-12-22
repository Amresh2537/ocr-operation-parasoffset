// Exact buyer-label mapping requested on 28 November 2026. Do not remove
// city, category or brand words from arbitrary buyers to obtain a match.
export const DISPATCH_PARTY_ALIAS_LOOKUP_NAMES = Object.freeze({
  'dreamland publications delhi board book': 'DREAMLAND PUBLICATIONS',
  // Retain the established publisher spelling match in the strict Save check.
  'om book international': 'OM BOOKS INTERNATIONAL',
});

export const DISPATCH_PARTY_ALIASES = Object.freeze(Object.fromEntries(
  Object.entries(DISPATCH_PARTY_ALIAS_LOOKUP_NAMES).map(([source, name]) => [source, name.toLowerCase()]),
));
