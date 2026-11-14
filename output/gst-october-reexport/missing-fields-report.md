# October GST database field audit

Database: parasoffset. 92 invoices / 325 item lines. Database readback verified. ERP posting stopped; this update sent no ERP requests.

Source: DayBook-1 (1).xlsx. SHA-256: 5f2c1a6cfb0b833558cf895b52d1c9620485584ca1dd5c2c170ea99d299f9dfd.

## Database fields after update

Counts below are per invoice item line. Missing optional fields are not automatically posting failures. Multiple printed values are reported as ambiguous rather than missing.

| Detail | Database field | Populated with one value | Missing | Multiple printed values |
| --- | --- | ---: | ---: | ---: |
| Invoice number | voucherNumber | 325 | 0 | 0 |
| Voucher type | voucherTypeName | 325 | 0 | 0 |
| Invoice date | voucherDate | 325 | 0 | 0 |
| Party | partyName | 325 | 0 | 0 |
| Item | itemName | 325 | 0 | 0 |
| Item description | description | 117 | 208 | 0 |
| Quantity | quantity | 320 | 5 | 0 |
| Unit | unit | 320 | 5 | 0 |
| Rate | rate | 320 | 5 | 0 |
| Amount | amount | 325 | 0 | 0 |
| Job No | jobReference | 97 | 227 | 1 |
| S.No | serialReference | 86 | 236 | 3 |
| LOT | lotReference | 94 | 231 | 0 |
| PO number | poNumber | 0 | 325 | 0 |
| Dispatch document/challan field | challanNo | 9 | 316 | 0 |
| Linked Delivery Note | linkedDnNos | 318 | 7 | 0 |

## Changes applied

94 LOT fields populated. Three first-choice S.No values and one first-choice Job No were cleared because multiple references are printed; all original descriptions and reference candidates are retained. Existing nonblank source details were preserved.

Job numbers appear somewhere on 77 of 92 invoices. 177 item/charge lines lack their own printed Job No but have invoice-level Job candidates stored in excelReferenceEvidence.invoiceJobNumbers; those candidates were not assigned to sibling items automatically. 15 invoices have no explicit Job number anywhere in their parsed invoice item descriptions.

PO number is distinct from the generic invoice reference; generic reference text was retained and was not relabelled as PO without evidence. Linked Delivery Note numbers were retained separately from the dispatch document/challan field.

## Invoices with no explicit printed Job number

2283/2026-27, 2170/2026-27, 2171/2026-27, 2172/2026-27, 2173/2026-27, 2199/2026-27, 2200/2026-27, 2262/2026-27, 2263/2026-27, 2264/2026-27, 2308/2026-27, 2309/2026-27, 2319/2026-27, 2320/2026-27, 2406/2026-27

## Lines without quantity/unit/rate

| Invoice | Item | Excel sheet and rows | Missing |
| --- | --- | --- | --- |
| 2222/2026-27 | SPOT UV Frame Charges | GST SALE - 43: 39 | quantity, unit, rate |
| 2253/2026-27 | SPOT UV Frame Charges | GST SALE - 54: 39 | quantity, unit, rate |
| 2264/2026-27 | SPOT UV Frame Charges | GST SALE - 59: 38 | quantity, unit, rate |
| 2058/2026-27 | FRAME CHAGRES | GST SALE - 6: 38 | quantity, unit, rate |
| 2065/2026-27 | SPOT UV Frame Charges | GST SALE - 10: 39 | quantity, unit, rate |

## Ambiguous references

| Invoice | Item | Job numbers | S.No values |
| --- | --- | --- | --- |
| 2178/2026-27 | PRINTED BOX | 859 | 1845, 1846 |
| 2239/2026-27 | PRINTED BOX | 859 | 1845, 1846 |
| 2060/2026-27 | PRINTING CHARGES FOR :- JOB WORK | 1216, 1053 | 2424, 2191 |

## Per-line missing fields

| Invoice | Line | Item | Missing database fields |
| --- | ---: | --- | --- |
| 2178/2026-27 | 1 | PRINTED BOX | lotReference, poNumber, linkedDnNos |
| 2178/2026-27 | 2 | PRINTED BOX | lotReference, poNumber, linkedDnNos |
| 2178/2026-27 | 3 | PRINTED BOX | lotReference, poNumber, linkedDnNos |
| 2178/2026-27 | 4 | PRINTED BOX | lotReference, poNumber, linkedDnNos |
| 2239/2026-27 | 1 | PRINTED BOX | lotReference, poNumber, linkedDnNos |
| 2239/2026-27 | 2 | PRINTED BOX | lotReference, poNumber, linkedDnNos |
| 2283/2026-27 | 1 | PRINTED BOX | jobReference, serialReference, lotReference, poNumber, linkedDnNos |
| 2066/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2066/2026-27 | 2 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2066/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2067/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2067/2026-27 | 2 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2086/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2086/2026-27 | 2 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2086/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2087/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2087/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2087/2026-27 | 3 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2087/2026-27 | 4 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2087/2026-27 | 5 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2088/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2088/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2088/2026-27 | 3 | PRINTING CHARGES FOR :- JOB WORK | lotReference, poNumber, challanNo |
| 2088/2026-27 | 4 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2089/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2089/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2089/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2091/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2091/2026-27 | 2 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2091/2026-27 | 3 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2091/2026-27 | 4 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2091/2026-27 | 5 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2091/2026-27 | 6 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2091/2026-27 | 7 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2092/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2092/2026-27 | 2 | SPOT UV CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2092/2026-27 | 3 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2092/2026-27 | 4 | SPOT UV CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2092/2026-27 | 5 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2093/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2093/2026-27 | 2 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2093/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2148/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | lotReference, poNumber, challanNo |
| 2155/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2155/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2155/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2156/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2156/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2156/2026-27 | 3 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2156/2026-27 | 4 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2166/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2166/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2166/2026-27 | 3 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2166/2026-27 | 4 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2167/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2168/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | jobReference, poNumber, challanNo |
| 2168/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2168/2026-27 | 3 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2168/2026-27 | 4 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2168/2026-27 | 5 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2170/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | jobReference, serialReference, poNumber, challanNo |
| 2170/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2170/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2171/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | jobReference, serialReference, lotReference, poNumber, challanNo |
| 2171/2026-27 | 2 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2172/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | jobReference, serialReference, poNumber, challanNo |
| 2172/2026-27 | 2 | SPOT U.V | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2172/2026-27 | 3 | PRINTING CHARGES FOR :- JOB WORK | jobReference, serialReference, lotReference, poNumber, challanNo |
| 2172/2026-27 | 4 | SPOT U.V | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2172/2026-27 | 5 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2173/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | jobReference, serialReference, poNumber, challanNo |
| 2173/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2173/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2174/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | lotReference, poNumber, challanNo |
| 2174/2026-27 | 2 | SPOT UV CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2174/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2175/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2175/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2175/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2176/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2176/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2176/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2177/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2177/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2177/2026-27 | 3 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2177/2026-27 | 4 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2193/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2193/2026-27 | 2 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2193/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2194/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2194/2026-27 | 2 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2194/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2199/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | jobReference, serialReference, lotReference, poNumber, challanNo |
| 2199/2026-27 | 2 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2199/2026-27 | 3 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2199/2026-27 | 4 | PRINTING CHARGES FOR :- JOB WORK | jobReference, serialReference, lotReference, poNumber, challanNo |
| 2199/2026-27 | 5 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2199/2026-27 | 6 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2200/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | jobReference, serialReference, lotReference, poNumber, challanNo |
| 2200/2026-27 | 2 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2200/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2217/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2217/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2217/2026-27 | 3 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2217/2026-27 | 4 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2218/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | lotReference, poNumber, challanNo |
| 2218/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2218/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2219/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2219/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2219/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2220/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2220/2026-27 | 2 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2220/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2221/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2221/2026-27 | 2 | PRINTING CHARGES FOR :- JOB WORK | lotReference, poNumber, challanNo |
| 2221/2026-27 | 3 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2221/2026-27 | 4 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2222/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2222/2026-27 | 2 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2222/2026-27 | 3 | SPOT UV CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2222/2026-27 | 4 | SPOT UV Frame Charges | description, quantity, unit, rate, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2222/2026-27 | 5 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2223/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2223/2026-27 | 2 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2223/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2224/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2224/2026-27 | 2 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2224/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2225/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2225/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2225/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2226/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2226/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2226/2026-27 | 3 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2226/2026-27 | 4 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2227/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2227/2026-27 | 2 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2248/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2248/2026-27 | 2 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2248/2026-27 | 3 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2248/2026-27 | 4 | PRINTING CHARGES FOR :- JOB WORK | jobReference, serialReference, lotReference, poNumber, challanNo |
| 2248/2026-27 | 5 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2248/2026-27 | 6 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2248/2026-27 | 7 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2249/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2249/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2249/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2250/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2250/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2250/2026-27 | 3 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2250/2026-27 | 4 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2251/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2251/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2251/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2252/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber |
| 2252/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2252/2026-27 | 3 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2252/2026-27 | 4 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2252/2026-27 | 5 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2253/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2253/2026-27 | 2 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2253/2026-27 | 3 | SPOT UV CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2253/2026-27 | 4 | SPOT UV Frame Charges | description, quantity, unit, rate, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2253/2026-27 | 5 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2254/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2254/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2254/2026-27 | 3 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2254/2026-27 | 4 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2254/2026-27 | 5 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2254/2026-27 | 6 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2255/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2255/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2255/2026-27 | 3 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2255/2026-27 | 4 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2255/2026-27 | 5 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2262/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | jobReference, serialReference, poNumber, challanNo |
| 2262/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2262/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2263/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | jobReference, serialReference, poNumber, challanNo |
| 2263/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2263/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2264/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | jobReference, serialReference, poNumber, challanNo |
| 2264/2026-27 | 2 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2264/2026-27 | 3 | SPOT UV CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2264/2026-27 | 4 | SPOT UV Frame Charges | description, quantity, unit, rate, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2264/2026-27 | 5 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2265/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2265/2026-27 | 2 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2265/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2266/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2266/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2266/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2308/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | jobReference, serialReference, lotReference, poNumber, challanNo |
| 2308/2026-27 | 2 | SPOT UV CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2308/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2309/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | jobReference, serialReference, lotReference, poNumber, challanNo |
| 2309/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2309/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2319/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | jobReference, serialReference, poNumber, challanNo |
| 2319/2026-27 | 2 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2319/2026-27 | 3 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2319/2026-27 | 4 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2320/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | jobReference, serialReference, poNumber, challanNo |
| 2320/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2320/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2321/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | serialReference, poNumber, challanNo |
| 2321/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2321/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2322/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | serialReference, poNumber, challanNo |
| 2322/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2322/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2323/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | serialReference, poNumber, challanNo |
| 2323/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2323/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2323/2026-27 | 4 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2324/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | serialReference, poNumber, challanNo |
| 2324/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2324/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2325/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | serialReference, poNumber, challanNo |
| 2325/2026-27 | 2 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2325/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2325/2026-27 | 4 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2326/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | serialReference, poNumber, challanNo |
| 2326/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2326/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2327/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | serialReference, poNumber, challanNo |
| 2327/2026-27 | 2 | SPOT UV CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2327/2026-27 | 3 | PRINTING CHARGES FOR :- JOB WORK | serialReference, poNumber, challanNo |
| 2327/2026-27 | 4 | SPOT UV CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2327/2026-27 | 5 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2328/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | serialReference, poNumber, challanNo |
| 2328/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2328/2026-27 | 3 | PRINTING CHARGES FOR :- JOB WORK | serialReference, poNumber, challanNo |
| 2328/2026-27 | 4 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2328/2026-27 | 5 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2332/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2332/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2332/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2333/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2333/2026-27 | 2 | SPOT UV CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2333/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2334/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2334/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2334/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2378/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | lotReference, poNumber, challanNo |
| 2378/2026-27 | 2 | SPOT U.V | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2378/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2379/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2379/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2379/2026-27 | 3 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2379/2026-27 | 4 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2379/2026-27 | 5 | PRINTING CHARGES FOR :- JOB WORK | lotReference, poNumber |
| 2379/2026-27 | 6 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2379/2026-27 | 7 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2379/2026-27 | 8 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2379/2026-27 | 9 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2382/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2382/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2382/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2383/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2383/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2383/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2384/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2384/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2384/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2399/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2399/2026-27 | 2 | SPOT UV CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2399/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2400/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2400/2026-27 | 2 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2400/2026-27 | 3 | PRINTING CHARGES FOR :- JOB WORK | serialReference, poNumber, challanNo |
| 2400/2026-27 | 4 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2400/2026-27 | 5 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2403/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2403/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2403/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2404/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2404/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2404/2026-27 | 3 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2404/2026-27 | 4 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2405/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2405/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2405/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2406/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | jobReference, poNumber, challanNo |
| 2406/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2406/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2407/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2407/2026-27 | 2 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2407/2026-27 | 3 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2407/2026-27 | 4 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2408/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | lotReference, poNumber, challanNo |
| 2408/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2408/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2050/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2050/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2050/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2051/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2051/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2051/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2052/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2052/2026-27 | 2 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2053/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2053/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2053/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2054/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2054/2026-27 | 2 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2058/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2058/2026-27 | 2 | SPOT UV CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2058/2026-27 | 3 | FRAME CHAGRES | description, quantity, unit, rate, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2058/2026-27 | 4 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2058/2026-27 | 5 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2059/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2059/2026-27 | 2 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2059/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2060/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2060/2026-27 | 2 | GRANING CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2060/2026-27 | 3 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2064/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2064/2026-27 | 2 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2065/2026-27 | 1 | PRINTING CHARGES FOR :- JOB WORK | poNumber, challanNo |
| 2065/2026-27 | 2 | Exposing (New CTP 18%) | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2065/2026-27 | 3 | SPOT UV CHARGES | description, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2065/2026-27 | 4 | SPOT UV Frame Charges | description, quantity, unit, rate, jobReference, serialReference, lotReference, poNumber, challanNo |
| 2065/2026-27 | 5 | Bundle | description, jobReference, serialReference, lotReference, poNumber, challanNo |