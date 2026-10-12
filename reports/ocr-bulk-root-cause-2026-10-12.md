# OCR bulk and group investigation — 12 October 2026

Baseline: `npm test` outside the sandbox: 580 tests, 574 passed, 2 failed, 4 skipped (4.32s). Existing failures: `pending-work-ui.test.mjs` expects the saved-by summary missing from ErpGroups. No production credentials, paid OCR, database writes or ERP writes used for this investigation.

## Confirmed defects and workflow gaps (priority order)

1. `src/lib/bulk-review.mjs:bulkReviewSource` omits rawHeaderText, sourceGroup, sourceParty, sourceOperationMissing and dateNeedsConfirmation. Individual review passes them. `production-policy.mjs:sourceShift` uses the omitted header to preserve Night; without it the same source becomes Day. This also alters duplicate identity.
2. `src/app/api/entries/bulk-review/route.js:POST` writes MATCHED without issueResolutions/sourceReviewApproval. Individual review stamps these. `pdf-save.js:saveApprovedEntry` calls unresolvedIssues; an otherwise valid machine alias becomes unresolved machine_missing because source and ERP names differ. This prevents saving a bulk-approved row. Bulk update also lacks the individual workflow's updatedAt guard and does not clear stale warning state.
3. `src/lib/save-queue.mjs:recover` marks expired RUNNING jobs BLOCKED even before durable ERP intent. Safe interrupted jobs require manual submission. `ErpGroups.js` polls only group reads; unlike Dashboard it never resumes the worker. Deferred operation_busy jobs can remain QUEUED after drain returns.
4. `erp-groups.mjs:enqueueConfirmedGroup` only accepts already confirmed/individually approved rows. It performs no automatic matching or approval; the Submit button is disabled without one eligible row. This is an existing workflow limitation, not a Mongo saving failure.
5. Bulk review returns only ID/reason and Dashboard displays only the first skipped result. Queue uncertainty replaces original failure details with a generic verification message. File, stage, retry and corrective action are unavailable.

## Existing safety behavior to preserve

Individual and bulk saves already share saveApprovedEntry, fresh pending reads, operation locks, durable attempt IDs and exact ERP readback. Three workers already exist. Unknown POST outcomes must never be automatically replayed. Missing identity, uncertain OCR/date, ambiguous JC/item/machine and excess quantity require document-level review. Group confirmation must not authorize excess overrides.

## Planned changes

Preserve source context; reuse a shared approval helper for bulk and deterministic automation; use fresh existing card/operation/machine matchers for automatic group preparation; retain current manual review controls. Resume only unchanged jobs without durable intent; bounded transient retries with a fresh durable-state check; attach structured safe document outcomes and summaries; show every failed row. Do not replace the pipeline or parallelize OCR across documents while its global checkpoint lock is in place.

## Evidence limits

No runtime production logs or authenticated production session were provided. Root causes above are established from code and local regression tests; they are not claims about a particular production request. ERP persistence and live latency remain unverified. Production Mongo tests are opt-in and skipped by default.
