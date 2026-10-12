# Follow-up: partial banner and JC1182 source holds

## Findings from the pasted interface and repository

The pasted interface reports 11 held JC1182 rows, zero new saves and six already-saved document outcomes. Its table reports pending quantity zero on the selected COVER operation, excess quantities, uncertain handwritten dates, duplicate candidates and an unreadable quantity. These are specific data/selection holds; the pasted UI does not provide the current full ERP operation inventory or source PDF verification.

The bundled `src/data/pre-extracted-production.json` and `public/pdf-extraction-3-files.json` agree: printing has 45 rows, `complete: true`, and 17 source rows for Job 1182. These rows have confidence scores 40, 75, 80 or 85, all below the current automatic threshold of 90. They explicitly include `unverified: human source verification pending`. Page 2 Section A Row 3 has confidence 85; Page 2 Section A Row 11 has a null/unreadable quantity. This establishes source data facts, not current database values.

The preceding automatic-source gate combined low confidence and incomplete extraction into one message. That wording did not distinguish the actual cause. The extraction banner was driven by a global partial count and did not name the document; it could also call an unrelated request error partial extraction. Repeated JC labels were visually identical although group identity contains the source PDF job number/name as well as the ERP JC.

## Changes

- `automatic-source.mjs`: separate coded issues for confidence missing/low, incomplete extraction, missing identity/machine/date/operation/quantity, handwritten uncertainty and attempted ERP writes. Report every source issue with its corrective action.
- `automatic-group.mjs`: return those specific issues and actionable messages, retaining confidence, completeness and write-intent safeguards.
- `erp-groups.mjs` / `ErpGroups.js`: show actual confidence and source-check details before another processing attempt; distinguish repeated JC groups with their PDF job identity. Keep the existing groups separate.
- `extraction-status.mjs` / `Dashboard.js`: identify the exact partial/failed documents, preserved rows, checkpoint page counts, errors and available recovery. Supplied-JSON files explicitly require source review and never offer automatic OCR retry. Preserve progress and waiting counts for active extraction.
- `processing-outcome.mjs`: preserve the specific corrective action while redacting diagnostic secrets.

## Validation

Real bundled-row tests verify the 85% source row is complete and should not be labeled incomplete, and that unreadable quantity is reported separately. Recovery banner tests cover zero queued / five extracted / one other partial PDF, supplied-JSON exclusions, exhausted retries and request errors without partial data. Tests verify repeated JC groups retain separate PDF identities. Full regression run: 597 passed, zero failures, four opt-in tests skipped. Lint and production build pass.

## What remains for these documents

Verify the source rows and their uncertainties using Review row. An unreadable quantity requires source evidence. Check the appropriate TEXT/COVER/item operation and its fresh pending quantity before considering an excess override; zero pending on the selected COVER operation does not establish pending quantity for the entire JC. Duplicate candidates must be reconciled to existing completions. The global extraction message does not prove printing (6).pdf is the unfinished file; the updated banner names it when the application reloads.

No source confidence was raised, uncertain quantity invented, duplicate/excess safeguard disabled, database record modified, paid OCR invoked or live ERP write issued during this follow-up. This work improves diagnosis and recovery visibility; it does not claim those eleven rows are automatically eligible for saving.
