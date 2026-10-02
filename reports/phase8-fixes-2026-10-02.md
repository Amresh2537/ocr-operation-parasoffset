# Phase 8 audit fixes — 2 October 2026

All changes are local. No deployment, production application mutation, database mutation, OpenAI extraction, or live ERP write was performed. Live checks used authenticated ERP GET requests only. Readiness and final-validation integration tests use in-memory dependencies; their updates do not touch MongoDB.

**A final mapping: unverified. B final mapping: unverified.** Original physical PDF transcription and the correct ERP card/component/operation/machine remain subject to human verification.

## Fix-by-fix evidence

| Fix | Result | Test/evidence |
| --- | --- | --- |
| 1 — ERP name fields | Shared indexing reads `jobNames[].name`, `productItems[].nameOfJob`, top-level job name/title, client, description and PO/reference fields. Hindi is romanized, punctuation/case normalized and joined codes split (`VPKO4612` → `vpko`, `4612`). Numeric tokens require exact equality; alphabetic tokens allow bounded typo matching. When upstream searches miss a strong match, the unfiltered inventory is indexed locally. | `phase8-matching.test.mjs`: field coverage, Hindi, joined codes, token searches and inventory fallback. Live inventory returned 1,221 cards; A exact title candidates below. |
| 2 — JC identity | A separate `jobNumber` is optional. Identity uses JC number or an explicit ERP job-number alias, never internal record ID alone. Final number-conflict block requires both number mismatch and name/client conflict. A number match with a conflicting name produces a human-confirmation caution. | Matching and real canonical-verifier tests accept JC 397 without a separate job number and accept a matching-name fallback to JC 814. Both-number-and-name conflict is blocked. |
| 3 — FY/open/closed | Searches omit FY/status constraints. Deduplication preserves internal card ID plus FY; open candidates rank ahead of closed candidates. Dropdown options show FY and closed status. Multiple versions of a JC require an explicit `jobCardKey`; operation rows are scoped by card load IDs, with a fail-closed block if ERP cannot establish that scope. | Synthetic two-FY/closed fixtures and real canonical selection tests pass. Live FY queries for JC 397 are listed below. Older open JC 2073 (FY 2025-26) appears in the name candidates. |
| 4 — numeric conflict/name fallback | Numeric and name/token searches run together. Conflicting numeric candidates remain visible with an explanation; they are not automatically selected in the modal. Matching-name alternatives appear with “Naam se”. Planned PDF operations affect ranking. All choices still require human confirmation. | B fixture keeps conflicting JC 397 and suggests JC 814 with `jobCardState=needs_review`. Live broader search also found lamination-planned JC 877, ranked ahead of JC 814. |
| 5 — operation not planned | `operation_not_in_erp` is an explicit readiness state under the existing `PENDING_REVIEW` lifecycle. Missing LAMINATION leaves the operation blank, disables operation selection/confirmation in the modal and prevents transition to MATCHED/Save. An independent filter shows these rows; they are retained for ERP planning, never automatically rejected. Server canonical validation blocks the missing operation even if warnings are accepted. | Real readiness/canonical tests and JC 397/814 fixtures pass. Live JC 397 has only PRINTING, pending 50 sheets. Both 397 and 814 have no LAMINATION rows. |
| 6 — machine first | A dedicated authenticated machine read starts as soon as review opens, independently of card search. Header matches survive failed card searches. Provenance is `header alias`, `learned` or `unique`; a unique machine shared by all confidently matching operations can be suggested when the source machine is absent. | A readiness test with zero cards still suggests SAKURAI #45. Learned/unique provenance and ambiguity across more than three operations are tested. Live machine catalog resolves Sakurai #45. |
| 7 — dates | Short years `26`/`026` become 2026; recent unambiguous dates have no warning. The ±45 calendar-day window accepts either today or row upload/creation date. Ambiguous day/month and outside-window dates require review. Older stored warning flags are reevaluated in UI/server validation. | Date tests cover dashes/slashes/026, ambiguous dates, invalid dates, upload anchors and the inclusive 45-day boundary. `28-09-26` → `2026-09-28`, `confirm=false` for reference date 2026-10-02. Printing header regression updated for the new policy. |
| 8 — UI | Reviewable candidates prefill the JC dropdown as suggestions, preserving human confirmation. Options carry FY/status/name/conflict labels. Current suggestions label operation/machine “suggested — confirm”; missing or low-confidence operations are not silently selected. Four colored chips appear above each row and the review modal. Missing-operation filter and action disablement are wired to the same availability policy. | Production Next.js build and ESLint pass; backing selection/readiness/server policies have integration coverage. Interactive browser rendering was not independently exercised. |

## A — VPKO 4612

ERP GET searches for `VPKO 4612`, `VPKO` and `4612` individually return zero upstream search results. Normalized lowercase token requests were also made. Reading `/api/job-cards` and indexing nested fields finds these useful candidates; spacing between VPKO and its code is the decisive normalization fix.

| JC | FY | ERP client | ERP title | Text score | Live scheduled operation evidence |
| --- | --- | --- | --- | ---: | --- |
| 766 | 2026-27 | VEE PEE CREATIONS PVT LTD | 4. VPKO4612 | 100% | PRINTING, COUNTING, BUNDLE PACKING, PATTI |
| 621 | 2026-27 | VEE PEE CREATIONS PVT LTD | 7. VPKO4612 | 100% | PRINTING, COUNTING, BUNDLE PACKING, PATTI |
| 378 | 2026-27 | VEE PEE CREATIONS PVT LTD | VPKO4611 / VPKO4612 / VPKO4613 | 100% | PRINTING, COUNTING, BUNDLE PACKING, PATTI |
| 964 | 2026-27 | VEE PEE CREATIONS PVT LTD | 12. VPKO4612 | 90% | PRINTING, COUNTING, BUNDLE PACKING, PATTI, SPOT UV, SCODIX, DIE CUTTING |

All four returned cards have `status=confirmed`. The source machine resolves to SAKURAI #45 independently, and 28-09-26 has no date warning. The saved extraction process is UV COATING; the user describes Scodex U.V. These terms have **not** been silently equated to SPOT UV or SCODIX. JC 964 merits source review because of its operation inventory, but it is not an established mapping. Multiple strong titles and the unverified process prevent automatic confirmation.

**A final mapping: unverified.**

## B — PDF Job 397 / Pinwheel Book I Can Colour Princess

- Numeric candidate: JC 397, FY 2026-27, internal record ID 416, client INNOVATIVE PRE-PRESS & PRINT PVT. LTD., title CALL PLUS POCKET. Separate `jobNumber` absent is valid. Name conflicts with PDF Pinwheel/Princess, so it is never automatically selected.
- Name alternative: JC 814, FY 2026-27, PINWHEEL PUBLICATIONS, I CAN COLOUR- PRINCESS. Its name score is about 83%. It has PRINTING/FOLDING/GATHERING/CENTER PINNING/DIE CUTTING; no LAMINATION.
- Broader live alternative: JC 877, FY 2026-27, PINWHEEL PUBLICATIONS. Its component text includes **CTP-397 / I CAN COLOUR PRINCESS** and LAMINATION is planned. It ranks above the title-only JC 814 because the requested operation exists. This is a candidate, not proof that the PDF's handwritten number is a JC or CTP reference.
- For selected JC 397 or 814 the row is `operation_not_in_erp`, without a PRINTING preselection; confirmation/save remains blocked until a suitable operation/card is found or ERP planning is corrected. In the unrestricted live candidate set, B can instead remain in review on JC 877; availability depends on the card chosen.
- JC 877 has several pending lamination components, so no operation is silently selected. Its CTP-397 lamination row (operation key 16186) reports worked quantity 850 and pending 2300. That does **not** establish whether it is the same PDF row; existing ERP completion/duplicate checks and human verification remain necessary.

**B final mapping: unverified.**

## JC 397 financial-year check

`search=397` with each FY window returned JC 397 / CALL PLUS POCKET only for FY 2026-27. Windows FY 2025-26, 2024-25, 2023-24, 2022-23, 2021-22 and 2020-21 returned no JC 397. The unfiltered inventory/name search did not establish an older Pinwheel JC 397. These are observed API results, not proof about records outside the ERP endpoint's visibility.

Same-number cards in multiple FYs are verified with fixtures because this live JC did not supply such a pair. Both labels survive, selection requires the explicit version, and operations from another version are excluded.

## Lamination representation

Fresh read-only JC 877 schedule data stores lamination as `operationName=LAMINATION`, definition `operationId=1`, `type=operations`, with assigned `machineName=AUTO LAMINATION`, `machineId=12`. Completion selection uses each schedule row's **operationKey**, not definition ID 1. The machine master also exposes MANUAL LAMINATION #48. A generic machine term alone does not identify #12 or #48. Excluded/completed schedule rows remain in raw evidence but are not selectable current operations.

## Validation and preserved boundaries

- `node --test tests/phase8*.test.mjs`: 14/14 pass, including real server readiness and canonical-validation functions with mocked GET-only ERP and in-memory persistence.
- `npm test`: 99/99 pass. Local mock Tally HTTP servers require execution outside the sandbox; initial `listen EPERM` failures were resolved by the approved rerun.
- `npm run lint`: pass.
- `npx next build --webpack`: pass. No application/deployment was started by the build.
- `git diff --check`: pass.
- Login/OTP/session boundary, duplicate tests and the Verify ERP exact-completion checks pass. Save/write-intent/uncertain-result locking paths were not changed. Existing unrelated workspace edits were retained.

Readiness uses version 8 so pre-fix pending suggestions are refreshed when the updated application is run. This session did not run readiness against the production database. Attempted/saved/rejected/duplicate rows retain their existing lifecycle protections; readiness updates include a no-attempt condition.

Raw read-only evidence: `phase8-readonly-evidence-2026-10-02.json`. Repeatable GET-only checker: `scripts/phase8-readonly-audit.mjs`. Focused fixtures: `fixtures/phase8-job-cards.json`.
