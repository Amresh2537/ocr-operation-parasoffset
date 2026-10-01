# Tally XML field mapping fixture

This is a **constructed XML fixture**, shaped like the bridge's expected Tally collection response. It is based on the Section 11 document text, not captured from the actual Tally company. See `fixtures/tally-section11-vouchers.xml`, `fixtures/tally-section11-companies.xml`, and `fixtures/tally-section11-expected.json`. The loopback parser test is `Section 11 XML fixture maps chalan, S.No, JOB, quantity and client from Tally fields` in `tests/tally-section11-fields.test.mjs`.

| Output field | XML source and precedence | Fixture result | Assumption to verify on real Tally |
|---|---|---|---|
| Company | `<COMPANY><NAME>` response; request pins `<SVCURRENTCOMPANY>` | `PARAS OFFSET PVT LTD` | Exact company name and GUID must be returned by the live XML service. |
| Voucher identity | `<VOUCHER><GUID>`; fallback `REMOTEID` attribute | `fixture-popl-716-guid` | GUID is stable on edits in this installation. |
| Change watermark | `<VOUCHER><ALTERID>`; request filters `ALTERID > 100` | `101` for POPL/716, max `103` | Tally collection really exposes incremental ALTERID. |
| Document type/number/date | `<VOUCHERTYPENAME>`, `<VOUCHERNUMBER>`, `<DATE>` (`YYYYMMDD`) | `Delivery Note`, `POPL/716/26-27`, `2026-08-01` | Actual voucher type spelling may be customized. |
| Client | `<PARTYLEDGERNAME>` | `VEE PEE CREATIONS PVT LTD` | **Assumes Tally party ledger equals the document's Buyer (Bill to), not Consignee.** The bridge does not read a separate Buyer field. |
| Chalan | Line `<BASICUSERDESCRIPTION>` if it explicitly says `Dispatch Doc No.`/`Challan No.`; otherwise voucher `<DISPATCHDOCNO>`, then `<CHALLANNO>`, then labeled text in `<REFERENCE>`/`<NARRATION>` | `543` on both lines from `<DISPATCHDOCNO>`; a synthetic stale narration says `999` to test precedence | Actual dispatch number may be stored in a custom UDF/tag; that tag must be mapped if so. |
| S.No | Regex `S.No`/`Serial` in inventory-line `<BASICUSERDESCRIPTION>` or `<STOCKITEMNAME>`, with voucher reference/narration as fallback evidence | `1255`, `896` from line descriptions | Must be line-specific on multi-item vouchers; a header-only S.No cannot safely identify two different lines. |
| JOB | Regex `JOB`, `JOB NO.` or `JC` in the same text; accepts `JOB:-525` and `JOB:- 370` | `525`, `370` from line descriptions | Real Tally text must contain these patterns or provide a dedicated field/UDF. |
| Quantity | Numeric part of line `<ACTUALQTY>` | `6050`, `5050` from `6,050 Nos`, `5,050 Nos` | `<BILLEDQTY>` is recorded separately; it does not replace a missing ACTUALQTY automatically. |
| Unit | Text remaining in `<ACTUALQTY>` (or `<BILLEDQTY>` for unit only) | `Nos` | Unit spellings must match/convert to ERP's expected unit. |
| Optional/cancelled | `<ISOPTIONAL>Yes</ISOPTIONAL>` / `<ISCANCELLED>Yes</ISCANCELLED>` | separate optional and cancelled fixture vouchers are marked | Parser recognition is tested; ERP reversal/deleted-voucher handling is still missing. |

**PO limitation:** Section 11 invoice line 3 needs item code plus PO. The Section 11 rules fixture supplies the printed PO from the HTML spec. The XML bridge currently derives `poNumber` from labeled `PO`/`Purchase Order` text in line/header evidence. A bare value such as `507/26/PO-376` in `<REFERENCE>` is not yet proven to map correctly. Obtain a real Tally XML export for invoice 1290 before treating that fallback as end-to-end tested.

**No ERP write:** the XML fixture is served by a local test HTTP server. It only calls `readChangedVouchers`; the test does not call `sendBatch` or any ERP write endpoint.
