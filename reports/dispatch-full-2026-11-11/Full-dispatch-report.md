# Full dispatch posting report

As of **11/11/2026, 8:44:30 pm IST**. Company: paras offset (p) ltd (kundli unit) - (from 1-apr-2019) - (from 1-apr-22).

## What is happening

There are **2376 received item lines across 1070 vouchers with item lines**. The application also stores **30 cancelled voucher headers without item lines**, giving **1100 received documents in total**. All 1100 headers are included in Voucher coverage. **342 lines are accounted for in ERP**, including **0 newly posted** and **342 already recorded**. **0 complete vouchers are ready for an immediate clean write in this snapshot**. These are stored states, not fresh ERP validation of every line. The worker rechecks every voucher before posting.

- **History:** BUSY; 100/863 vouchers checked; 0 item lines newly written, 238 held, 9 processing/verification errors. Last update: 11/11/2026, 8:44:25 pm IST.

RUNNING/BUSY describes queue processing, not successful posting. A voucher is a bill or delivery note; it can contain multiple item lines. Written and held counters count item lines. A run is a saved selection of eligible vouchers, not the total source population. Held counts and error counts can overlap.

A checked voucher is posted during its processing step only when every required check passes. A held voucher needs its source/order/quantity issues resolved. If its queue position has already passed, a later automatic pass rechecks it; completing the counter alone does not clear its hold. There is no fixed posting time for unresolved records.

## Full status breakdown

| Stored status | Item lines |
|---|---:|
| REVIEW_REQUIRED | 1972 |
| SOURCE_CHANGED_AFTER_POST | 51 |
| ERROR | 11 |
| ALREADY_RECORDED | 342 |

## Why entries are held

One item line may have multiple issues. The following issue counts overlap and must not be added to derive a pending total. The active issue list excludes historical flags on already-recorded or excluded lines. Changed-source lines are counted under reconciliation rather than obsolete matching flags.

| Blocking issue | Affected lines | Required correction |
|---|---:|---|
| missing_dispatch_order | 1731 | Confirm JOB, product and exact ERP order. If absent, correct/create the real ERP dispatch order, then recheck. |
| multi_chalan_dedup_gap | 359 | Compare ERP transactions by challan, JOB, item and quantity. Identify existing lines before posting a missing line. |
| chalan_date_mismatch | 357 | Compare the original Tally date and ERP transaction date. Reconcile the conflicting document before posting. |
| missing_chalan | 238 | Read the original Tally dispatch/challan number and enter the verified value. |
| qty_exceeds_pending | 197 | Reconcile existing ERP dispatches and pending quantity. If genuinely additional dispatch, confirm the quantity exception with a reason. |
| dn_referenced_never_written | 137 | Verify/post the referenced delivery note first. Then recheck the invoice. |
| qty_exceeds_order | 60 | Verify source quantity and ERP order quantity. Correct the underlying data or confirm the true exception with a reason. |
| dn_invoice_qty_mismatch | 58 | Reconcile the linked DN item quantities and invoice allocation before rechecking. |
| source_changed_after_post | 51 | Reconcile the changed Tally source with the existing ERP dispatch before further writes. |
| sno_discrepancy_doc_vs_erp | 14 | Verify the printed S.No and JOB against ERP/FMS and select the correct order. |
| integration_not_configured | 11 | Retry ERP lookup. For Job not found, verify/correct the actual JOB reference or ERP job setup. |
| missing_job_reference_on_invoice | 5 | Confirm the JOB/order from the printed product and client evidence, then recheck. |

There are **522 lines with no stored ERP candidate**. This means no option was saved at evaluation time; it does not prove the order is absent from the live ERP. The workbook includes printed-JOB candidate options, and up to 10 options for lines without a JOB; the original stored candidate total is preserved on Entries. All order quantities/statuses are stored evaluation snapshots.

## How to complete all received entries

1. **Reconcile existing entries first.** Filter Entries to Already in ERP / Newly posted. These rows already have ERP evidence and must not be resent as new physical dispatches. For changed-source rows, compare the amended Tally document with the existing ERP transaction and complete the appropriate correction/reconciliation.
2. **Process DNs before invoices.** Let the enabled automatic worker continue with delivery notes first. An invoice referencing an unverified DN remains held until that DN and the item quantities are verified.
3. **Resolve the exact order.** In Review queue, search the voucher number from the workbook. Compare client, JOB, printed product and S.No with the actual ERP order. Select the correct job/order. If the real dispatch order is absent, correct/create it in ERP using the original order evidence. A missing match is not permission to choose a different product.
4. **Supply missing challan details from source evidence.** Read the original Tally voucher/challan and enter its actual dispatch reference. Do not invent a number to clear the hold.
5. **Reconcile quantities.** If ERP pending is zero, first check whether the source dispatch is already included in ERP totals. If it is, reconcile the existing transaction. If this is genuinely additional dispatch, verify the source and order quantities; the review form supports a quantity-exception confirmation with an explanation. Apply that decision only to the verified entry. Split quantities must total the printed source quantity.
6. **Resolve date, duplicate and linked-DN conflicts.** Compare actual documents and ERP transaction identities. Preserve true document dates, allocate linked DN quantities correctly, and use Verify ERP outcome for a previous uncertain write before retrying.
7. **Recheck technical errors.** ERP timeouts can be rechecked; Job not found requires verifying the JOB or ERP job setup. A lookup error is not evidence of an absent dispatch.
8. **Save & recheck the entire voucher.** Existing report-only source flags remain intact. The separately authorized automatic received-data worker can post clean stored report-only records. Every sibling item must pass the voucher's checks. Corrections to already-processed vouchers are picked up by a later automatic pass.
9. **Verify completion.** Confirm POSTED or ALREADY_RECORDED, ERP transaction identity and the source JOB/challan/quantity. Reconcile all remaining exceptions. Keep the local Node server running for background work. Serverless hosting requires the external scheduler.

The workbook's amber fields are a review handoff: confirmed ERP order, challan, quantity decision and reviewer note. Editing the file does not modify the app or send ERP writes. Apply reviewed decisions in the application's existing review workflow.

## Source coverage

| Voucher type | Received vouchers | First date | Last date |
|---|---:|---|---|
| GST SALE | 695 | 2026-04-01 | 2026-06-13 |
| Delivery Challan | 405 | 2026-04-01 | 2026-06-13 |

The source's total voucher count is unknown. This report covers stored received entries; it cannot establish that all Tally vouchers through today have arrived. If required source dates are missing, complete the bridge's remaining source/backfill sync before declaring the whole period complete.

## Clients with the most pending lines

| Client | Total received item lines | Pending item lines |
|---|---:|---:|
| VEE PEE CREATIONS PVT LTD | 476 | 471 |
| Om Book International | 446 | 306 |
| PINWHEEL PUBLICATIONS | 154 | 139 |
| Oswaal Books and Learning Private Limited | 108 | 106 |
| BRAJINDRA BOOK COMPANY | 95 | 95 |
| INNOVATIVE PRE-PRESS & PRINT PVT. LTD., DELHI | 84 | 84 |
| S.K. EDUCATIONS PVT.LTD., DELHI | 84 | 79 |
| ATUL PAPER PVT LTD | 73 | 67 |
| SWASTIK GALLARY | 66 | 56 |
| MARGDARSHAN PRODUCTIONS | 58 | 56 |
| Last 3 Feet Marketing Solutions Pvt Ltd | 90 | 47 |
| Rachna Sagar (P) Ltd. | 40 | 38 |
| Knit India Apparel Pvt. LTD. | 36 | 31 |
| Adinath Book Sales | 30 | 30 |
| ALL INDIA S S JAIN CONFERENCE | 33 | 27 |
| SANTAN OVERSEAS PRIVATE LIMITED | 31 | 27 |
| VARDHMAN PACKAGING INDUSTRIES | 33 | 23 |
| FRIENDS PUBLICATIONS (INDIA) | 21 | 21 |
| ARYAA PRINTPACK LLP (HARYANA) | 20 | 19 |
| Hbnt Packaging & Manufacturing Pvt. Ltd. | 19 | 19 |

## Examples for each blocking issue

The workbook contains every exported line. These are up to five examples per issue.

### missing_dispatch_order

- 3/2026-27, 2026-04-01, JOB 1936, challan 10950, quantity 1100: No unique ERP dispatch order could be resolved for this source line. (line ID 6aec25b59a87793599173be7).
- 3/2026-27, 2026-04-01, JOB 1936, challan 10950, quantity 1940: No unique ERP dispatch order could be resolved for this source line. (line ID 6aec25b69a87793599173be8).
- POPL/3/26-27, 2026-04-01, JOB 2171, challan 11001, quantity 675: No unique ERP dispatch order could be resolved for this source line. (line ID 6aec25c09a87793599173bf0).
- 4/2026-27, 2026-04-01, JOB missing, challan 10048, quantity 39: No unique ERP dispatch order could be resolved for this source line. (line ID 6aec25c39a87793599173bf2).
- 5/2026-27, 2026-04-01, JOB missing, challan missing, quantity 2000: No unique ERP dispatch order could be resolved for this source line. (line ID 6aec25c79a87793599173bf4).

### multi_chalan_dedup_gap

- 11/2026-27, 2026-04-02, JOB missing, challan 10135,11052,11051, quantity 321: The ERP duplicate response could not be tied safely to this individual line. (line ID 6aec25e99a87793599173c08).
- POPL/5/26-27, 2026-04-02, JOB 1972, challan 10298, 10299, 10300, quantity 1994: The ERP duplicate response could not be tied safely to this individual line. (line ID 6aec26059a87793599173c17).
- POPL/5/26-27, 2026-04-02, JOB 1972, challan 10298, 10299, 10300, quantity 1046: The ERP duplicate response could not be tied safely to this individual line. (line ID 6aec26079a87793599173c18).
- POPL/5/26-27, 2026-04-02, JOB 1972, challan 10298, 10299, 10300, quantity 1026: The ERP duplicate response could not be tied safely to this individual line. (line ID 6aec26089a87793599173c19).
- POPL/5/26-27, 2026-04-02, JOB 1972, challan 10298, 10299, 10300, quantity 1043: The ERP duplicate response could not be tied safely to this individual line. (line ID 6aec26099a87793599173c1a).

### chalan_date_mismatch

- POPL/3/26-27, 2026-04-01, JOB 2171, challan 11001, quantity 675: The same challan appears with a materially different dispatch date. (line ID 6aec25c09a87793599173bf0).
- POPL/30/26-27, 2026-04-04, JOB missing, challan 10573, quantity 1890: The same challan appears with a materially different dispatch date. (line ID 6aec27359a87793599173cb4).
- POPL/30/26-27, 2026-04-04, JOB missing, challan 10573, quantity 755: The same challan appears with a materially different dispatch date. (line ID 6aec27369a87793599173cb5).
- POPL/30/26-27, 2026-04-04, JOB missing, challan 10573, quantity 1934: The same challan appears with a materially different dispatch date. (line ID 6aec27379a87793599173cb6).
- POPL/30/26-27, 2026-04-04, JOB missing, challan 10573, quantity 1910: The same challan appears with a materially different dispatch date. (line ID 6aec27389a87793599173cb7).

### missing_chalan

- 1/2026-27, 2026-04-01, JOB 1783, challan missing, quantity 40000: The Tally voucher does not contain a dispatch/challan number. (line ID 6aec25ae9a87793599173be3).
- 5/2026-27, 2026-04-01, JOB missing, challan missing, quantity 2000: The Tally voucher does not contain a dispatch/challan number. (line ID 6aec25c79a87793599173bf4).
- 6/2026-27, 2026-04-01, JOB missing, challan missing, quantity 134: The Tally voucher does not contain a dispatch/challan number. (line ID 6aec25cc9a87793599173bf7).
- 8/2026-27, 2026-04-01, JOB missing, challan missing, quantity 4790: The Tally voucher does not contain a dispatch/challan number. (line ID 6aec25de9a87793599173c02).
- 9/2026-27, 2026-04-01, JOB missing, challan missing, quantity 5010: The Tally voucher does not contain a dispatch/challan number. (line ID 6aec25e19a87793599173c04).

### qty_exceeds_pending

- 1/2026-27, 2026-04-01, JOB 1783, challan missing, quantity 40000: Dispatch quantity 40000 exceeds pending quantity 1826 on ERP order 382. (line ID 6aec25ae9a87793599173be3).
- POPL/5/26-27, 2026-04-02, JOB 1972, challan 10298, 10299, 10300, quantity 1994: Dispatch quantity 1994 exceeds pending quantity 1006 on ERP order 23. (line ID 6aec26059a87793599173c17).
- POPL/5/26-27, 2026-04-02, JOB 1972, challan 10298, 10299, 10300, quantity 1046: Dispatch quantity 1046 exceeds pending quantity 1006 on ERP order 23. (line ID 6aec26079a87793599173c18).
- POPL/5/26-27, 2026-04-02, JOB 1972, challan 10298, 10299, 10300, quantity 1026: Dispatch quantity 1026 exceeds pending quantity 1006 on ERP order 23. (line ID 6aec26089a87793599173c19).
- POPL/5/26-27, 2026-04-02, JOB 1972, challan 10298, 10299, 10300, quantity 1043: Dispatch quantity 1043 exceeds pending quantity 1006 on ERP order 23. (line ID 6aec26099a87793599173c1a).

### dn_referenced_never_written

- 21/2026-27, 2026-04-03, JOB 1837, challan missing, quantity 615: The invoice references a delivery note that is not present in the ERP dispatch ledger. (line ID 6aec26629a87793599173c47).
- 110/2026-27, 2026-04-14, JOB missing, challan missing, quantity 15550: The invoice references a delivery note that is not present in the ERP dispatch ledger. (line ID 6aec2a679a87793599173e70).
- 179/2026-27, 2026-04-18, JOB missing, challan missing, quantity 398: The referenced DN is present in Tally but has not yet been verified in the ERP. (line ID 6aec2cd09a87793599173fbf).
- 219/2026-27, 2026-04-21, JOB 2211, challan 11225, quantity 28283: The referenced DN is present in Tally but has not yet been verified in the ERP. (line ID 6aec2df29a87793599174065).
- 221/2026-27, 2026-04-21, JOB missing, challan missing, quantity 853: The referenced DN is present in Tally but has not yet been verified in the ERP. (line ID 6aec2e209a8779359917406f).

### qty_exceeds_order

- 1/2026-27, 2026-04-01, JOB 1783, challan missing, quantity 40000: The dispatch quantity exceeds the selected order's total quantity. (line ID 6aec25ae9a87793599173be3).
- 25/2026-27, 2026-04-03, JOB 1815, challan 10957, quantity 2064: The dispatch quantity exceeds the selected order's total quantity. (line ID 6aec26739a87793599173c51).
- 33/2026-27, 2026-04-04, JOB 1844, challan 11102 , 11103, quantity 3018: The dispatch quantity exceeds the selected order's total quantity. (line ID 6aec26d29a87793599173c81).
- POPL/45/26-27, 2026-04-07, JOB 2157, challan 10993, quantity 21700: The dispatch quantity exceeds the selected order's total quantity. (line ID 6aec28219a87793599173d36).
- POPL/60/26-27, 2026-04-09, JOB 1586, challan 11109, quantity 3030: The dispatch quantity exceeds the selected order's total quantity. (line ID 6aec28a79a87793599173d89).

### dn_invoice_qty_mismatch

- 112/2026-27, 2026-04-14, JOB missing, challan 10674, quantity 1: The invoice quantity differs from its linked delivery-note quantity. (line ID 6aec2a6f9a87793599173e75).
- 112/2026-27, 2026-04-14, JOB missing, challan 10674, quantity 8: The invoice quantity differs from its linked delivery-note quantity. (line ID 6aec2a719a87793599173e76).
- 113/2026-27, 2026-04-14, JOB missing, challan 10675, quantity 1: The invoice quantity differs from its linked delivery-note quantity. (line ID 6aec2a769a87793599173e79).
- 113/2026-27, 2026-04-14, JOB missing, challan 10675, quantity 12: The invoice quantity differs from its linked delivery-note quantity. (line ID 6aec2a779a87793599173e7a).
- 114/2026-27, 2026-04-14, JOB missing, challan 10676, quantity 2: The invoice quantity differs from its linked delivery-note quantity. (line ID 6aec2a7c9a87793599173e7d).

### source_changed_after_post

- 2/2026-27, 2026-04-01, JOB 1872, challan 10948, quantity 1950: The Tally source changed after an ERP transaction was recorded. Reconcile the existing entry. (line ID 6aec25b19a87793599173be5).
- POPL/1/26-27, 2026-04-01, JOB 1582, challan 11001, quantity 790: The Tally source changed after an ERP transaction was recorded. Reconcile the existing entry. (line ID 6aec25b99a87793599173beb).
- POPL/2/26-27, 2026-04-01, JOB 2171, challan 11001, quantity 1057: The Tally source changed after an ERP transaction was recorded. Reconcile the existing entry. (line ID 6aec25bc9a87793599173bee).
- 5/2026-27, 2026-04-01, JOB missing, challan missing, quantity 7000: The Tally source changed after an ERP transaction was recorded. Reconcile the existing entry. (line ID 6aec25c99a87793599173bf5).
- 12/2026-27, 2026-04-02, JOB 1972, challan 10298, quantity 1994: The Tally source changed after an ERP transaction was recorded. Reconcile the existing entry. (line ID 6aec25ed9a87793599173c0a).

### sno_discrepancy_doc_vs_erp

- 60/2026-27, 2026-04-07, JOB 2063, challan missing, quantity 5: The resolved ERP order belongs to a different job than the explicit Tally JOB reference. (line ID 6aec28259a87793599173d38).
- 124/2026-27, 2026-04-14, JOB 2001, challan 11189, quantity 2500: The resolved ERP order belongs to a different job than the explicit Tally JOB reference. (line ID 6aec2afd9a87793599173ec2).
- 125/2026-27, 2026-04-14, JOB 47, challan 11189, quantity 10900: The resolved ERP order belongs to a different job than the explicit Tally JOB reference. (line ID 6aec2b0f9a87793599173ecf).
- 131/2026-27, 2026-04-15, JOB 1506, challan 10990, quantity 2574: The resolved ERP order belongs to a different job than the explicit Tally JOB reference. (line ID 6aec2b699a87793599173f0e).
- 183/2026-27, 2026-04-20, JOB 2174, challan 11230 ,11229, quantity 1600: The resolved ERP order belongs to a different job than the explicit Tally JOB reference. (line ID 6aec2cf59a87793599173fd8).

### integration_not_configured

- 28/2026-27, 2026-04-04, JOB 1955, challan 10967, quantity 6900: Job not found (line ID 6aec26aa9a87793599173c66).
- POPL/72/26-27, 2026-04-10, JOB 1599, challan 11167, 11168, 11169, quantity 584: Dispatch ERP lookup timed out. Try again shortly. (line ID 6aec29279a87793599173dd1).
- POPL/72/26-27, 2026-04-10, JOB 1599, challan 11167, 11168, 11169, quantity 594: Dispatch ERP lookup timed out. Try again shortly. (line ID 6aec29289a87793599173dd2).
- POPL/72/26-27, 2026-04-10, JOB 1599, challan 11167, 11168, 11169, quantity 589: Dispatch ERP lookup timed out. Try again shortly. (line ID 6aec29299a87793599173dd3).
- 106/2026-27, 2026-04-14, JOB 2135, challan missing, quantity 48000: Job not found (line ID 6aec2a599a87793599173e66).

### missing_job_reference_on_invoice

- 569/2026-27, 2026-05-28, JOB missing, challan 11672, quantity 2862: The source line has no JOB reference and was matched through a fallback rule. (line ID 6aed7e269a8779359917585e).
- 569/2026-27, 2026-05-28, JOB missing, challan 11672, quantity 918: The source line has no JOB reference and was matched through a fallback rule. (line ID 6aed7e279a8779359917585f).
- 569/2026-27, 2026-05-28, JOB missing, challan 11672, quantity 1080: The source line has no JOB reference and was matched through a fallback rule. (line ID 6aed7e289a87793599175860).
- 661/2026-27, 2026-06-06, JOB missing, challan 11770, quantity 7800: The source line has no JOB reference and was matched through a fallback rule. (line ID 6aedaa799a87793599175ea0).
- 677/2026-27, 2026-06-10, JOB missing, challan 11786, quantity 2460: The source line has no JOB reference and was matched through a fallback rule. (line ID 6af45265ea05174a633e982a).

## Work completed and verification

- The local worker continuation fix was activated in the previous step. The queue now advances without needing browser or source-upload traffic.
- Dashboard wording now distinguishes vouchers checked from item lines written/held and displays processing/verification errors. Conflicting report-only/page-open instructions were clarified.
- This report export makes no database mutations or ERP writes. The separately running worker can change states while the report is being read.
- Workbook state totals and blocker counts were recalculated and reconciled to the exported rows; all line IDs are unique. Candidate previews are explicitly scoped above.
- Snapshot collection began 11/11/2026, 8:43:31 pm and ended 11/11/2026, 8:44:30 pm IST. Reads span that interval rather than a single transactional point. ERP candidates were not freshly revalidated for every exported line.

## Completion target

Every active received item line should be accounted for by a verified ERP transaction or a resolved, documented source disposition. Already-recorded lines, cancelled/optional sources and changed-source reconciliations must be handled according to their actual state. A zero remaining exception count requires resolving the underlying source/order/quantity issues; turning on writes alone cannot produce it.
