# Tally -> Apps Script -> Google Sheets

Delivery Challan / Delivery Note aur GST Sales ko detailed voucher XML se Google Sheet mein lane ka standalone package. Existing hosted app/ERP se independent hai. Tally mein koi import ya accounting write nahi karta.

**Dono parts zaroori hain:** `Code.gs` Google Sheet ke Apps Script mein chalega. `exporter.mjs` Tally wale Windows computer par chalega. Sirf Apps Script cloud se local `127.0.0.1:9000` ko access nahi kar sakta.

## 1. Google Sheet aur Apps Script

1. Ek **nayi blank Google Sheet** banao. Naam jaise `Tally Detailed Export` rakho.
2. Sheet mein **Extensions > Apps Script** kholo.
3. Default code hata kar is folder ka **Code.gs** poora paste karo aur Save karo.
4. Function dropdown mein **setup** select karke Run karo. Google permissions authorize karo. Yeh Sheet tabs aur Google Drive mein private XML backup folder banayega. Setup dobara chalane se data clear nahi hota.
5. Apps Script **Project Settings > Script properties** mein `SYNC_TOKEN` ki value copy karo. Token Sheet ke cells mein paste mat karo. `SPREADSHEET_ID` aur `XML_FOLDER_ID` setup ne set kiye hain.
6. **Deploy > New deployment > Web app** select karo:
   - Execute as: **Me**
   - Who has access: **Anyone** (exporter token check karega).
   - Deploy karke `/exec` par end hone wala Web app URL copy karo.
   - Agar Workspace policy anonymous web apps allow nahi karti to administrator setting ki zaroorat hogi; Google-account-only deployment is exporter ke saath kaam nahi karega.
7. Code baad mein edit ho to **Deploy > Manage deployments > Edit > New version > Deploy** karo. Sirf Save karne se deployed code update nahi hota.

`appsscript.json` optional manifest reference hai; normal Sheet-bound editor automatically manifest banata hai. Agar explicit manifest chahiye to Project Settings mein "Show appsscript.json manifest file" enable karke provided manifest paste karo.

## 2. Tally computer par setup

1. Yeh **poora folder** Tally wale computer par copy karo. Node.js **20 ya newer** installed hona chahiye. `npm install` ki zaroorat nahi.
2. Tally khula rakho, correct company load karo, aur HTTP server ka port check karo (usually **9000**).
3. `config.example.json` ki copy **config.json** naam se banao.
4. `config.json` mein:
   - `companyName`: Tally mein khuli company ka **exact naam**.
   - `tallyUrl`: normally `http://127.0.0.1:9000`.
   - `appsScriptUrl`: deployed `/exec` URL.
   - `token`: Apps Script properties ka `SYNC_TOKEN`.
   - `fromDate`, `toDate`: required inclusive dates, `YYYY-MM-DD`. Example end date **2026-11-17** fixed hai; apni range set karo.
   - `voucherTypes`: **exact Tally names**. Defaults include Delivery Note, Delivery Challan, Sales, GST SALE, Sales GST. Agar aapka custom voucher type aur naam hai to list mein add karo. Yeh exact matching hai; type inheritance automatically detect nahi hoti.
5. Pehle **LIST-TALLY-TYPES.cmd** run karo. Yeh Tally se available types aur unki counts dikhata hai, Google Sheet mein kuch nahi likhta. Counts poori company ke index ke hain, selected date range ke nahi.

## 3. Pehle supplied 4 documents verify karo

Config ka `voucherNumbers` temporarily is tarah set karo (Tally index mein number alag ho to wahi exact number use karo):

```json
"voucherNumbers": [
  "2410/2026-27",
  "2409/2026-27",
  "POPL/1273/26-27",
  "POPL/1316/26-27"
]
```

`fromDate` ko `2026-10-01`, `toDate` ko `2026-10-31` rakho. **RUN-SYNC.cmd** double-click karo.

Expected PDF comparisons:

| Document | Check |
| --- | --- |
| Pacxgen 2410/2026-27 | 5 items, quantity total 39,975; dispatch 1700; vehicle HR38AL2381; total 1,98,995 |
| RAMSONS 2409/2026-27 | 2 items: 2,640 / 5,345; JOB 1118; S.No 2293 / 2292; dispatch 1640; total 1,14,471 |
| RAMSONS POPL/1273/26-27 | 2 items: 840 / 3,305; full packing descriptions; dispatch 1640; vehicle HR69E7010 |
| Brijbasi POPL/1316/26-27 | 5 items: 1,610 / 3,030 / 1,810 / 3,590 / 1,800; full Hindi/English descriptions; dispatch 1698 |

Invoice aur linked Delivery Note ki quantities/vehicles alag ho sakte hain. Har voucher ki apni values retain hongi; ek voucher ki values doosre mein copy nahi hoti. `PartyAmount` ledger ka original signed amount hai; `ItemAmountSum` sirf items ka sum hai, tax-inclusive invoice total nahi.

In 4 vouchers ko PDF se verify karne ke baad `voucherNumbers` ko `[]` karo aur required date range set karke bulk sync run karo.

## Sheet tabs

| Tab | Content |
| --- | --- |
| Vouchers | Company/voucher identity, date/type/party, buyer/consignee GSTIN and addresses, PO/payment/delivery terms, dispatch document, vehicle/LR, e-way bill, IRN/ack, party ledger amount, warnings, XML link |
| Items | Each inventory row separately; full multiline description, actual AND billed quantities as original text with units, rate/discount/amount, HSN/GST, explicit JOB/S.No/LOT/ISBN references, order/tracking numbers |
| Ledgers | Party, tax, round-off, freight and all other returned voucher ledger entries with original signed amounts |
| Batches | Nested batch/godown allocations, quantities, amount, order/tracking references linked to item line |
| Orders | Nested order allocations linked to item line |
| AllFields | **Every returned XML leaf/attribute**, including custom UDF fields; indexed XML path and value part. Unmapped fields remain here. Oversized values split into consecutive 30,000-character parts. |
| SyncLog | Completed voucher imports and missing-description warnings |
| _SyncState | Hidden completion records for safe retry and duplicate prevention; do not edit |

Identifiers and source quantities/amounts are written as **text**, preserving leading zeros, units and decimal strings. Formula-like source text is escaped before writing to Sheets. Use numeric conversion in a separate analysis tab when needed.

Packing stays in the complete description; no assumed carton quantity is calculated. Multiple explicit JOB/S.No references stay together in a cell. Header-only JOB references remain in Vouchers/AllFields and are not assigned to every item. Linked DN/challan references embedded in terms remain in DeliveryTerms/Reference and AllFields; dispatch document number is a separate field.

## Completeness, updates and limits

- This fetches detailed **voucher collections**, not the limited Excel Delivery Challan register. Explicit nested inventory, description, batch, order, accounting, tax and e-way bill methods are requested.
- "Every field" means **everything Tally returns in the XML**, not a guarantee that every value printed by BizAnalyst or a custom print template will be exposed by this request. Master-derived bank/company details, computed print labels or custom data may need additional TDL/master requests after examining live XML. Missing fields are not invented.
- Each voucher's **exact original XML** is backed up locally under `data/xml/<sha256>.xml` before upload, and in the private Drive folder made by setup. Drive links inherit your Drive permissions; the script does not make files public. AllFields uses an XML-1.0-safe copy for parsing Tally control characters. Original XML stays unchanged.
- Every run reads a fresh index, then one detailed voucher at a time. GUID + company GUID identify the voucher. Identical XML is acknowledged without rewriting rows. A changed voucher replaces its own rows, so removed item rows do not remain. Older ALTERID updates are rejected.
- No permanent local skip/watermark: rerunning also repairs a failed Google write. One exporter run at a time per folder. A failure stops the run; fix the error and run again. `data/last-run.json` contains successful acknowledgements, including GUID/hash and warnings. A run without `completedAt` is incomplete. Console contains the stopping error.
- Google Sheets writes are **not atomic across tabs**. A failed upload can leave partial rows until retry; `_SyncState` is committed only after all data tabs are written. Avoid manual editing/sorting during a run; do not delete data tabs while keeping `_SyncState`. To rebuild a damaged destination, use a new Sheet, run setup, deploy and change the URL/token.
- Cancelled/optional vouchers are retained and marked. Physically deleted Tally vouchers cannot be detected from this export alone; old Sheet rows are not automatically deleted. A narrower date range also does not delete previous imports.
- `AllFields` can be large. Google Sheets has spreadsheet capacity limits, and Apps Script has execution/Drive quotas. Start with the 4 documents, then monthly ranges/separate Sheets if needed. This version favors source evidence over maximum throughput. No automatic timer is installed.
- Responses are capped at 64 MiB for the index, 16 MiB per detail request and 4 million XML characters per upload. Mapped cells above 45,000 characters stop with an error rather than silently truncating. Large exports may require a more scalable destination.
- Script access needs Drive permissions for XML backups and Sheets permissions for tabs. Keep config/token private. `config.json` and `data/` are git-ignored.

## Troubleshooting

- **Connection refused / timeout:** Tally open hai? Port/HTTP server aur URL sahi hain?
- **Company not open:** exact full company name config mein copy karo; company GUID required hai.
- **No matching vouchers:** LIST-TALLY-TYPES run karo; exact type/date/number check karo.
- **Non-JSON response:** `/exec` URL, Execute as Me, access Anyone, aur deployed version check karo. Google sign-in HTML response valid acknowledgement nahi hai.
- **Description missing warning:** `RawXML` link / local XML mein `BASICUSERDESCRIPTION` search karo. Data XML mein hai to mapping inspect hogi; XML mein nahi hai to company-specific TDL/master fetch chahiye. AllFields mein unknown aliases search karo.
- **Crash ke baad sync.lock:** pehle verify karo exporter ab run nahi ho raha, phir sirf is folder ka `data/sync.lock` delete karo aur retry.

## Local verification

```powershell
node --test tests.mjs
```

Tests source mapping, nested descriptions, field preservation, identity/version checks and retry behavior verify karte hain. **Actual Tally + deployed Google Sheet end-to-end verification abhi user environment mein karni hai.**

References: [Google web apps](https://developers.google.com/apps-script/guides/web), [XML service](https://developers.google.com/apps-script/reference/xml-service/xml-service), [Tally nested fetch methods](https://help.tallysolutions.com/how-to-choose-the-right-approach-from-tdl/).
