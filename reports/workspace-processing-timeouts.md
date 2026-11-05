# PDF, plates and dispatch request lifetime changes

5 November 2026

## Problem and behavior

Slow PDF/plate extraction and plate ERP/AI matching previously held the browser POST open until work completed. Dispatch background review also waited for its complete ERP-check batch. A browser deadline, navigation or gateway interruption could lose that response even while source processing continued. Several plate and dispatch read routes additionally awaited the global index bootstrap and competed with background work for Mongo connections. The dispatch status route started fourteen database operations together.

The shared browser client now requests asynchronous handling for PDF extraction, manual plate extraction, plate automatic processing, plate matching and dispatch background review. Those routes acknowledge with HTTP 202 after persisting an owner-scoped operation receipt. Next's documented Route Handler `after` callback performs the existing work with the route's 300-second execution budget. PDF request bodies are buffered before response completion. The browser reads short operation-status requests instead of keeping one processing POST open.

The stored receipt uses QUEUED/RUNNING/FINISHED states and an atomic claim, preserving the original JSON result and HTTP failure status. Polls do not execute or resubmit work. Browser cancellation stops polling while accepted work continues. Temporary status-read failures receive bounded retries; authentication and validation failures remain terminal. A terminated or unconfirmed operation is explicitly reported after its deadline rather than being automatically billed or executed again. Receipts expire after seven days through a TTL index.

The original source claims, PDF page checkpoints, plate automation lease, duplicate checks, manual approvals and ERP write/verification logic remain authoritative. This mechanism is a result tracker with platform background execution, not an unlimited worker or an automatic replay queue. Cron/bridge callers without the browser header retain their previous synchronous contracts.

## Query and transport changes

- Plate register lists/details/source metadata and dispatch status, entries, pipeline, fetch history and source/detail reads use the interactive pool without global index bootstrap. PDF preview metadata also skips bootstrap. Source GridFS downloads avoid unrelated index setup.
- Dispatch status/list/history and plate-list queries use the existing shared interactive scheduling budget. Pending/saved history, totals, fields and pagination remain intact.
- Plate matching presents twelve rows per browser batch, matching one AI suggestion batch, instead of requesting up to one hundred rows before presenting results.
- Plate imports and dispatch line routes explicitly allow a 300-second platform budget for their existing work.
- Dispatch ERP transport now bounds response-body transfer as well as response headers. A timed-out GET is classified as a lookup failure; timed-out writes retain their unknown-outcome marker. Neither write is automatically retried.

## Validation and limits

Mocked integration tests exercise all five deferred routes, acknowledge-before-work behavior, atomic single execution, owner isolation, successful and failed results, interrupted status, browser cancellation, status-only retries and denied off-origin polling URLs. A transport regression test stalls the dispatch response body and verifies deadline enforcement and preservation of unknown write outcomes. Existing PDF page, plate mapping/review and dispatch review/posting regressions also pass.

Final full regression: 1,031 tests, 1,027 passed, zero failed and four skipped. Production build and lint pass. No paid AI request, ERP posting, source-data deletion or hosted deployment was performed. Authenticated hosted end-to-end latency and platform background execution still require deployment verification. Genuine provider, database, network or platform outages remain possible; deadlines are kept bounded rather than removed or failures reported as successes.
