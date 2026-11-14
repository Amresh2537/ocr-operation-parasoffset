# Automatic dispatch posting

Verified on 14 November 2026 at 10:54 PM IST. Automatic posting is enabled for the configured company. The macOS LaunchAgent `com.parasoffset.dispatch-auto` is running with a fresh database heartbeat. The last checked historical run had processed 139 of 2,493 vouchers, posted 2 item lines and held 291 item lines, with 0 processing errors. These are progress snapshots, not completion totals.

The worker runs independently of the browser, retries after connection errors, and resumes saved work. It requires this Mac to be awake, the user session to be logged in, and MongoDB and ERP to be reachable. Earlier connection failures are retained in the logs. This is a local service; hosted deployment has not been performed.

Every new batch rechecks company authorization, source identity, matching, allocations, quantities and existing ERP transactions. Uncertain writes require verification before further writes. Independent matched items may proceed alongside held siblings; linked invoice allocations still require complete reconciliation.

- [Record-by-record reasons and corrections](ENTRY-REASONS.md): invoice/DN, date, JOB, product, quantity, unit, status, all blockers, missing fields and corrections.
- [Machine-readable entry evidence](entry-reasons.json): 5,822 source rows; 649 recorded, 3 queued, 4,887 blocked, 208 charge/context lines, 75 held source-state records at the report snapshot.
- [Live heartbeat and queue check](live-verification.json).

The report is a snapshot. The board computes reasons from current records when loaded. Concurrent processing can cause version-guarded report updates to skip changed rows; the worker/API continues to use current row state.

Validation: 355 dispatch/source checks passed, lint passed, production build passed. Code remains local.

Read-only live check: `node scripts/check-dispatch-automation-readonly.mjs`.

Refresh database reasons and export (ERP read-only): `node scripts/refresh-dispatch-reasons.mjs`.
