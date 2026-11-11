# ERP posting repaired and verified

At **22:10:52 IST on 11 November 2026**, the application's normal authorized
automatic-received queue posted a new dispatch and verified it with fresh ERP
reads. The queue was invoked for this specific received voucher to validate
the repair; this was not a synthetic voucher or a direct ERP write bypass.

| Field | Verified value |
| --- | --- |
| Tally voucher | POPL/353/26-27 |
| Challan | 11676 |
| New item | GREEN LAM MINI SHADE CARD |
| New quantity | 6,000 |
| ERP JOB / dispatch order | 1068 / 1666 |
| New ERP transaction | **3316** |
| Application result | **POSTED**, fresh strict ERP readback complete |
| ERP POST requests in this validation | **1** |
| Existing sibling | MIKASA 1MM SHADE CARD, quantity 7,500, transaction 1241 |
| Existing sibling result | ALREADY_RECORDED; never resent |

Evidence: `dispatch-posting-repair-evaluation-2026-11-11.json`,
`dispatch-posting-repair-result-2026-11-11.json`, and the updated
`dispatch-automatic-posting-confirmation-2026-11-11.json`. A separate fresh
verification after posting again found transaction 3316 with the exact
challan, document, JOB, product, party, date and quantity.

## Application fixes

- JOB-only order matching no longer requires an FMS record when no serial was
  printed. A printed serial still requires FMS evidence. Job-card display
  metadata is fetched only when no dispatch orders were found.
- Client order searches combine the complete label, its comma-free base and
  Book/Books spelling alternatives. An old full-label match cannot hide newer
  orders under the base company label. Matching preserves the other brand and
  location words.
- Complete printed product title lines are recognized separately from packing
  and ISBN lines. Exact title identity preserves numeric grades and editions.
  Unique client/product identity and live quantity checks remain required for
  an automatic missing-JOB resolution.
- Existing delivery lines can reconcile without a currently open ERP order
  when document, challan, party, date, quantity and printed product evidence
  agree. The allocation must be unique against both ERP transactions and other
  source lines. The only permitted additional product words in ERP are size
  annotations such as `1MM`; omitted grades, colour variants and conflicting
  printed dimensions cannot use this rule. Verified existing payloads are
  retained for sibling duplicate checks and later linked invoices.
- A line temporarily held by a concurrently reconciling sibling is rechecked
  once after the voucher evaluations settle. Other blocking flags remain held.
- The earlier dashboard status optimization remains: measured local polling
  fell from 6–8 seconds to approximately 0.3–0.44 seconds.

No source quantity, document date, explicit JOB or manual quantity exception was
invented to obtain this result. The existing saved company authorization,
write switch, voucher claims, durable write intent, duplicate checks and strict
post-write verification all applied. Bridge files/settings were not changed.

## Validation and operation

Full regression suite: **1,241 tests, 1,237 passed, four skipped, zero failed**.
The final stricter dimension/grade guard and partial-voucher tests also passed.
ESLint and the production webpack build passed. The local server was reloaded
with the posting repairs. Interrupted historical steps retain the existing
ten-minute recovery protection rather than having their claims forcibly reset.

The separate historical queue had reached 405/863 at the post-repair live
check. Its posted counter is separate from the targeted repair queue, which
completed with one newly posted line. Global automatic POSTED audit count is
now one and fresh verification reports `confirmedNewAutomaticPosting: true`.

Real quantity/JOB/document conflicts in other source records still require
reconciliation; successful posting of this voucher does not establish that all
other received records are correct. Windows Tally collection remains outside
this change, as requested.
