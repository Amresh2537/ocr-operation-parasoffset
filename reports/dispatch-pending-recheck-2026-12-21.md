# Pending dispatch recheck — 21 December 2026

The user requested a fresh check of five ERROR entries and sixteen VERIFICATION_REQUIRED entries. The normal evaluator ran with `autoPost: false`; existing attempts used the verification-only service. No ERP POST/PATCH, replacement dispatch, source-quantity edit or retry of an uncertain write was sent. Application verification states were refreshed.

## Verification defect corrected

Matching rate snapshots such as `15.65/Nos` were rejected because numeric comparison produced NaN. Rate comparison now accepts two explicit, matching unit bases with equal numeric rates. Different units, per-piece versus per-hundred rates, bare versus unit-bearing rates and malformed values remain unequal. Quantity, money, JOB, order and buyer checks retain their existing behavior.

Five existing writes were confirmed without resending them:

| Invoice | Existing ERP ID | Result |
| --- | --- | --- |
| 87/2026-27 | 4524 | POSTED |
| 370/2026-27 | 4544 | POSTED |
| 436/2026-27 | 4546 | POSTED |
| 441/2026-27 | 4545 | POSTED |
| 832/2026-27 | 4453 | POSTED |

## Eleven writes remain locked pending verification/correction

| Invoices | Fresh finding |
| --- | --- |
| 2179, 2216, 2294, 2681, 2830 | Matching transaction checks reach the item-balance stage, but ERP's selected item balance is missing or ambiguous. No balance or allocation was guessed. |
| 831, 572 | Existing transaction matches, but current JOB dispatched quantity does not satisfy the saved verification expectation. |
| 2887 | ERP #4538 remains a non-billable DN, with no invoice number and zero billing values; the planned invoice attachment is not verified. |
| 2565 | ERP #3660 has the invoice number and values but remains `isBillable: false`. |
| 2740 | ERP invoice-number search returns other products, each quantity 1,000, rather than the attempted 660-unit SINGHAL SWEETS box. |
| 2452 | Exact invoice-number search returns no invoice row; the uncertain attempt remains locked. This does not establish that a resend is safe. |

Some historical invoice numbers also return ERP rows under different JOBs. Confirmation of a specific saved attempt is not a reconciliation of every historical allocation on that invoice. No such historical rows were edited or removed.

## Five technical errors now have concrete review reasons

| Invoice | Fresh reason; state REVIEW_REQUIRED |
| --- | --- |
| 1746 | No verified ERP item resolved. |
| 1711 | Challan 993 is also used by invoices 1712 and 1708. |
| 1532 | Challan has a materially different dispatch date. |
| 1881 | Applicable financial year / JC 1072 / S.No 2224 finds no FMS item. |
| 2842 | Requested 10,477 against an allowed FMS quantity of 10,400. |

Evidence: `dispatch-pending-before-rate-fix-2026-12-21.json` preserves the first check of all 21 records; `dispatch-pending-recheck-2026-12-21.json` records the verification pass after the rate fix. At completion of that pass, VERIFICATION_REQUIRED decreased from 16 to 11 and the original five ERROR entries had moved to review holds.

Validation: 1,988 full-suite tests passed, zero failed, five skipped. Targeted regressions confirm rate-unit matching without lifting item, quantity, unit-basis or invoice-value checks. ESLint passed for the changed code and verification script.

Final live snapshot at 11:30 UTC: the original 21 rows comprise 5 POSTED, 11 VERIFICATION_REQUIRED and 5 REVIEW_REQUIRED. The single scheduled worker was reloaded after its batch completed with no active ERP document write locks. PID 29176 reported a fresh PROCESSING heartbeat with no last error. Final evidence is saved in `dispatch-pending-final-status-2026-12-21.json`.
