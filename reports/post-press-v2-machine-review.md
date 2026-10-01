# Post-press-v2 Page 1 review

The bundled extract named `post press.pdf` is imported as `post-press-v2.pdf` by the pre-extracted import route. The PDF itself is not present in this workspace, so these findings describe the bundled extraction and code path; the source image still needs human verification before an ERP completion is saved.

## Why Job 373 / Bella Vita appeared

The bundled extraction has **two Page 1 Row 2 records**. `Page 1 Day Row 2` contains `Job No 373 Bella Vita - 3100`. `Page 1 Night Row 2` contains `Job No 1924 Paygen ... - 21370`; the preceding `Page 1 Night Row 1` contains Job 745. Row number alone is not a unique row key. The readiness code previously trusted the extracted `jobNumber` before the explicit number in that row's `rawText`, so a stale or incorrect extracted number could drive the ERP search and suggestion. The review form also opened a saved readiness suggestion until a fresh ERP lookup completed.

The readiness check now prioritizes an explicit Job No. in that same row's text, and review blocks a submitted PDF Job No. that conflicts with it. Shift is read from that row's header and a mismatch is flagged. This prevents a Day-row 373 suggestion from being approved against a Night-row 1924 text. If the extraction text itself incorrectly says 373, the app cannot prove that from this repository; the reviewer must compare the displayed original PDF page.

## Machine and operation behavior

`Bobst 102` is configured as an alias for ERP machine `#11` (`BOBST DIE CUTTING`). Machine matching normalizes punctuation and case, ranks fuzzy candidates, reports confidence, and only automatically selects a unique exact name or verified alias. Validation resolves the PDF header to an ERP ID and compares it with the selected ID. A mismatch names the PDF term, selected ERP machine and ID, and reason. A reviewer correction is saved in the editable workspace machine alias rules and learned alias records; pending rows on the same page with the same PDF machine are queued for fresh readiness checks.

For Bobst 102, a missing or generic `BOBST` process is inferred as Die Cutting. Operation suggestions are restricted to Die Cutting and zero-score suggestions are removed. The completion still goes through ERP Job Card, operation, machine, date, quantity, shift, and duplicate checks.

## Verification

- `tests/post-press-v2-regression.test.mjs` checks the Page 1 Day/Night Job numbers, Night shift, Bobst machine ID, Die Cutting suggestions, a specific mismatch message, and a learned spelling.
- `npm test`: 71 passed.
- `npm run lint`: passed.
- `npx next build --webpack`: passed.
