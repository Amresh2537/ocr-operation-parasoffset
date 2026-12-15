# Fresh auto-post blockers — 15 December 2026

Five previously held source rows were re-evaluated through the normal application evaluator, with fresh ERP reads, strict document checks and `autoPost: false`. Saved diagnostic state was refreshed. No ERP POST/PATCH, quantity approval, billing correction or source-value edit was sent by this diagnosis. Detailed JSON evidence is under `output/autopost-blockers-2026-12-15/`.

## Entry-specific findings

| Voucher | JC / S.No. | Fresh reason | Resolution required |
| --- | --- | --- | --- |
| 1300/2026-27 | 671 / 1308 | No unique FMS item in the voucher's applicable financial year; found zero. | Confirm the correct source JC/S.No and ERP financial year. A prior-year item requires explicit identification rather than selecting an unrelated current-year order. |
| 1328/2026-27, outer carton | 664 / 1540 | Quantity 1,050 already exists as ERP #2795. ERP rate/value are zero; source rate is 11 and source item amount is 11,550. | Review and correct billing on #2795, preserving physical quantity and document identity. Do not create another dispatch. |
| 1328/2026-27, inner carton | 664 / 1539 | Quantity 12,600 already exists as ERP #2796. ERP rate/value are zero; source rate is 2 and source item amount is 25,200. | Review and correct billing on #2796, preserving physical quantity and document identity. Do not create another dispatch. |
| 1641/2026-27 | 619 / 1477 | Requested 768 versus pending 250 on order 1520. Challan 956 is also used on invoice 1715; existing invoice 1641 evidence includes quantity 432 that does not cover the requested item. | Reconcile the original quantity, document ownership and prior dispatch. A tolerance alone does not resolve an overlapping challan or different existing quantity. |
| 2838/2026-27 | 1552 / 2966 | Linked-DN verification requires POPL/1533/26-27. DNs 1518 and 1526 were already counted; order pending is 2,998. | Resolve DN 1533's 3,000 versus remaining 2,998 and the delivery total 10,402 versus invoice 10,400. Verify all deliveries before zero-physical-quantity billing and binding. |

The earlier example POPL/1551/26-27, JC 1634 / S.No 3125, remains POSTED at ERP #4444. Other older LAST 3 FEET source rows inspected include missing JC/S.No and empty product descriptions; they cannot inherit the identity of that already posted delivery.

## Code correction

The received-voucher queue previously converted exceptions from pre-write ERP lookups into `REVIEW_REQUIRED` with a generic `received_push_review` flag. Automatic retry admission recognizes technical `ERROR` rows, so these exceptions could miss the bounded retry path until a later complete queue pass.

Known ERP read/network/auth/pagination errors without an uncertain write outcome now remain `ERROR`, retain the concrete message as a technical flag, and use the existing five-minute cooldown and once-per-run retry admission. Business holds remain review holds. Rows with a saved attempt or known ERP transaction are excluded from this catch-path rewrite; unknown writes are never made retryable. The shared list reader's previously prepared bounded retry for changing ERP totals is retained.

## Remaining input/correction requirements

The source values for invoices 1300, 1641 and 2838 require confirmation/correction before posting can be completed. Historical invoice 1328 requires a billing correction on existing ERP primary keys; no replacement dispatch is appropriate. This review did not apply those business/master-data changes or deploy code.

Validation: 886 dispatch/client-request tests passed, one skipped; ESLint and whitespace checks passed. Targeted regression covers a thrown pre-write read failure being re-admitted before invoices after cooldown, and prevents business/unknown-write failures from entering technical retry admission.
