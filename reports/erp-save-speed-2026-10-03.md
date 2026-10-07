ERP save review and speed work — 3 October 2026 (Asia/Kolkata)

Step 0 was completed before changing source code. The working tree already contained extensive tracked and untracked work from the previous session; it was preserved, with no commit/reset/stash. `git status`, diff statistics and the existing implementation were inspected. Baseline diff was also captured locally for comparison.

Baseline full suite: 270 tests, 261 passed, 6 failed, 3 skipped. Three additional local mock-server failures occurred in the restricted sandbox and passed outside it. Lint and `npx next build --webpack` passed. No live ERP request or extraction was run.

| Item | Code present at Step 0 | Existing focused evidence | Status |
| --- | --- | --- | --- |
| 1. Qty above pending | Warning plus new bound confirmation and explicit override; stale, expired and wrong-reviewer confirmation rejects; excess in entry/audit/report | `phase10-save`, `quantity-guard`, `live-learning-report` | Mock verified |
| 2. Matching Job No, conflicting name/party | Resolution note required; identity-bound note, actor and time persisted | `phase10-save`, `review-workflow`, `client-feedback` | Mock verified |
| 3. Lamination | Only AUTO #12 eligible, MANUAL #48 excluded; missing operation fails without creating anything | `client-feedback`, `phase10-save` | Mock verified |
| 4. SCODIX | Requested spelling aliases map to SCODIX; dotted Spot U.V. is never auto-selected | `operation-matcher`, `client-feedback` | Mock verified; client meaning pending |
| 5. Missing operation | Suggestions require approval; page operation action and missing-source banner exist | `page-operation`, `source-operation`, `client-feedback` | Mock verified; browser presentation unverified |
| 6. Duplicate | JC+operation+qty+date, machine ignored; local index/lookup and scoped ERP completion check; prior saver/time/ID in reason | `production-duplicate`, `phase10-save`, `review-workflow`, `live-trial-history` | Mock verified; real Mongo index and ERP behavior unverified |
| 7. Aliases | Party/machine/operation suggestions with group and party scope; party aliases visible on rules screen | `learned-rules-store`, `live-learning-report` | Mock verified; browser presentation unverified |
| 8. Shift | Missing source shift defaults to Day with note; explicit Night remains Night | `client-feedback`, `printing-komori-night` | Mock verified |

The six baseline failures were stale test integrations/expectations: four review mocks omitted `selectedCard`, the synthetic Spot U.V. fixture still expected auto-selection, and the lamination test reached the newer identity-resolution guard before its intended operation check. Fixtures were corrected without weakening production guards. The corrected baseline passed 267/270, zero failures, three optional tests skipped. Existing item 1 UI wording incorrectly described over-pending as blocked; it now describes fresh confirmation plus explicit override.

Item 9 implementation

- `production_save_attempts` retains measured validation, duplicate lookup, write, readback and total ms for success, blocked and uncertain outcomes. Initial in-progress records include timing fields marked unverified until finalized. Skips record explicit zero-duration stages before save execution. Interrupted attempts are marked with unverified timing status.
- Approval prevalidation/fingerprinting already existed and is reused. Valid approval cache (60 seconds, unchanged source) bypasses repeated machine/operation master lists and learned-rule reads. Fresh operation detail and fresh JC GET run concurrently; closed/changed JC identity is rejected. Expired/changed cache follows full validation rather than bypassing safeguards.
- New authenticated `/api/entries/save-queue`: POST persists queue acceptance before responding 202; Next.js `after` runs the worker. GET exposes durable row states and per-batch/per-row progress. Queue records persist actor ID and confirmation data, never credentials or session cookies.
- UI save/bulk save enqueue rather than wait for ERP completion. Saving... remains until readback settles. Saved requires completion readback; uncertain writes show Needs Verify. Polls obtain save state directly, without invoking extraction or adding work to Drive/OAuth/PDF preview handlers.
- Three Mongo-backed queue slot locks cap queue execution across workers. A JC+operation lock covers validation through readback for every save path. Legacy bulk save also schedules rows by JC+operation with concurrency three. Machine, qty and date do not split this serialization lock.
- Entry review/reject/page-operation updates cannot mutate queued/running rows. Changed approval fingerprints block queued saves. Quantity challenges persist and require a new explicit single-row confirmation; expiry and fresh ERP state are checked at execution.
- Reload reconstructs queue state from Mongo; browser closure does not own the running server callback. Interrupted writes are never automatically resent. Worker recovery reconciles known verified completions, flags durable uncertain intent for verification, and repairs incomplete queue-row mirrors.
- A worker drains for up to 240 seconds inside the 300-second route budget. Jobs beyond that window remain durable and resume on an authenticated queue-resume request. A killed server is not an always-on worker: queued work resumes when the reviewer returns; interrupted in-flight work waits for lease expiry/reconciliation, up to ten minutes. No claim is made that all offline jobs continue indefinitely after a server termination.

Session source changes

- `src/lib/save-queue.mjs` — durable job lifecycle, worker, recovery and snapshots.
- `src/lib/save-lock.mjs` — shared operation and queue capacity leases.
- `src/lib/operation-save-pool.mjs` — operation-aware legacy bulk scheduling.
- `src/lib/pdf-save.js` — operation lock, queue ownership, authenticated server context, initial timing state.
- `src/lib/erp-entry.js` — fresh JC validation even on cache fast path.
- `src/lib/save-eligibility.mjs` — duplicate queue submission guard.
- `src/lib/mongodb.js` — queue indexes.
- `src/app/api/entries/save-queue/route.js` — authenticated enqueue, status and resume API.
- `src/app/api/entries/bulk-save/route.js` — serialized operation pool.
- `src/components/Dashboard.js` — nonblocking queue submission, durable progress and warning handling.
- `src/app/api/entries/[id]/review/route.js`, `src/app/api/entries/[id]/reject/route.js`, `src/app/api/entries/page-operation/route.js`, `src/lib/page-operation.mjs` — mutation guards during queue execution.

Tests added/updated

- `tests/save-queue.test.mjs` (9): queue persistence/reopen, duplicate enqueue, three global workers, same-operation serialization, crash recovery/no replay, quantity challenge, source-change block/audit, actor isolation, leases, older active jobs, mirror repair.
- `tests/save-queue-integration.test.mjs` (5): actual approval route, queue route, save implementation, readback/timeout/no-readback, durable challenge/override, non-live and auth/input guards. Only ERP/Mongo/auth/after boundaries are injected.
- `tests/operation-save-pool.test.mjs` (1): three-worker legacy bulk pool with same-operation serialization and per-row outcomes.
- `tests/helpers/memory-save-db.mjs`: Mongo-like atomic in-memory queries/updates/duplicate locks for queue tests.
- `tests/helpers/phase10-module-loader.mjs`: mock `next/server` after boundary.
- `tests/phase10-save.test.mjs`: lock-aware mocks and fresh-card/cache regressions.
- `tests/review-workflow.test.mjs`, `tests/pdf-fixtures.test.mjs`, `tests/phase8-canonical.test.mjs`: corrected baseline fixtures.

Stage timing report (mock only)

| Scenario | Queue acceptance ms | Validation ms | Duplicate ms | Write ms | Readback ms | Total ms | Outcome |
| --- | --- | --- | --- | --- | --- | --- | --- |
| verified | 3 | 2002 | 2001 | 6501 | 3503 | 12011 | SAVED |
| timeout | 1 | 2003 | 2002 | 6502 | 0 | 8507 | VERIFICATION_REQUIRED |
| no-readback | 1 | 2002 | 2001 | 6502 | 3501 | 12008 | VERIFICATION_REQUIRED |

Injected slow delays: fresh JC 1,500 ms, fresh operation/duplicate detail 2,000 ms, POST 6,500 ms, readback 3,500 ms. Approval happened before queue acceptance. Validation and duplicate duration overlap; their sum is not total elapsed time. Total excludes queue wait and final timing-audit update. Fast mocked and realistic-delay mocked JSON evidence is in `reports/save-speed-mock-2026-10-03.json` and `reports/save-speed-slow-mock-2026-10-03.json`. Existing cold/warm delay profiles were also rerun under `PHASE10_SLOW_MOCK=1`; those generated mock artifacts remain in `docs/client-feedback/save-profile-cold.json` and `save-profile-warm.json`.

Validation

- Final full suite: `PHASE10_SLOW_MOCK=1 npm test` — ℹ tests 286; ℹ pass 285; ℹ fail 0; ℹ skipped 1. The one skipped test is the explicitly disabled real Mongo integration..
- Lint: `npm run lint` — passed, no warnings/errors.
- Build: `npx next build --webpack` — passed, queue API included.
- `git diff --check` — passed.
- `.env.local` — unchanged (SHA-256 equality checked without printing its contents or digest).
- Local Next.js 16.3.5 route/after documentation was read before implementation.

Tested versus unverified

Tested: injected/mock routes and save pipeline, source guards, duplicate checks, fresh state/closed-card check, exact readback completion validation, unknown outcome/no replay, warning actor/expiry binding, three workers/operation serialization, durable queue data and simulated server interruption/reopen, stage timing persistence, lint/build.

Unverified: live ERP timing and writes/readback; real Mongo queue/index durability and multi-process/server-restart deployment behavior; browser end-to-end interaction/refresh/close; hosting adapter support for after and runtime limits. Actual Mongo integration was intentionally not enabled. No live ERP write, AI/OpenAI extraction, actual PDF preview, Drive action, OAuth flow or credential printing occurred in this session.

Client/ERP-dependent decisions (all unverified)

1. Spot U.V. vs SCODIX: keep dotted Spot U.V. manual pending client confirmation; requested undotted aliases continue to SCODIX. ERP may contain separate SCODIX and SPOT UV operations.
2. Multiple components on one JC (Ludo Box / Bingo Game Box): ERP/component-specific matching correctness still needs real source and ERP confirmation.
3. Same-date Day/Night, same job+operation+qty: current duplicate key ignores shift and blocks it; whether both should be allowed needs client policy confirmation.
