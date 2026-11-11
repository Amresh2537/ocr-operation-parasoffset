# Hosted dispatch fixes — 11 November 2026

The user asked to complete pending dispatch work, then explicitly excluded bridge changes. No bridge files, installed bridge settings, source watermarks, live business records, or environment secrets were changed in this task. The checkout already contained earlier bridge changes; those were left in place.

## Implemented

- Targeted ERP job/order lookups avoid downloading all client orders when an explicit job or an FMS-derived order set is available. An empty targeted lookup still falls back to the client search. ERP transaction verification remains fresh.
- Server normalization recovers complete per-item description blocks, PO, challan, JOB and S.No evidence from the XML sent by existing bridges. Stored rows can recover item evidence during evaluation without fetching Tally again. Explicit conflicting values are preserved.
- Exact printed product titles can disambiguate orders within an explicit JOB, preserving grade/edition numbers such as History 6 versus History 7. Multiple identical candidates remain held; quantity, duplicate and document checks still apply.
- Repeated automatic evaluations with identical state, flags and payloads refresh their row without duplicating audit events. Explicit user reviews remain logged. No old audit history was deleted.
- An administrator can enable hosted automatic clean writes from the Daily dashboard. This is separate authorization to use the existing strict received-data push mechanism for stored records, including report-only imports; source import flags remain intact.
- Current-day and historical processing use separate durable queues. A blocked historical ERP call does not block the current queue. Both enforce the April cutoff, source snapshots, voucher locks, previous-attempt checks, duplicate checks and post-write ERP verification.
- Processing runs after upload/maintenance responses, so matching does not delay source acknowledgements. A separate authenticated scheduler endpoint and GitHub workflow continue processing without an open browser or new source upload.
- Disabling automation revokes its generation. The writer checks authorization again after duplicate lookup, before sending the ERP request. An overlapping trigger does not verify an actively processing voucher.

## Validation

- Full suite: 1,158 tests; 1,154 passed, four skipped, zero failures.
- Regression coverage includes independent current/history queues, report-only authorization, company isolation, stop during duplicate lookup, active-worker exclusion, fresh transaction reads, old-bridge XML recovery, title/grade disambiguation and cron authentication through the workspace proxy.
- ESLint, production webpack build and whitespace checks passed.
- Browser verification was unavailable: browser access to both Vercel and the local application was denied. No UI activation or production deployment was performed.

## Activation still required

1. Deploy the hosted app changes. Deployment was blocked by denied Vercel browser access; no alternative deployment path was attempted.
2. On that server, configure the exact `TALLY_COMPANY_NAME`, the existing ERP credentials and `DISPATCH_WRITE_ENABLED=true`.
3. In the Daily dashboard, enable **Automatic clean writes** as a dispatch administrator. This starts hosted processing with strict checks.
4. For processing between source requests, configure repository secrets `DISPATCH_AUTOMATION_URL` and `DISPATCH_AUTOMATION_SECRET` and enable the supplied `dispatch-automation.yml` workflow. The secret must match the server's `CRON_SECRET` of at least 32 characters. Existing PDF automation URL/secret names are supported as fallbacks. GitHub schedules can be delayed.

## Still outside the completed scope

The hosted workers process received source data. They cannot fetch the Windows computer's Tally directly, install independent source-fetch workers in an old bridge, or establish that all April-to-current vouchers have arrived. Current fetch/backfill concurrency and Tally export speed therefore remain unverified while bridge changes are excluded. Ambiguous business records and changed posted records remain held; this task does not declare every existing review flag resolved or promise an end-to-end production speedup before deployment and measurement.
