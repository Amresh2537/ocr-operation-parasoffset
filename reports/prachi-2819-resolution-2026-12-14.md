# Prachi invoice 2819 and delivery 1536 resolution

Verified live on 14 December 2026 using the corrected local automatic received-voucher queue. Scope: JC 1483 / S.No. 2845, UKG LITERACY SKILLS (MRP. 300), ERP order 2178. Other items on DN 1534 are outside this resolution.

| Record | ERP ID | Additional physical quantity | Invoice value |
| --- | --- | ---: | ---: |
| DN POPL/1534/26-27 (existing) | 4380 | 5,200 | — |
| DN POPL/1536/26-27 | 4450 | 5,200 | — |
| Invoice 2819/2026-27 | 4451 | 0 | ₹177,688.00 |

ERP readback verifies both delivery records carry invoice 2819/2026-27. The invoice request links DN IDs 4380 and 4450 and has effectiveQty 0. Item balance: dispatched 10,400, pending 0. ERP challan workflow status remains Unmapped; no mapping/receipt status or production job-close state was fabricated.

The correction distinguishes separate business DN and explicit challan identities instead of blocking equal JC/S.No/quantity on different deliveries. A verified unique FMS/order match uses the ERP order's customer label even where the FMS label omits a location suffix. Normal ERP duplicate, capacity, locking and readback checks remain in force.

One invoice preflight encountered a read timeout before write. The retry posted billing only; the already verified delivery was not resent. No other vouchers or company-wide settings were changed.

Validation: 854 dispatch tests passed, 1 skipped; ESLint and git diff whitespace checks passed. New end-to-end regression covers equal deliveries, linking both transaction IDs, zero-quantity billing, retry idempotency, shared challan rejection and insufficient capacity.

The transaction is resolved in live ERP. Continuous hosted processing requires deployment of the code changes; no deployment was performed in this task.
