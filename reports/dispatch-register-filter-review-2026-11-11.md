# Dispatch register filter review

## Latest recheck

Re-ran all 35 read-only database checks against 2,376 dispatch lines and all 27
filter/query/component tests. All passed. This recheck made no application code
changes, database mutations or ERP calls.

Verified invoice/item searches, client, job number (including labelled and
zero-padded jobs), combined filters, inclusive date bounds, every status option,
both date orders and every page in each order. Component tests also passed for
voucher/job grouping, Clear filters, pagination reset and stale responses.

Current database counts: 1,975 review required, 342 already recorded, 8 errors
and 51 source changes. There are no POSTING or VERIFICATION_REQUIRED rows, so
the screenshot's "ERP verification / in progress" filter correctly returns 0.
This filter describes ERP write outcomes; background rule checks do not belong
to those states. Date filters use voucher dates; available voucher dates shown
in the live dashboard are 1 April through 13 June 2026.

Live browser state was inspected, but the user navigated during interaction;
the complete interactive browser filter sequence was not performed. Rendered
component handlers and live database queries were verified separately.

The sections below describe the earlier implementation review and its checks.

Checked invoice/item search, client, job number, document-date bounds, both date
orders, status, voucher/job grouping, Clear filters and pagination.

## Fixes

- Document search now includes linked delivery notes, job and lot references.
  The recent-row fallback and server query use the same literal search fields.
- Job lookup accepts `JOB CARD`, `JOB NO.`, `JOB CARD NO.` and `JC` labels,
  including leading zeros, without matching partial numeric jobs. A label with
  no number does not become an empty regular expression matching every row.
- Clear filters also restores newest-first ordering and voucher grouping.
- An evaluated selected row cannot bypass the active status filter.
- Pagination clamps to the last available page if background processing removes
  the page being viewed; the client adopts the corrected page number.
- Live verification reproduced MongoDB's 32 MB sort-memory error while sorting
  the full register. The page query now replaces each working record with small
  sort keys before sorting, then loads projected details for only the selected
  page via `_id`. ERP candidates remain available in selected-entry details.

## Verification

- 35 read-only live database checks passed against 2,252 dispatch lines:
  literal searches, client/job combinations, every displayed status, inclusive
  document dates, April cutoff and both date orders.
- All pages in both date directions matched the complete sorted ID sequence;
  no missing or duplicated entries across pages.
- 1,201 automated tests passed, 4 skipped, 0 failures (1,205 total).
- ESLint, production webpack build and `git diff --check` passed.
- Component tests exercise actual rendered filter handlers, request parameters,
  page reset, Clear filters, grouping, date order and late cancelled responses.
- A legacy completed-request assertion in `pending-work-ui.test.mjs` was updated
  to the detached transport contract introduced by the AbortError fix; that UI
  suite and the final full regression run pass.

Job grouping intentionally applies to the current page, as stated in the UI.
Date ranges and ordering use `voucherDate`, never the fetch timestamp. Review
queue defaults to pending states; an explicit completed-state option replaces
that default and displays matching history. States absent from live data are
also covered with synthetic tests.

Live checks made zero database mutations and no bridge/ERP calls. No Tally
receiving settings were changed. Changes are in the local project; the hosted
application was not deployed or tested through a browser during this review.

Detailed live results: `dispatch-register-filter-verification-2026-11-11.json`.
