# Bridge 1.0.9: exclude CMPINFO counters from voucher records

The customer's read-only diagnostic returned all 20 selected vouchers with unchanged GUID, ALTERID, number, date and type, for both the installed MasterID filter and the GUID comparison. Each response also produced one empty-identity record. No requested voucher was missing or duplicated. The lightweight index similarly included one empty-type record.

Tally collection exports include a DESC/CMPINFO section with object counters such as `<VOUCHER>14</VOUCHER>`. The streaming parser previously emitted that metadata as a voucher, causing detail validation to reject the response before processing its 20 valid records. The parser now excludes CMPINFO across streaming chunk boundaries, with bounded buffering. It still rejects incomplete exports and leaves all actual voucher validation intact.

Regression tests reproduced the exact first-batch error before the fix and pass afterward. Coverage includes one-character chunks, mixed-case tags, truncated CMPINFO, accurate index counts, 20 complete detail records, and existing duplicate/missing/changed/unrequested rejection tests. All 50 Tally tests pass locally. No live customer sync or hosted authentication success is claimed.

Delivery: release/paras-tally-bridge-1.0.9.zip. Stop the bridge, extract program files into the existing installation, keep bridge-data, restart and verify Bridge 1.0.9, then run report-only reconciliation. The separate dashboard HTTP 401 authentication error is outside this parser fix.
