# Dispatch reconciliation changes — 10 November 2026

Scope starts on **1 April 2026**, using the Tally voucher DATE. ALTERID remains the change checkpoint; sourceUpdatedAt and updatedAt remain operational timestamps, not business-date ordering keys.

## Findings and changes

- The lightweight Tally index previously selected vouchers without a document-date cutoff. The bridge now skips pre-April vouchers before fetching their full details, and sorts eligible index entries by voucher date before detail reads. The index is bounded at 100,000 eligible vouchers. Detail reads retain the existing 20-voucher limit, byte limits and adaptive retry splitting.
- Older bridges uploading pre-April documents receive an exact-count acknowledgement without storing or evaluating those documents. Such vouchers use the existing alreadyKnownDocuments receipt bucket for wire compatibility.
- Entries, review lists, progress, received-data pushes, daily reports, sequence reports and received-item history exclude pre-April documents. Existing stored history is retained; no historical records were deleted. Received-item history now sorts by document date; operational run and audit logs retain event timestamps.
- Maintenance previously processed at most six lines per sync (two passes of three). It now processes up to six lines per request and continues for up to 100 passes, stopping when no matching or posting work is returned. Unresolved retry cases have a five-minute evaluation cooldown. Maintenance evaluation/post selection sorts by voucher date, with stable tie-breakers. Database indexes support processing and received-item date ordering.
- Identical reconciliation item snapshots no longer trigger redundant item updates and ingestion audit writes. Source changes and mode changes still update the item, and write history remains protected.
- Received-data pushes evaluate up to three independent item lines concurrently, awaiting the entire group before posting. Voucher locks, strict document identity, duplicate checks, write intent and ERP verification remain required. Delivery-note dependency ordering remains ahead of invoices.

## Automatic writes and activation

Live clean records retain automatic posting when configured. Report-only reconciliation remains report-only. Its existing **Push clean received records** action runs the clean-record queue automatically after starting it; ambiguous records and uncertain previous writes remain held. This change does not turn report-only imports into unattended ERP writes.

Deploy the application and update/restart the Tally computer with the rebuilt `release/paras-tally-bridge` folder (bridge version 1.0.10). No hosted deployment, installed bridge replacement or live ERP write was performed here.

## Validation

Full suite: 1,121 tests, 1,117 passed, four skipped, zero failures. ESLint passed. Regression coverage includes the April boundary, document-date ordering independent of fetch time, legacy bridge receipts, unchanged-source writes, maintenance retry selection and queue draining beyond two passes. Local mock HTTP tests verify transport and source checkpoint behavior.

Actual hosted Mongo, Tally and ERP latency was not benchmarked. The findings explain structural queue and round-trip costs; they do not establish a measured end-to-end speedup in production.
