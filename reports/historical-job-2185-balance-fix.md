# Historical JC 2185 / S.No. 4135: conflicting dispatched quantities

Read-only verification of the configured ERP and imported Entries confirmed:

- Invoice `56/2026-27`, date `2026-04-07`, challan `10989` has an existing ERP
  transaction `706` for `TAG WILD MUSK`, JC `2185`, quantity/effective quantity
  `48,000`. It must not create another physical dispatch.
- Previous-year FMS entry `4405`, S.No. `4135`, dated `20/03/2026`, has no
  job-card database ID. Its order quantity is `51,000`, but its raw FMS
  dispatch quantity is `0`.
- ERP dispatch order `452` for that same historical item reports `51,000`
  ordered, `48,000` dispatched, and `3,000` pending.
- The legacy `/api/dispatch/pending` balance projected the raw FMS zero, so
  the application summary disagreed with both order and transaction history.
- The imported source row still held JC `2187` and no S.No., in
  `REVIEW_REQUIRED`, with customer-mapping/duplicate-review flags. The draft
  `2185 / 4135` selection in the screenshot had not been persisted. Preview is
  read-only and therefore does not remove a row from the pending register.

The correction reads historical item balances from one exact dispatch order,
matching legacy job identity, customer and product and checking that order,
pending and dispatched quantities reconcile. Ambiguous/inconsistent orders
fail closed. Historical items with no dispatch order retain their native
pending projection, still subject to the independent ledger check. Current
jobs continue using the existing ERP form aggregate.
The manual planner still independently compares the balance to complete
transaction history. It never replaces a conflict with a guessed total.

If those sources disagree, cumulative quantities are displayed as **Not
verified**, with both source totals and a blocked confirmation, rather than
presenting `0` as a verified dispatched balance. An existing transaction found
under a hold is labelled as requiring verification instead of confirmed success.

The existing-record confirmation path now persists the reviewed JC/S.No.,
selected order and previous-year item proof along with `ALREADY_RECORDED`.
The immutable original JC remains available as source evidence. This path
records no new ERP dispatch and does not patch the existing transaction.

A fresh read-only preview against this live case after the code correction
returned `ALREADY_RECORDED`, `canSubmit: true`, ordered `51,000`, already
dispatched `48,000`, additional physical quantity `0`, remaining quantity
`3,000`, transaction `706`, and no issues. No live record was updated by this
investigation. After deployment the reviewer must select/confirm JC `2185`,
S.No. `4135`, the previous-year item, and **Confirm existing record**. The
`3,000` is remaining order quantity; it does not mean this `48,000` invoice
still needs entry. The invoice belongs to FY 2026–27 by document date even
though the job is from FY 2025–26.
