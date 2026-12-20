# JOB 1668 / S.No 3169: duplicate physical dispatch

Read-only ERP and application audit confirmed five transactions on order 2225,
Job Card ID 1769, for CLINICAL METHODS IN PEDIATRICS, 6/E, 4TH REPRINT.

| Challan | Delivery transaction / document | Invoice transaction / document | Physical quantity counted twice |
| --- | --- | --- | ---: |
| 2430 | 4552 / POPL/1573/26-27 | 4534 / 2873/2026-27 | 1,500 |
| 2450 | 4551 / POPL/1581/26-27 | 4553 / 2901/2026-27 | 2,400 |

Transaction 4538 / POPL/1577/26-27 contributes a separate valid 2,400 copies.
ERP currently reports 10,200 dispatched on an order of 7,700, with zero pending.
Counting each delivery once gives 6,300 dispatched and 1,400 pending.
The two duplicate quantities total 3,900. Both delivery notes have zero rate and
job value: the confirmed duplication concerns physical quantity, not money.

The application audit shows direct manual submissions bypassed duplicate flags.
The code fix adds a fresh, mandatory ERP transaction check under allocation locks
before manual write intent/transport. Business approval cannot bypass this check.

## Existing-ledger correction — user approved and verified

Keep all document records and both invoice values. Convert only the two existing
invoice transactions to billing-only, linked to their respective physical DNs:

| ERP transaction | dispatchType | effectiveQty | dnNo and linkedDnNos | Preserve invoice quantity / jobValue |
| --- | --- | ---: | --- | --- |
| 4534 | Only for Invoice | 0 | POPL/1573/26-27 | 1,500 / 126600.00 |
| 4553 | Only for Invoice | 0 | POPL/1581/26-27 | 2,400 / 202560 |

Before applying: refetch the exact five transactions, verify their immutable
allocation/document/quantity/value fields against this baseline, acquire the
existing allocation lock, and save the original ERP/application snapshots.
Persist an audited repair intent before each PATCH; never create or delete a
transaction. After each PATCH, read back the exact primary-key record and stop
on an unknown result. Reconcile application saved evidence without erasing the
original request/audit history. Finally verify ERP order 2225 reports 6,300
dispatched / 1,400 pending, both DNs retain physical quantity, and invoice rates
and values remain unchanged. Investigate any aggregate mismatch; do not retry
an uncertain PATCH or adjust unrelated records.

## Verified outcome

Applied after the user's explicit approval. Both invoice transactions now have
`dispatchType: Only for Invoice`, `effectiveQty: 0`, and their respective DN
references. DN 4552 now carries invoice 2873/2026-27 and DN 4551 carries invoice
2901/2026-27. Their physical quantities, rates and values remain unchanged.
Invoice values remain 126600.00 and 202560 respectively. No transaction was
created or deleted. Application evidence was reconciled with version checks;
the original requests are retained in reconciliation history and private backups.

The first dispatch bearer request was definitively rejected with HTTP 401 and
readback confirmed no change. The existing authorized service credential was
then explicitly selected. ERP ignored `linkedDnIds` mapping side effects, so
each exact DN primary key was separately patched with its approved invoice
number and read back. No uncertain write was replayed.

Final independent ERP order and exact FMS JOB 1668 / S.No 3169 item readbacks
both confirmed **6,300 dispatched and 1,400 pending**. FMS uses customer label
CBS PUBLISHERS, while the historical order uses the longer publisher label.
The durable repair record is `dispatch_reconciliation_repairs` /
`cbs-1668-3169-duplicate-physical-invoices`, status `VERIFIED`.
Private final evidence: `backups/cbs-1668-duplicate-physical/1797741400823/verified.json`.
