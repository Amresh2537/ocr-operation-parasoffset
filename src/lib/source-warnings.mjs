export function sourceWarnings(entry) {
  return [...new Set([
    ...(entry.uncertainties || []).map(warning => `JSON uncertainty: ${warning}`),
  ])];
}
