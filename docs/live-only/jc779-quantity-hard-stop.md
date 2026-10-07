# JC 779 / page 8 Night Row 5 quantity hard-stop — 2026-10-03

Investigation completed before production code edits:
- Read-only Mongo find confirmed row 6abf5083503f91ca7184d8a4, post press (2).pdf page 8 Night Row 5, Alyna - Ankit toy - Ludo box, JC 779, selected operation 13732, machine 11, quantity 1530, status MATCHED, reviewed=true.
- The acceptedWarnings still contained "Completed quantity 1530 exceeds ERP pending quantity 120." Its warningAcceptedAt and updatedAt were 2026-10-02T13:01:32.767Z. This predates the current hard-stop implementation. Existing UI checked MATCHED first and treated any accepted warning as Ready with caution; shared save eligibility did not interpret this legacy quantity warning.
- Actual single-save API executed with injected I/O rejected quantity 1530 versus pending 120 both with and without acceptedWarnings/acceptedSaveWarnings, with a manual machine confirmation and a supplied warning-confirmation token. No ERP POST occurred. Current reviewer confirmation did not bypass the canonical hard-stop.
- A separate stale-cache vulnerability was reproduced before edits: mocked cached operation pending 1000, quantity 100, and fresh operation-detail pending 50 still allowed a mock completion POST. Validation used the 60-second master cache and ignored fresh detail pending. This was a cache issue, not a reviewer override.

Verified read-only ERP values (2026-10-03T14:37:54.099Z / 20:07:54 IST):
- Selected operation 13732: DIE CUTTING, component 1716 2 IN 1 KIDS LUDO BOX (TOP+BOTTOM), BOBST DIE CUTTING #11, sheets.
- totalQty=3200, workedQty=3080, pendingQty=120. Detail completions 1450 + 1630 = 3080. Thus 3200 - 3080 = 120 remaining.
- Quantity 1530 exceeds this pending value by 1410 sheets.
- Other DIE CUTTING operation 13735: BINGO GAME BOX (TOP+BOTTOM), totalQty=3200, workedQty=3075, pendingQty=125. Its readback includes completion 4506, quantity 1530, workDate 2026-09-28. It is a different operation/component; source-row mapping is unverified and was not changed.

Fix:
- Shared eligibility blocks legacy over-pending accepted warnings, current pending snapshots bound to operation ID, and stored quantity validation errors. Both per-row and bulk save use this block.
- UI evaluates quantity hard-stop before MATCHED/Ready with caution and labels it Blocked — quantity exceeds pending; Save is disabled and the row is excluded from bulk approved saves.
- Review, bulk review and save read current operations without the master cache. Save checks fresh operation-detail pending again before write intent/POST. Warning acceptance cannot bypass either quantity check.
- Validation failures persist blocking diagnostics in the application save flow. Existing production rows were not modified during this investigation.
- Re-review refreshes the operation-bound pending snapshot and clears stale validation errors. Historical trial re-review clears this snapshot with prior approval evidence.

Tested:
- npm test: 235 total, 233 passed, 0 failed, 2 optional tests skipped.
- npm run lint: passed.
- npx next build --webpack: passed.
- git diff --check: passed.
- Single save API with accepted over-pending caution, confirmation token and manual machine selection; review warningAccepted=true; stale master pending; reduced pending between validation/detail read; legacy UI/shared and bulk eligibility; zero/equal/unavailable pending; existing warning, duplicate and readback safeguards.

Unverified:
- Deployed/running application version and actual browser rendering after restart.
- Source-to-ERP component mapping for this row.
- Any live save, concurrent changes after the last ERP read, and durable Mongo integration (skipped). ERP must enforce capacity atomically at its write boundary; these client-side fresh reads cannot serialize other ERP writers.

No live ERP write, database mutation/index migration or .env.local edit was performed. Only explicit Mongo finds and ERP GETs were used for live investigation; tests use mocks. No API key/token was printed.
