# September–October 2026 dispatch source review

Uploaded to the existing `parasoffset` dispatch collections. ERP posting requests sent by this import: **0**.

| Outcome | Count |
| --- | ---: |
| Existing October invoices updated | 92 |
| Existing detailed item lines updated | 325 |
| New numbered September accounting records | 251 |
| Incomplete dated records added for review | 14 |
| Linked challan lines enriched from unique invoice evidence | 55 |
| Affected review rows verified by database readback | 645 |
| Duplicate invoice identities created | 0 |
| Charge lines kept separate from physical quantities | 208 |
| Invoices whose physical quantity and unit reconcile with source DN | 89 |

The 645 rows include 325 invoice item/charge rows, 265 accounting/incomplete review placeholders and 55 enriched challan rows. The global dispatch queue also contains other existing challans.

## Missing fields and exact holds

These are row counts and overlap. They are not invoice counts.

| Required source field missing | Rows |
| --- | ---: |
| Product details | 265 |
| Physical quantity | 265 |
| Unit | 265 |
| Challan | 265 |
| Invoice / DN number | 14 |
| Buyer / party | 11 |

39 rows have ambiguous JOB/S.No allocation; 8 rows carry a JOB reference needing source confirmation. All affected rows await explicit posting approval and fresh ERP checks. Optional PO, LOT, S.No and GSTIN blanks do not create a missing-source hold by themselves. Printed conflicting references still require resolution.

Available JOB/S.No/LOT/PO, descriptions, buyer/consignee, quantities/units/rates/amounts, invoice context, taxes/charges and linked-DN references are retained in the document and related review rows. Multiple references are retained as candidates; the first value is never selected automatically.

## Source verification and scope

The uploaded JSON's normalized records were compared against its embedded raw cells. This is an internal source consistency check; the original Excel workbooks and fresh ERP records were not fetched in this operation.

An independent comparison confirmed 1,841 populated September I:AV cells are identical to October at the same coordinates. These copied fields were excluded from September dispatch mappings. September accounting amounts were not turned into physical item quantities.

331 April records were excluded. One undated fragment is preserved as source evidence in the import archive, without fabricating an invoice identity/date or dispatch entry. The original JSON is retained compressed in the same database import manifest.

## UI and posting

Daily dashboard, Entries and Review Queue include the import summary. Selected entries show received fields, exact review reasons and the pending ERP checks together. Serial/LOT/DN details are expanded in the source view. Accounting and unallocated source rows are available for inspection.

Source review holds prevent ERP writes until explicit approval. The server write environment setting remains unchanged. The saved automatic-posting policy is paused during review as requested. Bridge and `.env` files were not modified.

## Verification

- Database readback: 357 source records, 325 detailed items and 265 accounting/incomplete review rows verified, with review holds and no ERP write attempt.
- Same-file rerun: detected the completed import and performed no reimport.
- Dispatch and detailed-source regression checks: 331 passed.
- ESLint on changed files and production build: passed.
- The broader existing suite is not fully green: stale PDF-date fixtures and an existing source component test harness import fail outside these dispatch checks.
- The authenticated app browser was at login; the review component was rendered separately for layout inspection.

Backup: `before-d76a478e159e.json`. Detailed results: `result.json`. Initial status: `fresh-status.json`. Source checks: `source-validation.json`.
