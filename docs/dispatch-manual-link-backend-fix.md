# Repair manual dispatch JOB quantity updates

Live evidence checked on 5 December 2026. OCR's manual submission previously
created ad-hoc transactions without an internal job-card ID. Transaction
readback succeeded, while the ERP dispatch form's item quantity remained zero.
The OCR fix resolves entered JOB/S.No using live FMS, sends canonical identity
and `isAdhoc:false`, and checks the actual ERP item balance before POSTED.
This code still needs deployment to the hosted OCR application.

## ERP backend work (Replit)

Inspect the existing routes, schema and balance calculation before editing.
Provide an authenticated, audited update of an existing transaction's item
mapping, including clearing `isAdhoc` after verifying its destination identity.
Require the existing transaction ID, correct internal job-card ID, exact buyer
and product/FMS allocation. Handle quantity exceptions explicitly. Keep its
physical/effective quantities, documents, rates, values and primary key intact.
Recalculate any derived dispatch/order balance atomically and make a retry
idempotent. Never create a replacement dispatch or directly overwrite a raw FMS
counter to disguise an unlinked ledger.

Live requests established these current limitations:

- Native `PATCH /api/dispatch/transaction/4286` returned 404, although service
  primary-key readback found that transaction.
- Service `PATCH /api/dispatch-service/transactions/4286` with
  `{"jobCardNo":1709,"jobCardId":1810}` succeeded. That missing internal link
  is now repaired; all quantities/documents were verified unchanged.
- Service PATCH with `{"isAdhoc":false}` returned 400,
  `No updatable fields provided`. Transaction 4286 remains ad-hoc and the ERP
  form still reports zero dispatched. This repair is incomplete.

## Exact acceptance examples

### ADINATH invoice 2708/2026-27 — 9 December 2026

Five source lines are now verified `ALREADY_RECORDED` after fresh ERP/FMS reads:
transactions 4127, 4162, 4163, 4164 and 4165. Their original reviewed challan
2131, 2132 is retained; the newer Sheet's missing challan field is not a removal.

ACTION WORDS transaction 4161 remains held. Its correct FMS item is 14827,
JC 1012, internal card 1096, S.No 2117, ADINATH BOOK SALES. The transaction was
saved with JC 2117 and no internal card. Its source override is now JC 1012 /
S.No 2117, with the original approval retained in history.

The transaction title is `MY FIRST BOARD BOOK OF ACTION WORDS`; the FMS title
adds `(MRP 70/-)`. The service rejects the identity PATCH with HTTP 409,
`Transaction item is not present on the target Job Card`. Both a paired
JC/internal-card correction and a printed-JC-only correction were attempted
once with separate persisted intents. Readback confirmed no ERP change.
Do not replay either rejected operation.

The ERP backend must provide a verified, audited correction of this existing
record, accepting this exact FMS product identity and its documented price-only
title suffix. Preserve transaction 4161, challan 2131, 2132, invoice 2708/2026-27,
date 2026-12-02, physical/effective quantity 2,014, rate 9.75, value 19,636.50,
billing eligibility and the existing approved adhoc exception. Do not attach
JOB 1012's unrelated JITO orders 229 or 230. Do not change FMS item quantities,
create a replacement transaction, or clear the adhoc flag without separately
reconciling that approved exception.

After the ERP correction succeeds, recheck the original source line
`6b11050807e246040b63ee4c`. Invoice acceptance requires the same six transaction
IDs, physical total 13,186, billing value 128,563.50, and a verified green state
for each source line. Live status is recorded in the scoped repair report.

### Previously identified JOB mappings

JOB 1709 / S.No 3228 is FMS item 18724, internal job-card ID 1810,
JAIN PRAKASH WEEKLY NEWS PAPER DECEMBER 1ST ISSUE 2026,
ALL INDIA S S JAIN CONFERENCE. Existing transaction 4286 carries challan 2190,
DN POPL/1510/26-27 and physical/effective quantity 24,584. After mapping, the
ERP `GET /api/dispatch/all-items?clientName=ALL%20INDIA%20S%20S%20JAIN%20CONFERENCE`
must show 24,584 dispatched and 16 pending against its order quantity 24,600.
It must retain transaction 4286 and a single physical dispatch of 24,584.

JOB 1636 / S.No 3120 is FMS item 18424, internal job-card ID 1737. Its two
existing physical DNs are transactions 3915 (30) and 3872 (25,041).
The titles are shortened/misspelled relative to the canonical FMS product;
reconcile those exact existing rows against the approved source before mapping.
Invoice transaction 4222 bills 25,071 with zero additional effective quantity.
Do not count that invoice as another physical dispatch. The physical total is
25,071 against an order of 25,070; preserve this one-unit exception for explicit
review rather than changing the source or master quantity.

Do not link transaction 4298 (invoice 2752/2026-27, Brandict Catalog, 9,200)
to JOB 1646 / S.No 3130 (T-Shirt Belly Wrap). The user confirmed Brandict's job
card is not complete yet. Keep it pending correct mapping.

Private before/after evidence and repair plans are in ignored
`output/dispatch-screen-20261205/`. Durable repair intents and responses are in
MongoDB `dispatch_manual_link_repairs`. Existing operations only verify; they
never automatically resend an uncertain PATCH.
