# Project review — 22 December 2026

The review found and fixed two additional dispatch behavior bugs and one lint configuration issue. The earlier completed-count fix remains included in the working tree. These are local changes; no hosted deployment was performed.

| Finding | Effect | Fix and evidence |
| --- | --- | --- |
| Learning-rule changes did not invalidate pending evaluations | A newly taught, replaced, disabled or updated MCP learning rule could leave existing pending work under its previous evaluation | Request the existing policy recheck after successful learning-rule changes. Tests cover creation, replacement, disabling, unchanged-rule idempotency and exclusion of attempted/completed/unrelated work. |
| Approved source buyer labels were used directly for ERP alias lookup | `Om Book International` and the approved Dreamland label returned “Client not found” even though their canonical ERP customers existed | Retry only the explicitly approved canonical customer after HTTP 404. Fresh ERP reads verified both labels. Unknown buyers, authentication failures and unrelated canonical responses remain rejected. No ERP aliases or customer records were created. |
| ESLint scanned local generated/downloaded output | A downloaded ERP UI bundle produced 34 errors and one warning, obscuring project-source results | Ignore output, outputs, release and backups directories. Full lint completed with zero errors and warnings across 819 included files. |
| Completed overview retained the pending-only visibility filter (fixed earlier in this session) | Hiding successful rows also forced completed counters to zero | Drop the visibility filter from completed-context counts while retaining business filters. Regression tests pass. |

Validation completed:

- Full application suite: 2,035 tests; 2,030 passed, five skipped, zero failures.
- Bulk-recheck runner tests, including the subsequently added code-revision resume case: four passed.
- Full ESLint: zero errors and warnings. The subsequent runner-only edits also passed targeted lint and syntax checks.
- Next.js production build: passed.
- Fresh ERP GET checks: both approved canonical buyer lookups passed.
- Production configuration checker: did not pass with this local environment because the Google callback is HTTP localhost. This is a local development callback; hosted production configuration was not verified or modified.

The full dispatch recheck was restarted to load these fixes. It retains the original scope of 5,968 eligible lines / 2,912 vouchers, with 150 excluded lines requiring separate reconciliation or carrying existing write/ERP identities. Previous-code results remain in its journal and are not counted as current-code checks. Current progress is in `output/full-dispatch-recheck-1797922060152/status.json`.

The rechecker updates application matching/review metadata and blocks ERP HTTP writes. The separately authorized automatic-posting worker remains responsible for final checks and posting within its saved scope. Source gaps, ambiguous allocations and unresolved ERP customer records can continue to hold entries; successful tests do not establish that every held business record can be posted.
