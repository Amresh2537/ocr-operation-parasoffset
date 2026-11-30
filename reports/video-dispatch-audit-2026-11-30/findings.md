# Video dispatch audit — 30 November 2026

This is a read-only audit of the supplied video and the ERP IDs linked to this application's POSTED audit events. Database writes: **0**. ERP writes: **0**. No dispatch was reposted.

## Confirmed example

Invoice **2656/2026-27**, ERP **3717**, challan **2030**, JOB **833**, S.No **1807**, order **1600**.

The original item is 1,080 units at ₹48, with a printed amount of ₹51,840. Both ERP quantities are currently 1,080. The incorrect field is ERP `jobValue = 0`. The request omitted the invoice amount; ERP stored zero. The old verifier accepted the quantity/reference match without checking invoice value.

Video evidence: [source values at 0 seconds](frames/frame-0.jpg), [ERP response at 40 seconds](frames/frame-40.jpg), and [creator/status fields at 100 seconds](frames/frame-100.jpg).

The POSTED event is dated **28 November 2026 at 4:06 pm IST**. Its actor is recorded as a user in the application audit. ERP `createdBy` is blank. The original outbound request included order quantity 30,000; it should instead use that value only for internal ERP matching/capacity evidence.

ERP returned challan status Unmapped even though it returned dispatch order 1600 and challan 2030. The mapping/receipt workflow must be established separately; this audit does not infer or alter its status.

## Wider scan

| Measure | Count |
| --- | ---: |
| POSTED audit transaction IDs in scope | 188 |
| IDs returned by ERP register | 186 |
| IDs not returned | 2: 3523, 3404 |
| Positive physical quantity with zero effective quantity | 93 |
| Zero physical dispatch quantities among returned physical rows | 0 |
| Invoices with zero/missing job value; source comparison required | 102 |
| ERP challan status Unmapped | 184 |

Examples of physical/effective mismatches include ERP 3538 (1,008 / 0), 3537 (914 / 0), 3536 (1,032 / 0), 3533 (4,104 / 0), and 3316 (6,000 / 0). These are historical reconciliation candidates, not automatically approved patches. Invoice-only zero effective quantities were excluded from the physical mismatch list.

Full captured evidence is in [evidence.json](evidence.json). The scan checks application-linked posting IDs, not every manual/other-system ERP entry. Missing register IDs need primary-key investigation and must not be interpreted as proof of nondispatch.

## Prepared code changes

- Forward the source invoice amount, with exact allocation across splits; preserve genuine printed zero values. Keep uninvoiced DN values absent.
- Remove order quantity from final outbound create requests while retaining internal matching evidence.
- Reject invalid physical/effective quantities and require fresh monetary/quantity readback before success. Never resend a mismatched or unknown write.
- Hold further dispatches on an order whose existing physical/effective ledger is inconsistent, until that existing entry is reconciled. Invoice-only zero consumption remains valid.
- Record authenticated posting actor, mode, timestamp, source and attempt trace. Show the actor in the activity log. Keep prepared candidates distinct from the final request.
- Expose the field contract to MCP clients.

See [the field contract](../../docs/dispatch-field-contract.md) for the definitions, the intentional invoice-only zero case, and the ERP attribution/status limitations. Existing ERP values, including transaction 3717's job value, have **not** been corrected by this read-only audit. Future code changes are not proof that historical rows are fixed.
