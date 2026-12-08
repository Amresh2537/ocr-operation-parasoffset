# Dispatch lookup evidence and numbering

## One invoice against multiple delivery notes

Physical quantities belong to the DNs. A multi-DN invoice uses `Only for Invoice`
with its original invoiced `dispatchQty`, billing value excluding GST, and
`effectiveQty: "0"`. It must not create another physical dispatch. The writer
rechecks the exact referenced DN identities and combined item quantity under
the invoice lease, including on manual approval. An uncertain write is verified,
never replayed.

For Jain invoice 2561/2026-27, DN POPL/1397/26-27 contributes 29 and DN
POPL/1399/26-27 contributes 25,041. The invoice contributes ₹131,617.50 and zero
additional physical quantity. Final physical dispatch is 25,070.

Missing JOB/S.No may be resolved automatically for a single-product invoice
family only when its exact printed title and buyer identify one complete-year
FMS item, all referenced DNs exist, dates and challans agree, product/edition
tokens agree, and the DN quantities equal both the invoice and FMS quantity.
Wrapped title words and the observed WEKLY/WEEKLY spelling are normalized; issue
numbers and years remain binding. Ambiguous or conflicting families remain held.
Derived references retain source fingerprints for every family member, preserve
original source fields and reviewer corrections, and are checked again before
posting. No source approval or ERP posting is performed by a diagnostic dry-run.
If a zero-quantity ERP placeholder order appears between the family's DNs,
the verified family may retain its fresh FMS allocation and cumulative physical
ledger checks. Positive, conflicting or unknown order quantities remain binding;
this does not grant an excess override or edit the ERP order master.

An authorized queue start recovers historical optional-marked physical sheet
DNs before building the DN-first queue. Optional sales drafts remain excluded.

## Saving a verified FMS item without manual order selection

Dispatch orders are optional. A unique, verified FMS JC/S.No, product and buyer
can produce a dispatch payload without `dispatchOrderId`. Save does not create
an order first. This follows the native ERP dispatch form's
`POST /api/dispatch/record` contract, which sends the job-card identity and FMS
product fields without a dispatch-order ID.

The original source and invoice buyer are preserved. Source-voucher leases,
FMS/product capacity locks, fresh fiscal-year FMS reads, cumulative effective
quantities, duplicate checks and transaction readback remain required. Private
FMS allocation evidence is retained in the posting intent and stripped from the
ERP request. Existing order-backed matches retain their normal checks; a
conflicting order allocation cannot be bypassed by switching to an FMS payload.
Ambiguous identities, changed FMS quantities and unresolved linked invoices
remain held. A lookup or **Save details & recheck** never writes to ERP.

ERP requests use the matched ERP buyer name for equivalent legal names and
explicit buyer aliases; the original Tally party remains in source evidence.
Exact aliases are maintained in `src/config/dispatch-party-aliases.mjs`.
The confirmed Dreamland `DELHI Board BooK` label maps to `DREAMLAND PUBLICATIONS`.
Arbitrary city/category suffixes are not removed. A name alias does not change
JC/S.No, product, quantity, capacity or duplicate checks, and does not constitute
an independent GSTIN verification.

Order suggestions may use tolerant buyer text, but Ready to post requires the
same exact/legal-name/approved-alias buyer check as the final capacity check.
Unapproved suffixes such as a location label remain Review required, including
manual order selections and billing-only invoices; a suggestion is not buyer
verification. Previously ready rows are reevaluated on manual Save.

For an unposted line with a buyer mismatch and one proposed ERP order, reviewers
can choose **Yes, same customer - save it**. The signed-in confirmation is
checked against fresh ERP order and FMS JC/S.No data, stored in override history,
and used only for that source line and selected allocation. It uses the ERP
buyer name without editing Tally or creating a global customer alias. Changes
to source identity, JC/S.No, order, ERP product or buyer require rechecking.
Quantity, linked DN, duplicate and fresh capacity checks still govern posting.

`dispatch_lookup_erp_job` is a read-only evidence lookup. An empty result is `not_found_by_lookup`, with the searched criteria and an explicit warning that dispatch status remains unverified. It must never authorize a replacement posting or prove that goods are absent from ERP. Posting retains separate duplicate, party, allocation, quantity and write-outcome guards.

## Search and identity

An exact existing invoice line can be marked already recorded when the unique
fiscal-year JC/S.No, internal job card, ERP order, buyer, product, quantity, date,
linked DN (if supplied), and known source billing values agree. A differing
numeric ERP challan alone does not require another dispatch. Missing/different
invoice billing stays in review with a billing-only message. No ERP write is
sent in either recognition path. Entries opens with the Pending filter;
verified completed entries remain available under Completed / already in ERP.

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
