# October detailed JSON database update

92 existing invoices / 325 existing item lines updated in parasoffset. Database readback verified. No ERP posting performed.

Counts below are invoices, not item lines. Single-job invoice context is explicitly identified on related charge rows. 208 charge rows are not additional physical dispatch quantities.

## Remaining field counts

| Field | Invoices missing |
| --- | ---: |
| Invoice number | 0 |
| Invoice date | 0 |
| Buyer | 0 |
| Consignee | 0 |
| Job number candidates | 13 |
| S.No candidates | 22 |
| LOT candidates | 13 |
| Challan number | 0 |
| Linked delivery note | 3 |
| PO number | 90 |
| Buyer GSTIN | 7 |
| Physical quantity candidate | 0 |
| Physical quantity independently matched to source DN | 3 |

Physical quantity candidates exist on all invoices. Three invoices lack linked-DN verification; this is not missing physical quantity text. All 92 have a canonical challan number; three lack a linked Delivery Note reference. PO, S.No, LOT and GSTIN absence is not by itself proof that posting must fail.

## Confirmation and allocation

Invoice 2406/2026-27 contains JON:- 1430. Candidate 1430 is stored, but it has not been treated as a confirmed printed JOB label.

13 invoices contain multiple job references. Every candidate is preserved and item-level references remain available; no first job was assigned to unrelated charges.

## Field changes applied

| Row field | Rows changed |
| --- | ---: |
| challanNo | 318 |
| quantityRole | 325 |
| physicalQuantityCandidate | 325 |
| physicalQuantity | 325 |
| physicalUnit | 325 |
| jobReference | 147 |
| serialReference | 128 |
| lotReference | 138 |
| poNumber | 6 |

## Invoice lists for missing fields

### Job number candidates

2170/2026-27, 2171/2026-27, 2172/2026-27, 2173/2026-27, 2199/2026-27, 2200/2026-27, 2262/2026-27, 2263/2026-27, 2264/2026-27, 2308/2026-27, 2309/2026-27, 2319/2026-27, 2320/2026-27

### S.No candidates

2283/2026-27, 2170/2026-27, 2171/2026-27, 2172/2026-27, 2173/2026-27, 2199/2026-27, 2200/2026-27, 2262/2026-27, 2263/2026-27, 2264/2026-27, 2308/2026-27, 2309/2026-27, 2319/2026-27, 2320/2026-27, 2321/2026-27, 2322/2026-27, 2323/2026-27, 2324/2026-27, 2325/2026-27, 2326/2026-27, 2327/2026-27, 2328/2026-27

### LOT candidates

2178/2026-27, 2239/2026-27, 2283/2026-27, 2148/2026-27, 2171/2026-27, 2174/2026-27, 2199/2026-27, 2200/2026-27, 2218/2026-27, 2308/2026-27, 2309/2026-27, 2378/2026-27, 2408/2026-27

### Linked delivery note

2178/2026-27, 2239/2026-27, 2283/2026-27

### PO number

2283/2026-27, 2066/2026-27, 2067/2026-27, 2086/2026-27, 2087/2026-27, 2088/2026-27, 2089/2026-27, 2091/2026-27, 2092/2026-27, 2093/2026-27, 2148/2026-27, 2155/2026-27, 2156/2026-27, 2166/2026-27, 2167/2026-27, 2168/2026-27, 2170/2026-27, 2171/2026-27, 2172/2026-27, 2173/2026-27, 2174/2026-27, 2175/2026-27, 2176/2026-27, 2177/2026-27, 2193/2026-27, 2194/2026-27, 2199/2026-27, 2200/2026-27, 2217/2026-27, 2218/2026-27, 2219/2026-27, 2220/2026-27, 2221/2026-27, 2222/2026-27, 2223/2026-27, 2224/2026-27, 2225/2026-27, 2226/2026-27, 2227/2026-27, 2248/2026-27, 2249/2026-27, 2250/2026-27, 2251/2026-27, 2252/2026-27, 2253/2026-27, 2254/2026-27, 2255/2026-27, 2262/2026-27, 2263/2026-27, 2264/2026-27, 2265/2026-27, 2266/2026-27, 2308/2026-27, 2309/2026-27, 2319/2026-27, 2320/2026-27, 2321/2026-27, 2322/2026-27, 2323/2026-27, 2324/2026-27, 2325/2026-27, 2326/2026-27, 2327/2026-27, 2328/2026-27, 2332/2026-27, 2333/2026-27, 2334/2026-27, 2378/2026-27, 2379/2026-27, 2382/2026-27, 2383/2026-27, 2384/2026-27, 2399/2026-27, 2400/2026-27, 2403/2026-27, 2404/2026-27, 2405/2026-27, 2406/2026-27, 2407/2026-27, 2408/2026-27, 2050/2026-27, 2051/2026-27, 2052/2026-27, 2053/2026-27, 2054/2026-27, 2058/2026-27, 2059/2026-27, 2060/2026-27, 2064/2026-27, 2065/2026-27

### Buyer GSTIN

2178/2026-27, 2239/2026-27, 2283/2026-27, 2225/2026-27, 2251/2026-27, 2382/2026-27, 2405/2026-27

### Physical quantity independently matched to source DN

2178/2026-27, 2239/2026-27, 2283/2026-27

## Other records

The 331 April accounting-only records and three incomplete records in the supplied JSON were excluded from this October update. Existing source and ERP identity fields were retained. Original invoice/line snapshots were backed up before the transaction.

ERP product/order/job-card IDs and existing-dispatch verification remain separate ERP resolution work; null ID fields from the supplied file did not overwrite any ERP identity.