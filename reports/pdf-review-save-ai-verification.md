# PDF review, save and AI mapping verification

Checked November 5, 2026, after the group-loading changes.

## Functional regression checks

Full test run: 1,018 tests; 1,014 passed, zero failed, four opt-in integration tests skipped. Coverage includes reviewer JC/operation/machine changes, ignoring stale responses, source identity and quantity/unit checks, explicit approvals, warning/quantity confirmation expiry, duplicate prevention, queue ownership/recovery, durable write intent, and verified ERP readback. AI tests cover candidate identity/financial-year checks, source-number precedence, cache invalidation, budgets, concurrent requests and no automatic paid retries or approvals.

One old source-view test assumed the selected item remained second in DOM order. The existing UI renders it first. The assertion now verifies that the selected article is the correct Sheet item, while still checking unique keys and exactly one selected article. No production source-view behavior was changed.

## Performance findings and changes

- Review-row GETs already use the isolated interactive pool. Existing ERP machine/catalogue caching and stale-response protection remain intact.
- AI context and group excess checking previously fetched the entire entries collection before filtering in JavaScript. Both now read identities from the selected PDF and fetch only that group's source rows. Full source/review evidence is retained; unrelated historical inventories are excluded. The AI regression test verifies that another group's private text never enters the context.
- AI suggestion cache/budget-lock operations use the interactive pool. Their uniqueness depends on MongoDB's built-in _id index, and the existing budget/lock/approval behavior is unchanged.
- Save-queue GET snapshots use the interactive read path without index bootstrap. Enqueue/worker write paths retain their original index gate, source fingerprint, quantity checks, locking, durable intent and ERP readback.

## Timing evidence and limits

Read-only inspection of stored successful save attempts from November 4 found totals of 2,256 ms and 2,472 ms. Those are historical attempt timings, not new live saves during this verification. Warning-blocked attempts in that sample took approximately 1.2–1.5 seconds and performed no ERP write.

The only stored group-AI provider sample found was an incomplete call from October 12 lasting 24,998 ms. It is not a current performance benchmark. No new paid AI call or real ERP completion POST was performed for this check. Current end-to-end AI generation latency and a new real ERP save remain unverified; provider/ERP response time cannot be guaranteed below five seconds from these tests.
