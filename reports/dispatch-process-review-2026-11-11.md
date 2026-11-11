# Dispatch process review — 11 November 2026

Reviewed the hosted dispatch path from ingestion and source snapshots through automatic/manual queue processing, ERP lookups, posting, retry verification, date filtering and maintenance authorization. Bridge files and installed settings were left unchanged, as requested. No live ERP writes or database cleanup were performed.

## Confirmed and fixed

Fifteen regression cases were reproduced against the previous code before applying the corresponding fixes:

| Area | Failure reproduced | Fix |
| --- | --- | --- |
| ERP response validation | A successful HTTP response without a valid `data` array was interpreted as an empty ledger. | Reject invalid responses; they cannot establish absence for duplicate checks. |
| ERP pagination | The twentieth page could be returned as a complete list even when additional records existed. | Reject incomplete/over-limit results instead of matching against a partial list. |
| FMS serial lookup | Missing `total` was converted to zero, stopping after page one and missing serials on later pages. | Use validated pagination and continue full pages when the total is unknown. Fiscal-year cache keys also include the ERP destination and credentials. |
| Read-after-write freshness | Verification could join an unfinished GET started before the write. | Invalidate in-flight read generations before and after every mutation; old completion cannot evict a new request. |
| Strict retry verification | A later verification retry discarded strict party/document/date requirements. | Persist verification options with the write intent; conservatively infer strictness for legacy received/backfill writes. |
| Changed source | Verification could overwrite `SOURCE_CHANGED_AFTER_POST` with `POSTED` using the old payload. | Only pending/uncertain write states can enter retry verification. Source-change holds remain held. |
| Active writer | Maintenance/manual verification could race an active source or ERP writer and change its state. | Reject verification while the voucher lease is active. |
| Single-item posting | Single-item writes bypassed the document lease used by voucher writes. | Route all posting through the voucher writer. |
| Source snapshot race | A source sibling added before lock acquisition could be absent from the posting snapshot. | Re-read and compare item membership, versions, processing state, source identity, ownership and payloads under the acquired lease. |
| Partially recorded batch | Existing item evidence did not prevent resending the whole batch when the coarse duplicate endpoint returned no evidence. | Treat any partial direct verification as a conflict; do not resend the batch. |
| Verification cardinality | One ERP transaction could satisfy two identical physical payloads. | Consume each transaction once per verification pass. |
| Background review scope | Review selection included pre-April rows and sorted by update/fetch time. | Apply the April boundary and select by document date with stable tie-breakers. |
| Direct posting scope | A direct line-post request could bypass the register's April filter. | Enforce the April document-date boundary at the writer. |
| Maintenance mode | An unrecognized mode could fall through to LIVE posting behavior. | Validate supported modes before database access. |
| Maintenance company | Legacy requests without a company could scan/process every company. | Scope them to the configured company; reject requests with neither an explicit nor configured company. |

## Validation

- Full test suite: **1,173 tests, 1,169 passed, four skipped, zero failures**.
- ESLint, production webpack build and whitespace checks passed.
- New regression coverage is in `tests/dispatch-process-regressions.test.mjs`, with additional cases in the ERP performance, automatic review and worker suites.
- Tests use mocked ERP responses and local test HTTP servers. They do not establish production Tally throughput or confirm the production deployment.

## Live status limitation

These fixes are in the local checkout. Production deployment remains pending from the previous task because Vercel browser access was denied; no alternative deployment or browser-access workaround was attempted. Source-side current/backfill concurrency and Windows Tally export latency remain outside this review's changes while the bridge is excluded.
