# Dispatch spec audit: Sections 7, 9, 10 and Section 11 dry-run

## Evidence and limits

- `node scripts/dry-run-dispatch-section11.mjs` produced `reports/dispatch-section11-dry-run.json`: **6 lines, 6 matches against the chosen review-mode fixture expectation, 0 mismatches, 0 ERP writes attempted; 1 owner decision pending**. Every row includes rule number, flags, outcome and the proposed `api_call` body. `sent` is `false` for every row.
- `npm test`: **37 tests passed, 0 failed**. Relevant test names appear in `tests/dispatch-section11.test.mjs`, `tests/dispatch-rules.test.mjs`, `tests/tally-bridge.test.mjs`, and `tests/tally-section11-fields.test.mjs`.
- `implemented + tested` below means the stated behavior was exercised by a local deterministic test. It does **not** claim a live ERP write or Windows/Tally end-to-end test. `implemented, untested` means a code path exists but no test in this run exercises the full behavior. `missing` means a required part is absent, even if some related code exists.
- The HTML spec supplies document text and expected results, but the two PDF files are not present. The spec omits ERP order IDs, complete item names, historical order capacities, and the invoice date. The fixture labels those ERP rows and date as **synthetic historical test context**. Current live ERP order balances are different. Do not use the fixture's synthetic IDs or date for a production write.
- **Decision pending owner:** Section 11's invoice line 3 can be read as either trusted fallback + visibility/post or blocked review (the prototype shows a `?` row). Default `DISPATCH_MISSING_JOB_INVOICE_MODE=review` produces `REVIEW_REQUIRED`; `visibility` produces `READY_TO_POST` with the same flag/payload. Both branches have a test. The dry-run report uses the review default; its 6/6 count is against that selected interpretation, not proof that the owner chose it.
- POPL/716 line 2 was also checked with live ERP **GET** endpoints. `reports/dispatch-section11-live-dedup.json` records ID **2502** for challan 543/job 370/qty 5050 and `erpWritesAttempted: 0`.

## Priority backlog: every missing or untested item

**Section 9 and 10 items are bold** below. Priority is based on duplicate/write safety first, then correctness and operations. A locally tested item that still needs live validation is in the spotlight after these lists.

### P0 — must resolve or test before ERP writes

| Section | Item | Current status |
|---|---|---|
| §7 | True-key ERP duplicate check every run | implemented, untested |
| §7 | Physical cross-check across document types | implemented, untested |
| §7 | Rule 8: hold both DNs sharing S.No/job/qty | missing |
| §7 | DN ↔ invoice link to existing row | missing |
| §7 | ERP `409` classification flag path | implemented, untested |
| **§9** | **Overlapping sync lock** | **implemented, untested**; single-process guard only |
| **§9** | **Two people edit one row** | **implemented, untested**; version race test absent |
| **§9** | **Double-submit guard** | **implemented, untested**; UI interaction test absent |
| **§9** | **Row resolved during review** | **implemented, untested** |
| **§9** | **Tally edit between extraction and write** | **missing**; no fresh source check at write time |
| **§9** | **Duplicate webhook/poll ingestion** | **implemented, untested** |
| **§9** | **Partial multi-item write resume** | **implemented, untested**; no partial-failure test |
| **§9** | **Timeout/unknown ERP outcome** | **implemented, untested**; no timeout test |
| **§9** | **ERP 429 backoff and resume** | **missing** |
| **§10** | **Persist ALTERID watermark after a successful batch** | **implemented, untested**; failed-chunk/restart test absent |
| **§10** | **Cancelled/deleted voucher handling** | **missing**; cancellation is flagged but reversal/deleted feed absent |
| **§10** | **GUID identity through Mongo ingestion** | **implemented, untested**; GUID parser is tested |
| **§10** | **Optional voucher cannot reach ERP write** | **implemented, untested**; parser recognition is tested |
| **§10** | **Initial cutover watermark to current ALTERID** | **implemented, untested** |
| **§10** | **Historical report-only exceptions stay in review** | **implemented, untested** |
| **§10** | **Dedup when watermark/backfill overlaps** | **implemented, untested** |
| **§10** | **Company restore/GUID change detection** | **implemented, untested** |
| **§10** | **`PARTYLEDGERNAME` really means Buyer (Bill to)** | **implemented, untested** on real company XML |
| **§10** | **Bare invoice PO in `<REFERENCE>` maps to full PO** | **missing**; Section 11 line 3 fallback needs this verified/fixed |

### P1 — matching accuracy and operational validation

| Section | Item | Current status |
|---|---|---|
| §7 | Rule 4: rank within a shared-LOT pool | missing |
| §7 | Rule 5: exclusive keyword over runner-up | missing |
| §7 | Chalan-date DB lookup/timezone boundary | implemented, untested |
| **§9** | **Fiscal-year number reset** | **implemented, untested** |
| **§9** | **Pagination drift during source changes** | **implemented, untested** |
| **§9** | **Invoice before DN ordering/retry** | **implemented, untested** |
| **§9** | **Clock/timezone skew** | **implemented, untested** |
| **§10** | **Full report-only reconciliation** | **implemented, untested** |
| **§10** | **One-time backlog audit** | **implemented, untested** |
| **§10** | **Tally unreachable status** | **implemented, untested** |
| **§10** | **Exact configured voucher type names** | **implemented, untested** |
| **§10** | **Sync-health banner and last success/attempt** | **implemented, untested** |
| **§10** | **Technical error row distinct from review** | **implemented, untested** |
| **§10** | **Detailed audit log persistence** | **implemented, untested** |
| **§10** | **Out-of-band repeated-failure alert** | **implemented, untested**; webhook unset |
| **§10** | **Automatic 15-minute polling** | **implemented, untested** |
| **§10** | **Manual Sync now command** | **implemented, untested** |
| **§10** | **Nightly reconciliation scheduler** | **implemented, untested** |
| **§10** | **Hindi/UTF-8 XML end to end** | **implemented, untested** |

### P2 — only needed if order creation is added

| Section | Item | Current status |
|---|---|---|
| **§9** | **Manual order creation race/recheck** | **missing**; this app currently has no order-creation path |

### Section 9/10 spotlight

| Requirement | What local evidence proves | What still needs proof |
|---|---|---|
| **§9 locks/double-submit/partial resume** | Guards, version checks and per-line states exist in code | Concurrent bridge/DB/UI and partial ERP failure tests; no live write was made |
| **§10 ALTERID** | Local mock asserts `ALTERID > 100` request and max 103 in the XML fixture | Live Tally ALTERID feed and failed-chunk watermark persistence |
| **§10 GUID** | XML fixture extracts voucher/company GUID | Mongo identity across edit/re-sync and company restore |
| **§10 cancelled** | XML fixture detects `<ISCANCELLED>Yes` | ERP reversal and deleted-voucher feed are missing |
| **§10 optional** | XML fixture detects `<ISOPTIONAL>Yes` | Ingest-to-write gate test |
| **§10 company pinning** | Local mock checks `<SVCURRENTCOMPANY>PARAS OFFSET PVT LTD</SVCURRENTCOMPANY>` | Live Tally company switching and server mismatch rejection |

## Section 11 result

| Document / line | Rule | Flags | Dry-run outcome | Proposed API body | Fixture comparison |
|---|---:|---|---|---|---|
| POPL/716/26-27 / 1 | 1 | `qty_exceeds_pending` | `REVIEW_REQUIRED` | 1 entry, qty 6050, DN POPL/716/26-27, chalan 543; not sent | Yes |
| POPL/716/26-27 / 2 | 1 | none | `ALREADY_RECORDED` | 1 entry, qty 5050; not sent (fixture transaction 2502) | Yes |
| 1290/2026-27 / 1 | 1 | none | `READY_TO_POST` | 1 entry, qty 3942, invoice 1290/2026-27, chalan 571; not sent | Yes |
| 1290/2026-27 / 2 | 1 | none | `READY_TO_POST` | 1 entry, qty 16050; not sent | Yes |
| 1290/2026-27 / 3 | 5 | `missing_job_reference_on_invoice` | `REVIEW_REQUIRED` | 1 proposed entry, qty 5700; not sent | Yes in review mode; **decision pending owner** |
| 1290/2026-27 / 4 | 1 candidates | `ambiguous_split` | `REVIEW_REQUIRED` | no payload until a human supplies the split | Yes |

## Section 7: matching rules

| Rule | Status | Evidence / gap |
|---|---|---|
| 1 Exact S.No + JOB | implemented + tested | Section 11 lines 1, 2, 3, 4, 6 in `dispatch-section11.test.mjs`. Multiple matching PO orders now produce `ambiguous_split`. |
| 2 S.No alone | implemented + tested | `matching priority uses S.No, JOB, LOT and client fallbacks` test. |
| 3 JOB alone and item disambiguation | implemented + tested | Same matching-priority test checks both `job_alone` and `job_with_item_disambiguation`. |
| 4 LOT narrows a shared-LOT pool, then scores | missing | Unique LOT lookup is tested, but shared-LOT candidate ranking is absent. |
| 5 Description keywords with exclusive winner | missing | Section 11 line 3 proves item-code + PO fallback; the required exclusive-keyword comparison against runner-up is absent. |
| 6 Tolerant client name | implemented + tested | Matching-priority test checks a client-only fallback. |
| 7 Combined line, multiple S.No needs human split | implemented + tested | Matching-priority test blocks two S.Nos; `human quantity split must total` test validates explicit quantities. |
| 8 Same S.No/job/qty on two DNs: hold both | missing | The `sno_reuse_different_dn` flag is tested, but only the line currently being evaluated is held; the older DN is not re-evaluated. |

### Section 7: deduplication and consistency

| Requirement | Status | Evidence / gap |
|---|---|---|
| True-key ERP duplicate call on each evaluation | implemented, untested | `evaluateDispatchLine` calls `checkDispatchDuplicate`; no mocked HTTP/integration test proves every-run behavior. |
| Physical cross-check across document types | implemented, untested | `an existing shared-challan transaction is safe only when a known sibling accounts for it` tests the natural-key helper; the full ERP lookup/write path is untested. |
| Multi-chalan exact joined string | implemented + tested | `keeps the exact joined multi-challan value and flags partial cross-checks` test. |
| Document-level does not replace line-level dedup | implemented + tested | Section 11 holds DN line 1 and recognises DN line 2; Tally bridge test extracts two independent lines. |
| Chalan date: same/one/>one day | implemented, untested | Rule tests prove soft/hard flag severity; DB date lookup and timezone boundary have no integration test. |
| Quantity vs order and pending; explicit override | implemented + tested | Section 11 line 1 and `holds a quantity above` / `human quantity confirmation` tests. |
| DN ↔ invoice reference links existing row instead of duplicate | missing | `DN_PENDING` block is tested; explicit linking to an existing ERP row without another write is incomplete. |
| Write payload `itemName` from ERP order | implemented + tested | Section 11 payload assertions and `matches S.No through FMS` test. |

### Section 7: all queue flags

These statuses cover **flag emission in the rules engine**; they do not independently prove the upstream DB/API detected every real-world condition.

| Flag | Status | Test evidence / gap |
|---|---|---|
| `missing_chalan` | implemented + tested | `queue flags reflect source gaps...` |
| `missing_job_reference_on_invoice` | implemented + tested | Section 11 invoice line 3, both `review` and `visibility` modes; **decision pending owner** |
| `ambiguous_split` | implemented + tested | Section 11 invoice line 4; explicit split test |
| `multi_chalan` | implemented + tested | Joined multi-chalan test |
| `multi_chalan_dedup_gap` | implemented + tested | Joined multi-chalan partial conflict test |
| `qty_exceeds_pending` | implemented + tested | Section 11 DN line 1; quantity test |
| `qty_exceeds_order` | implemented + tested | Source gaps/quantity limits test |
| `sno_discrepancy_doc_vs_erp` | implemented + tested | `a contradictory S.No and JOB cannot silently fall back` |
| `sno_reuse_different_dn` | implemented + tested | Local consistency conflicts test; holding both DNs remains missing above |
| `dn_invoice_qty_mismatch` | implemented + tested | Local consistency conflicts test |
| `chalan_date_mismatch` | implemented + tested | Local consistency conflicts test, soft and hard |
| `missing_dispatch_order` | implemented + tested | Source gaps/quantity limits test |
| `item_written_under_different_dn` | implemented + tested | Local consistency conflicts test |
| `dn_referenced_never_written` | implemented + tested | Linked DN pending test and local conflicts test |
| `write_409_unclassified` | implemented, untested | Emitted by write-error path; ERP 409 mock test absent. |
| `confirmed_override_written` | implemented + tested | Human quantity confirmation and Section 11 split tests |

## Section 9: boundaries and races

| Case | Status | Evidence / gap |
|---|---|---|
| Overlapping sync runs | implemented, untested | Bridge process has `syncRunning` guard; no concurrent request test or cross-process run lock. |
| Two people edit one row | implemented, untested | Version checks in row transitions/override save; no concurrent DB test. |
| Double-submit | implemented, untested | UI disables while action is busy; no UI interaction test. |
| Row resolved mid-review | implemented, untested | State/version recheck at submit; no race test. |
| Tally edited after extraction but before write | missing | Later ALTERID versions are flagged after ingest, but no fresh Tally source check at ERP write time. |
| Duplicate webhook/poll trigger | implemented, untested | Batch sync ID claim and voucher GUID/line identity upsert; no simultaneous-ingest test. |
| Fiscal-year number reset | implemented, untested | Stable GUID and company key avoid number-only identity; no fiscal-year boundary test. |
| Manual dispatch-order creation race | missing | This app does not create dispatch orders, so there is no create-time recheck path. |
| Multi-item partial ERP write | implemented, untested | Per-line settle/verification and maintenance retry exist; no partial-write integration test. |
| Network timeout/unknown write outcome | implemented, untested | Verification lock and idempotency key path exist; no timeout mock test. |
| API 429 rate limit and backoff | missing | No dedicated 429 backoff/resume policy. |
| Pagination drift | implemented, untested | Bridge fetches a changed-voucher collection and chunks the captured result, rather than paging live offsets; no concurrent-Tally-change test. |
| Invoice arrives before DN | implemented, untested | Maintenance retries unresolved DN links; ordering/retry case not tested end-to-end. |
| Clock/timezone skew | implemented, untested | Date-only comparisons use UTC midnight; no near-midnight integration test. |

## Section 10: direct Tally integration

| Requirement | Status | Evidence / gap |
|---|---|---|
| ALTERID-filtered changed-voucher XML | implemented + tested | Bridge mock test checks `BridgeChanged`, `ALTERID > 10`, and max observed ALTERID 14. |
| Persist watermark only after successful batch | implemented, untested | Bridge saves per uploaded chunk; no failed-chunk/restart test. |
| Full report-only reconciliation | implemented, untested | Reconciliation command and zero-watermark path exist; no full-run test. |
| Cancelled/deleted vouchers | missing | Cancellation is marked and blocked; ERP reversal and deleted-voucher feed are absent. |
| GUID source identity | implemented, untested | Bridge mock checks parsed GUID; Mongo GUID upsert has no integration test. |
| Automatic 10–15 minute polling | implemented, untested | Default 15-minute bridge timer; scheduler not exercised. |
| Manual Sync now | implemented, untested | Dashboard/bridge command path exists; no end-to-end click test. |
| Nightly full reconciliation | implemented, untested | Bridge 02:00 scheduler exists; no scheduler test. |
| Persistent sync-health banner and separate last success/attempt | implemented, untested | Dashboard renders both; no UI test. |
| Technical per-row error distinct from business review | implemented, untested | `ERROR` state and styling exist; no UI/DB flow test. |
| Detailed sync/audit log | implemented, untested | Audit collection and UI view exist; no log persistence integration test. |
| Out-of-band repeated-failure alert | implemented, untested | Webhook/cooldown code exists, but webhook is not configured and delivery is untested. |
| Initial watermark set to current ALTERID | implemented, untested | Cutover control reads current Tally state after reconciliation; no cutover test. |
| One-time report-only backlog audit | implemented, untested | Reconciliation mode exists; no historical Tally run. |
| Historical exceptions sent to review, no ERP write | implemented, untested | `reportOnly` gate exists; no historical ingestion integration test. |
| Dedup even if watermark overlaps | implemented, untested | ERP duplicate lookup and local identity exist; overlap case not tested. |
| Exact company context on each Tally request | implemented + tested | Bridge mock checks `<SVCURRENTCOMPANY>`; server company guard untested. |
| `PARTYLEDGERNAME` equals Buyer (Bill to) | implemented, untested | XML fixture maps the tag to client; real Tally Buyer/Consignee mapping is unverified. |
| Bare invoice PO in `<REFERENCE>` maps to full PO | missing | Current parser has only labeled PO text extraction; see `tally-section11-field-mapping.md`. |
| Tally unreachable shown as failure | implemented, untested | Bridge error/heartbeat state exists; no outage test. |
| Configurable exact voucher type names | implemented, untested | Bridge filters configured names; existing test filters Receipt, but custom alias not tested. |
| Optional/draft vouchers never posted | implemented, untested | XML fixture proves parser marks `ISOPTIONAL`; ingest-to-write gate is untested. |
| Company restore / identity change | implemented, untested | Company GUID and watermark regression guards exist; no restore test. |
| Hindi/UTF-8 XML | implemented, untested | Response is decoded as text; no Hindi fixture test. |

## Changes made for the Section 11 mismatch

1. Multiple ERP orders under the same S.No and JOB now emit `ambiguous_split` and stop fallback matching, so a header PO cannot silently select one line.
2. A contradictory S.No/JOB block cannot silently fall through to a different job's order.
3. An invoice fallback with neither JOB nor S.No is held with `missing_job_reference_on_invoice` for human review, as Section 11's blocked/flagged row requires. A unique S.No-only invoice match keeps this flag for visibility without blocking.
