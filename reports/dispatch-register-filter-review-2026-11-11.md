# Dispatch register filter review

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
queue remains restricted to pending states even if a completed-state option is
selected. States absent from live data are also covered with synthetic tests.

Live checks made zero database mutations and no bridge/ERP calls. No Tally
receiving settings were changed. Changes are in the local project; the hosted
application was not deployed or tested through a browser during this review.

Detailed live results: `dispatch-register-filter-verification-2026-11-11.json`.
