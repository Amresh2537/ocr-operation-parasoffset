# Client-confirmed fixes — 4 October 2026

All ERP requests during this work were GET. `.env.local` hash remained unchanged. No AI extraction, Drive/PDF preview/OAuth execution or edits, ERP POST, or application-entry Mongo mutation. Existing uncommitted work was retained.

## 1. Separate SCODIX and SPOT UV

Read-only ERP master list confirmed exact names `SCODIX` and `SPOT UV`. Removed built-in Spot UV → SCODIX alias; exact confirmed spelling now selects its own family regardless of machine. Conflicting aliases are filtered from matching and rejected on create/edit/enable. Mongo learned rules, legacy operation aliases and workspace aliases contained no conflicting records, so no Mongo disable was needed.

Files: `src/config/operation-aliases.mjs`, `src/lib/confirmed-operation-policy.mjs`, `src/lib/operation-matcher.mjs`, `src/lib/erp-mapping.js`, `src/lib/job-card-match.mjs`, `src/lib/learned-rules.mjs`, `src/lib/learned-rules-store.js`, `src/lib/operation-history.mjs`, `src/lib/workspace-skills.js`, `src/app/api/learned-rules/route.js`.

Regression: `tests/confirmed-uv-policy.test.mjs`, updated matcher/readiness tests and synthetic canonical fixture. Fix 1 gate: 124 passed, 0 failed, 3 optional skipped.

## 2. Multiple items within one JC

Distinct component/name/reference/item words rank same-operation candidates ahead of machine bonuses. Clear unique item match suggests/selects its schedule operation. Missing, contradictory or ambiguous evidence requires reviewer selection; manual component selection remains visible. Candidate labels include ID/component; untouched automatic choices refresh from current suggestions.

Files: `src/lib/operation-item-match.mjs`, `src/lib/operation-matcher.mjs`, `src/lib/erp-mapping.js`, `src/lib/source-operation.mjs`, `src/app/api/entries/readiness/route.js`, `src/components/Dashboard.js`.

Regression: `tests/operation-item-match.test.mjs`, read-only `tests/fixtures/jc779-readonly-2026-10-04.json`. Ludo → #13732, Bingo → #13735 passed on captured GET data; missing/unknown/both-item/conflicting-reference and machine-bias cases passed. Fix 2 gate: 110 passed, 0 failed, 3 optional skipped; follow-up focused gate 24 passed.

### JC779 read-only evidence

| Schedule operation | Component | ERP total / planned quantity | Completed | Pending |
| --- | --- | ---: | ---: | ---: |
| #13732 | Ludo Box top + bottom | 3200 (`totalQty`) | 3080 | 120 |
| #13735 | Bingo Game Box top + bottom | 3200 (`totalQty`) | 3075 | 125 |

Bingo's 28 September 2026 quantity-1530 completion is **#4506**, actual machine **#11 BOBST DIE CUTTING**, operator **blank**, remarks **blank**, shift **unverified**. ERP reports family `operationId: 7`; selected schedule IDs are #13732/#13735, not family #7. Actual PDF-row mapping is **unverified**. JC779 qty1530 application entry was not read, changed or saved.

GET evidence: `reports/client-confirmations-2026-10-04-readonly.json`; script: `scripts/client-confirmations-readonly.mjs`.

## 3. Shift-scoped duplicates

Duplicate key now includes JC + schedule operation + quantity + date + shift, ignoring machine. Day/Night on the same date is allowed; same shift blocks. Local historical source rows default Day. ERP history with missing/contradictory shift warns and holds before write as `duplicate_shift_unverified`. Known same-shift collisions take priority over unknown history. Defaulted-Day reasons invite reviewer shift correction after checking source.

New completion remarks explicitly tag shift; wrong-shift readback cannot mark Saved. Mongo index installation creates shift protection before removing old date-only protection, without backfilling historical entries. Existing operation-wide save locks still serialize different shifts for the same JC/operation.

Files: `src/lib/production-duplicate.mjs`, `src/lib/live-save-index.mjs`, `src/lib/pdf-save.js`, `src/lib/erp-mapping.js`, `src/lib/erp-entry.js`, `src/app/api/entries/[id]/review/route.js`, `src/app/api/entries/bulk-review/route.js`, `src/app/api/entries/readiness/route.js`.

Regression: `tests/shift-duplicate.test.mjs`, `tests/production-duplicate.test.mjs`, `tests/review-workflow.test.mjs`, `tests/phase10-save.test.mjs`, `tests/live-trial-history.test.mjs`. Same date/same shift, Day/Night, different date, quantity, machine ignored, default-Day collision, unknown/conflicting ERP shift, index ordering and wrong-shift readback covered. Fix 3 gate: 106 passed, 0 failed, 3 optional skipped.

## Final verification

- Full suite: **331 tests, 328 passed, 0 failed, 3 skipped**. Initial sandbox run could not bind three local mock servers; approved rerun passed. Skips are optional real-Mongo audit integration and two slow-mock profiles.
- ESLint: passed, exit 0.
- Production build: `npx next build --webpack`, passed, exit 0.
- `git diff --check`: passed. `.env.local` hash: unchanged.
- `docs/RULES.md` records safety, workflow/business policies, learned-rule scope, code locations, dated client confirmations and outstanding verification.

**Tested:** mock save/review/readback/queue regressions, read-only ERP quantities/master names/completion details, read-only alias inventory, lint and build.

**Unverified:** actual PDF-row/component mapping, legacy ERP shift where absent, live shift remarks acceptance/readback, live ERP writes and timing, deployed Mongo index migration, browser behavior after deployment and historical saver names without resolvable data. None of the three client questions remains unanswered; these are environment/source verification tasks.
