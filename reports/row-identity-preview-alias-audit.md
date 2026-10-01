# Review row identity and preview audit

## Identity and lookup

Production row identity is now `file ID | page | shift | section | row number`. `sourceRow` supplies the row number and, when present, shift/section; the row header supplies missing scope. New imports store `rowId`, and older rows get the same key in the queue response.

- Queue, review, save, reject, and readiness state already address entries by Mongo `_id`; saved ERP suggestions live on that entry.
- Re-extraction previously protected matched rows with `page | sourceRow`. It now uses full row identity, so a protected Day Row 2 does not consume Night Row 2.
- The source fingerprint and queue semantic duplicate key now include page/shift/section/row location. Cross-file duplicate detection still compares matching physical row evidence, while the file ID distinguishes review records.
- ERP write duplicate protection intentionally still compares Job Card, operation, machine, date, and quantity against existing completions. This separate safety check does not use PDF row identity because the same completion can be submitted from another file.

## Preview

The review PDF viewer searches the page text layer for the row's Job No., quantity, and name, highlights the match, and scrolls to it. For future image-only extractions, the extractor can provide normalized visual row bounds. Older image-only rows fall back to a dashed, labelled approximate region based on shift and row number. All non-text positions are labelled as estimates for reviewer verification.

## Alias learning

Machine and operation aliases require the same correction on two distinct source row IDs before activation. Reconfirming the same row does not count twice. A first correction toward a different target leaves an already active alias in place; two confirmations switch it. Existing single-confirmation machine records are ignored until confirmed again or explicitly approved through administrator workspace settings. The review response reports pending or activated status.

## Verification

`tests/row-identity-preview-learning.test.mjs` covers Day Row 2 / Night Row 2 identity, file separation, text-layer location using both synthetic lines and a real PDF fixture, image-only fallback, extracted visual bounds, and the two-row activation rule.

Full verification: `npm test` 75/75 passed, `npm run lint` passed, and `npx next build --webpack` passed.
