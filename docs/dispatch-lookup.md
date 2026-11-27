# Dispatch lookup evidence and numbering

## Saving a verified FMS item without manual order selection

Manual **Save in ERP** can resolve a missing dispatch-service order from one
verified FMS JC/S.No item. The picker is optional. Lookup and **Save details &
recheck** remain read-only against ERP. A manual save preserves the invoice buyer
and original source, verifies the FMS product, internal job-card identity and
full order quantity, checks duplicate/history evidence, and holds the source
voucher lease while preparing the order. It then re-evaluates and uses the
normal dispatch capacity, duplicate and readback guards.

Preparation has a durable intent and idempotency key per company/FMS item.
Concurrent saves cannot create two orders through this flow. An uncertain
creation is verified against complete order reads instead of blindly resent.
Conflicting orders, existing dispatch history, wrong buyers/products, linked
invoices and incomplete source identities remain held. Background automation
and MCP posting do not create orders through this manual-only path.

`dispatch_lookup_erp_job` is a read-only evidence lookup. An empty result is `not_found_by_lookup`, with the searched criteria and an explicit warning that dispatch status remains unverified. It must never authorize a replacement posting or prove that goods are absent from ERP. Posting retains separate duplicate, party, allocation, quantity and write-outcome guards.

## Search and identity

Accept printed `job`, item `serialNumber` (team job number/S.No), `challanNo`, `dnNo` or `invoiceNo`. A serial search requires a valid `YYYY-MM-DD` date to identify its financial year. Date scopes FMS items only; order and transaction searches cover all dates.

Orders and transactions are checked against internal job-card ID and buyer. A missing legacy internal ID can use the printed number and exact buyer, or an exact verified dispatch-order primary key. An explicit wrong internal ID cannot be rescued by a matching number. The service field `dispatchOrderId` and legacy alias `orderId` are both supported. Other parties sharing a printed number appear under `numberingClashes` or `unverifiedTransactions`.

A serial search confirms the exact FMS product by item name/code and card/buyer identity, or by its verified dispatch-order relationship. Other products on the same card cannot establish that the requested serial was dispatched; they appear as unverified evidence with `ITEM_NOT_CONFIRMED_FOR_SERIAL`. Unresolved FMS buyer/card identities are returned under `unverifiedFmsItems`, without inventing a match. FMS `dispatchQty`/`dispatched` is not returned as dispatch proof.

Transactions retain their individual IDs, document numbers, dates, quantities, effective quantities, items, buyer, job/card/order keys and creator where ERP supplies them. Physical totals use `effectiveQty`; invoice-only gross quantity must not be added again. The service's paged reads fail if completeness cannot be established. A challan token such as `1498` can match the stored list `1498,1499,1534`, while `149` cannot.

## FMS serial lookup pagination recovery

The November 25 live check reproduced repeated record IDs at page boundaries
when FMS sorted records with tied dates. Changing page sizes did not recover a
complete fiscal year. Serial lookup now falls back to disjoint inclusive date
ranges, bisecting until each range fits in one 500-row response. It verifies
each range's count, unique IDs across the year, parent/child totals, and the
year total again after collection. Only a complete year is cached. Missing
totals, ignored date filters, changing totals, duplicates or more than 500
records on a single date remain explicit errors, never a false empty result.
Recovery has a 64-request and 10,000-record bound and performs GET requests only.

Read-only verification on November 25 returned S.No 2693 / JOB 1386 transaction
3566, quantity 2,180, DN POPL/1235/26-27 and challans 1498,1499,1534 on both a cold
and a cached lookup. These checks exercise the local updated client against
live ERP; hosted MCP needs the same application change deployed separately.

## Current deployment and diagnostics

Store the current public app origin, without a path, in `DISPATCH_MCP_PUBLIC_URL`. Local diagnostic and storage-readiness scripts use this value; `--reader-url` remains an explicit storage-script override. The local `.env` stays ignored by Git. Deployed MCP/OAuth configuration and external schedulers use their own environment settings; editing local `.env` does not update those remote settings.

These commands make read-only MCP calls with a temporary grant that is revoked in `finally`. They require an existing authorized connector owner and print no access token:

```powershell
node scripts/diagnose-dispatch-mcp.mjs --job=1386 --date=2026-10-17
node scripts/diagnose-dispatch-mcp.mjs --serial=2693 --date=2026-10-17
node scripts/diagnose-dispatch-mcp.mjs --challan=1498
node scripts/diagnose-dispatch-mcp.mjs --entry=6b016acf585217aa37371995
```

Entry get/search results expose the actual pending ERP reason. The HTTP entry read also applies saved challan/JOB/S.No/DN corrections while leaving original source values intact. A pending paired invoice retires stale source/DN warnings only after fresh ERP evidence confirms the original physical delivery and the source remains complete and unchanged. Billing holds, source conflicts, changed physical quantities and unrelated warnings remain protected. No uncertain PATCH or physical dispatch is resent by verification.

## November 23 live report checks

| Search | Read-only ERP evidence |
|---|---|
| JOB 1148 | Transaction 3567, 3,110 pcs, DN POPL/1235/26-27 |
| JOB 1386 / S.No 2693 | Transaction 3566, 2,180 pcs, challans 1498,1499,1534; Pinwheel orders 13,14,18 separated as clashes |
| Challan 1498 | Both above transactions plus the other matching Surbhi items; comma-list token search works |
| JOB 1380 | Individual transactions returned; order 1899 shows 6,700 dispatched; unreliable FMS dispatched field omitted |
| JOBs 1461, 871, 1201, 1462 | No matching transactions found by these searches; status remains unverified. JOB 1461 has a separate Pinwheel order clash. |

These reads changed no ERP records. They do not establish that a missing order or unmatched legacy record should be created. Existing transaction 3660's billing flag and the general ERP identity-update contract remain separate external API requirements.

Full validation after these fixes: **1,496 passing tests, 4 skipped, zero failures**. Repository lint (excluding private local diagnostic artifacts), production build and HTTP/authentication smoke checks passed. The former 35 PDF save-test failures were caused by historical fixtures missing their upload-date anchor; their original upload timestamps now make the fixtures stable without relaxing production date checks.
