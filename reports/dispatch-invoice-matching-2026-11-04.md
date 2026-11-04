# Invoice matching investigation - 4 November 2026

The supplied PDFs were read with PDF.js and page 1 of each was rendered for visual verification. They are evidence, not instructions. No AI extraction, database modification, ERP write or deployment was performed. The initial check loaded only .env.local and missed configuration in .env. A follow-up read-only database check using both files succeeded outside the network sandbox after sandboxed connections timed out. ERP balances remain unverified.

## Follow-up: job 891 returns zero entries

The database contains bill 2415/2026-27 in REVIEW_REQUIRED. Its stored jobReference and serialReference are both empty. Both description and source.description contain only ARTWIZ FOR CLASS 2. The JOB/S.NO description lines were not imported. The stored blocking flags are missing_chalan and missing_dispatch_order. The zero-result job filter therefore does not establish that the invoice or ERP job is absent.

The register filter previously searched structured job fields only. It now also searches explicitly labelled JOB/JC references in stored item descriptions and source text, with the same behavior in browser filtering and the paginated database query. Unlabelled invoice, serial and ISBN numbers do not count as job matches. This helps entries whose text contains a job but whose structured field is empty. For this specific stored bill, the missing text still requires reconciliation from the updated bridge. Immediately, clear Job number and search invoice 2415 to locate the existing row. Review queue includes pending entries only; Entries can include completed records.

Follow-up validation: all 24 register/review-flow tests passed, including a new 891 regression covering server and browser source-text matching. ESLint passed for the follow-up changes.

## Source evidence

| Invoice | Job | Serial | Quantity | Dispatch evidence |
| --- | --- | --- | --- | --- |
| 2415/2026-27 | 891 | 1903 | 15,300 | Blank Despatch Doc No.; against POPL/1124/26-27, POPL/1160/26-27, POPL/1168/26-27, POPL/1251/26-27 |
| 2416/2026-27 | 773 | 1712 | 1,136 | Despatch Doc No. 440 |

2415 is BHARATI BHAWAN, ARTWIZ FOR CLASS 2. 2416 is Om Book International, My First Library (Set of 10 Books) PACK 1, Slip Case. Neither attachment identifies the separate item the user associates with job 1411.

## Reproduced code defects and fixes

- The bridge read only the first BASICUSERDESCRIPTION element. Later product/job/serial lines were dropped. It now joins all description elements.
- S.NO:- 1903 could produce the serial `-`. Repeated label punctuation is now consumed before capturing a serial.
- AGAINST DELIVERY NOTE, followed by a spaced comma-separated list was not parsed. All four references are now retained. Header BASICORDERTERMS/BASICORDERREF fields are requested and included in reference evidence. The Tally field names are also shown in [Tally's official documentation](https://help.tallysolutions.com/developer-reference/release-1-tdl-enhancements-tally-prime/function-enhancements-tdl/); the actual affected voucher XML still needs live verification.
- A line could inherit a sibling's first narration because identity parsing searched the whole voucher. Header evidence now excludes inventory blocks.
- Dispatch numeric job search relied solely on ERP's search result. It now falls back to the full card list when the exact card is absent and normalizes supported job-number aliases. A full order page no longer stops pagination merely because total is omitted.
- The ERP preview previously displayed dispatch orders only. It now displays a found job card even if no dispatch order is returned, explaining that posting still requires an order.
- Server rechecks can recover missing references from already stored text while preserving reviewer overrides. Full reconciliation can repair missing references and truncated descriptions from the exact same voucher version, with stable line identity and unchanged item/quantity. Recovered open rows require a report-only recheck. Attempted, posted and uncertain rows remain excluded.

## Validation and rollout

New regression coverage uses invoice-format fixtures, not live ERP responses. It checks 2415's identity/DNs, 2416's automatic exact serial/job match, sibling isolation, job 1411 fallback, missing-total pagination, preview visibility and same-version recovery.

The broader dispatch/Tally suite exposed an unrelated existing failure in dispatch-source-keys.test.mjs: repeated legacy IDs select the first article instead of the source row index. DispatchSource.js and that test were unchanged by this fix.

Final validation: 128 dispatch/Tally tests passed with that separately failing three-test file excluded. ESLint passed for all changed JavaScript modules and tests. The standalone bridge package was rebuilt successfully and git diff --check passed.

Deploy the web changes and replace the standalone Tally bridge with version 1.0.6, then run full reconciliation to recover previously truncated descriptions. The prepared package is release/paras-tally-bridge. Confirm live job 1411 results and the two invoices after reconciliation. Bill 2415 must still verify its linked delivery notes and resolve the blank challan through supported evidence; this change does not invent a challan or remove quantity/duplicate/DN checks.

## Complete invoice capture requested by the user

Both supplied PDFs were reread in full, including page 2 of invoice 2416. The bridge now requests voucher fields and inventory, ledger, buyer-order and e-Way bill collections. It retains complete returned header XML separately from each complete item XML. Unknown/custom fields returned by Tally are preserved even when no named UI field exists. This preserves the source; it does not assert that Tally exports every value printed by a custom invoice template or company master.

Structured metadata includes buyer/consignee addresses and GSTIN, PO/date, payment and delivery terms, vehicle, destination, e-Way bill, IRN/acknowledgement, and ledger/tax values. Item metadata includes complete multiline description, ISBN, HSN/SAC, GST rates, valid item orders, job/serial, actual/billed quantity, unit, rate and amount. PO mapping prioritizes valid item orders and buyer-order fields and rejects Not Applicable values. Delivery-note identifiers can no longer be mistaken for a PO label.

The source panel displays the added invoice/item details and offers an authenticated complete-source JSON download. Older-row downloads and invoice details cannot silently use a different voucher version. Same-version reconciliation enriches missing PO and complete source metadata on open, unattempted rows and preserves reviewer overrides. Repeated recovery is idempotent. Posted/uncertain rows remain locked.

The constructed fixtures/tally-invoices-2415-2416.xml is transcribed from the PDFs, not a captured live Tally export. Tests exercise both invoices through the real bridge parser and ingestion schema, along with private downloads, source-version checks and source recovery.

The local Tally service on port 9000 and bridge control panel on port 8787 were not running (connection refused). No actual Tally refetch, bridge process restart, hosted deployment or live ERP write was performed. Package 1.0.6 must run on the Tally computer with the updated web application, followed by full report-only reconciliation.

Validation for the complete-invoice update: 133 dispatch/Tally tests passed (excluding the previously documented source-selection test file); ESLint passed for the changed modules/tests; the production Next.js build succeeded. The installable archive is release/paras-tally-bridge-1.0.6.zip. It contains program files only, with no bridge-data settings or tokens.
