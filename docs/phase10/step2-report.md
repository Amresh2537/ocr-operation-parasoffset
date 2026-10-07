Step 2 implementation and verification report

Authorized scope: supplied JSON only; no AI extraction, Drive/PDF preview/OAuth changes, or live ERP calls. `.env.local` was not changed; configured mode remains `trial`. Post-press was explicitly skipped following the user’s reply.

Actual Mongo import/readback

| File | Expected | Stored | Result | Stored processes |
| --- | ---: | ---: | --- | --- |
| printing (6).pdf | 45 | 45 | IMPORTED | PRINTING: 40, VARNISH: 5 |
| post press (2).pdf | 49 | 49 | SKIPPED_AS_REQUESTED | UV COATING: 1, SPOT UV: 1, FITTING: 1, LAMINATION: 33, DIE CUTTING: 10, FOILING: 3 |
| binding (4).pdf | 41 | 41 | IMPORTED | PERFECT BINDING: 7, Operation missing: 4, SEWING: 4, FOLDING: 22, SADDLE STITCHING: 4 |

Printing’s previous 50 rows are exported in `backups/source-linking-1790961466849.ejson` (private permissions; gitignored) and persisted in Mongo `import_backups` before replacement. The binding import also has a transactional backup. All three protected post-press records retained their identity, status, quantity and saved references. Post-press still contains its previous extraction; its row count does not prove it matches the newly supplied JSON.

Source PDF page counts 8/10/7 were explicitly confirmed by the reviewer. They were not independently measured through Drive. Stored replacement row counts and locations were verified inside each transaction; a mismatch rolls the transaction back.

Fix-wise changes and regression evidence

| Fix | Implementation | Files | Passing regression tests |
| --- | --- | --- | --- |
| 1. JSON source linking | Mandatory source IDs; no filename lookup in import API. Count preflight, protected-row list, explicit preservation approval, transactional backups/rollback, stored counts/processes, corrected source signatures. The three supplied sources reject AI extraction before connection/claim; UI disables Process/Retry/Re-extract. | src/app/api/imports/pre-extracted/route.js; src/lib/supplied-import.mjs; src/lib/production-view.mjs; src/app/api/imports/[id]/extract/route.js; src/components/Dashboard.js; .gitignore; scripts/step2-link-supplied-json.mjs; scripts/step2-verify-import.mjs | tests/phase10-import.test.mjs: missing selection, shared source, wrong/unconfirmed pages, wrong rows, backup/replacement, protection list/preservation, rollback, AI endpoint block, in-flight extraction block |
| 2. Operation missing | Propagate only explicit pageHeaders/pageOperations to missing row processes. No cross-page fill. The five supplied missing locations require manual ERP selection/confirmation; old FITTING guess is labelled missing. No filename-based matching group, automatic operation selection or single-operation fallback on missing-source rows. Readiness version 9 invalidates old suggestions. | src/lib/source-operation.mjs; src/lib/operation-matcher.mjs; src/lib/save-eligibility.mjs; src/lib/erp-entry.js; src/app/api/imports/pre-extracted/route.js; src/app/api/entries/[id]/review/route.js; src/app/api/entries/readiness/route.js; src/components/Dashboard.js | tests/source-operation.test.mjs; tests/operation-matcher.test.mjs; tests/phase8-readiness.test.mjs; tests/phase10-eligibility.test.mjs |
| 3. Duplicate check | Mongo, ERP operation completions, batch and review duplicate checks use JC + operation + qty, ignoring date/machine. Mongo unique submissionKey still claims one application write. Reasons show available date/saver/completion reference; missing history is labelled unverified. | src/lib/production-duplicate.mjs; src/lib/pdf-save.js; src/app/api/entries/[id]/review/route.js; src/app/api/entries/bulk-save/route.js | tests/production-duplicate.test.mjs; tests/phase10-save.test.mjs; tests/review-workflow.test.mjs: same date, different date, different machine blocked; different qty allowed |
| 4. Save-time warnings | Review includes JSON uncertainties/document warnings; bulk review cannot bypass individual acceptance. New warnings at save produce 409/actionable bulk result before any intent/write. Confirmation is bound to actor, warning set and reviewed payload snapshot; changes invalidate it. Error objects/configs/confirmation tokens are not logged. | src/lib/source-warnings.mjs; src/lib/save-warnings.mjs; src/lib/bulk-review.mjs; src/lib/pdf-save.js; src/lib/http.js; src/app/api/entries/[id]/review/route.js; src/app/api/entries/[id]/save/route.js; src/app/api/entries/bulk-save/route.js; src/components/Dashboard.js | tests/review-workflow.test.mjs; tests/phase10-save.test.mjs; tests/bulk-review.test.mjs; tests/http-logging.test.mjs |
| 5. Saved filters/history | All/Pending/Saved/Needs Verify/Rejected status filters. Saved rows leave Pending after refresh. savedAt is set only after readback, savedBy retains original writer. Manual verification records verifiedAt/verifiedBy separately, without resend. Legacy missing history shows unverified; trial records are not presented as ERP Saved. | src/lib/entry-history.mjs; src/lib/pdf-save.js; src/app/api/entries/[id]/verify/route.js; src/components/Dashboard.js | tests/entry-history.test.mjs; tests/phase10-save.test.mjs: successful/uncertain history and Verify ERP without resend |
| 6. Loaders | Queue skeleton and activity spinner for import/save/verify. Bulk 3-row batches update checked progress only after responses, including warning/skipped rows; transport failure stops further batches. Activity clears on success/failure. | src/lib/workflow-progress.mjs; src/components/WorkflowFeedback.js; src/components/Dashboard.js; src/app/globals.css | tests/workflow-progress.test.mjs: rendered accessibility/skeleton/progress, activity lifetime, batch progress and failure stop |
| 7. Save timing | JC, operation and machine master reads start in parallel, then selected-card/FY scoping and validation finish. Fresh duplicate detail stays immediately before intent/write. Independent response/final Mongo updates run in parallel; redundant source reread is removed. Write precedes uncached readback. Stale review snapshots cannot claim a write. Exact/unique readback remains mandatory. | src/lib/erp-entry.js; src/lib/pdf-save.js | tests/phase10-save.test.mjs: parallel-read barrier, write/readback ordering, changed review blocked, timeout/reject/no readback/failed readback/wrong date/qty/machine/operation/JC/multiple matches; tests/master-cache.test.mjs |

Measured timing (mock only)

| Stage | Baseline ms | Optimized ms |
| --- | ---: | ---: |
| erp-master-validation | 8003 | 4501 |
| duplicate-check | 2002 | 2001 |
| erp-write | 6501 | 6501 |
| erp-readback | 3502 | 3500 |
| Total | 20009 | 16505 |

Same injected delays as baseline: 3504 ms reduction (17.5%). Live ERP latency and browser timing remain unverified.

Tested

- Final full suite: 187 tests; 185 pass, 0 failures, 2 optional checks skipped. The sandbox-blocked localhost tests passed after rerun with permission.
- Separate final slow-mock run: 29 tests; 28 pass, 0 failures, 1 Mongo integration check skipped. The slow timing test ran and wrote step2-optimized-timing.json.
- npm run lint passes; npx next build --webpack passes; git diff --check passes.
- Actual configured Mongo readback verified 45 printing / 41 binding rows, durable backup counts and unchanged protected post-press history. No live save was performed.

Unverified

- Live ERP completion POST, complete historical duplicate inventory, actual readback/attribution contract and end-to-end saved-history persistence after a real save.
- Authenticated browser interactions, visual layout/mobile loaders and real browser network timings. Loader markup and progress logic were tested without a browser.
- Independent original PDF page/content measurement and all Drive/PDF preview/OAuth behavior (explicitly excluded).
- Optional fresh Mongo save-attempt integration check was not run; mock collection persistence/ordering were tested. Source-import transactions were verified on actual Mongo.

ERP/client/reviewer dependencies

- Reviewer must choose the correct operation for post-press page 2 and the four binding page 2 rows; no operation is guessed.
- Post-press remains skipped. Any future replacement requires renewed explicit protected-row decisions; the two existing trial saves were not converted into live saves.
- User owns the eventual PDF_ERP_WRITE_MODE live switch. Until then the existing trial branch remains active; trial history is distinguished from ERP history.
- ERP must return complete operation completion history and useful completion/user fields for complete duplicate history. Atomic uniqueness across external ERP clients depends on ERP server enforcement; the application Mongo claim protects concurrent writes through this app.

Evidence files: step2-import-report.json; step2-final-db-readback.json; step2-optimized-timing.json; private EJSON backup cited above.
