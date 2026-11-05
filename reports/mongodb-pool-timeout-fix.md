# MongoDB pool timeout follow-up — 5 November 2026

The screenshot reports connection checkout timeout. Earlier development logs contain MongoWaitQueueTimeoutError, and later logs also contain MongoServerSelectionError. The latter can indicate unavailable database/network infrastructure; application scheduling alone cannot guarantee its elimination.

Application pressure found during review:

- Cold index bootstrap eagerly started every index operation at once. Promise.all could reject while other operations continued, permitting subsequent bootstrap attempts to overlap that remaining work.
- Each historical workspace read started up to six full-data queries. Concurrent requests multiplied this demand; browser cancellation was not propagated to their Mongo cursors.

Changes:

- Index setup runs two lazy tasks at a time. It stops scheduling after failure, drains active tasks, then permits another attempt. Writes still await the existing unique/index protection.
- Workspace reads share a per-process background budget of two active queries, independent of a three-query interactive budget. Full-data cursor batches are limited to 100 documents. Results retain every row and the original newest-first ordering; batch failures never return partial success.
- Group page and workspace requests propagate AbortSignal. Cancelled queued work is removed, active cursors receive cancellation, and failed batches abort their siblings. Legacy full group-list reads also receive cancellation.
- Known Mongo connection/pool failures return a sanitized 503 with a stable reason code. Shared client requests, including By group, retry a qualifying GET once within the original deadline. POST/PUT/DELETE are never automatically replayed.
- Existing separate interactive/background clients and warm group reads remain in place.

Verification:

- Full regression run: 1,023 tests, 1,019 passed, zero failed, four skipped. Dedicated cancellation/deadline tests also pass.
- Lint passes on changed application and test files. Production webpack build passes.
- Read-only configured database connection and ping outside the restricted sandbox: 504 ms. The same sandboxed attempt could not reach the database; this was not treated as evidence of a live infrastructure outage.
- No live ERP posting, paid AI request, source-data deletion or database reset was performed. No hosted deployment was performed. Authenticated end-to-end browser load under sustained concurrent traffic remains unmeasured for this revision.

The limiter budget is per process, not a distributed MongoDB cluster admission controller. Deployment instance counts and genuine network/database outages can still affect availability.
