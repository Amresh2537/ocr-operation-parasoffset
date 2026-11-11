# Dispatch matching and posting verification

Verified on 11 November 2026 at approximately 21:27 IST.

The matcher now treats `TAGS` and `TAG` as the same noun while preserving
specific product words, explicit JOB references, document identity, quantity,
ambiguity and pending-balance checks.

Invoice **29/2026-27**, challan **10965**, JOB **2185**, quantity **2,500** was
re-evaluated using the application's normal evaluation and audit path. A fresh
ERP GET identified transaction **59** (`TAG KOOTONS`). Its saved application
state is now **ALREADY_RECORDED**. No ERP write was sent. The differing party
spelling remains a visibility note. See
`dispatch-tag-reconciliation-2026-11-11.json` for execution evidence.

The local development server was restarted successfully on port 3000 to load
the fix in the resident worker. A separate database read after restart
confirmed the saved reconciled state. Bridge files and configuration were not
changed.

## New posting remains unconfirmed

This reconciliation is an existing ERP transaction, not a newly posted record.
Before restart, the active historical run was advancing but its new-post count
was still zero. A limited scan of 26 remaining tag entries with no stored
blocking flag other than a missing order found no new clean matches using
stored order data. This was not a fresh evaluation of every remaining voucher.
Two larger diagnostic scans were stopped before completion; neither produced
new-posting evidence.

Fresh ERP reads also established concrete conflicts in held candidates:

| Document | Tally evidence | Existing ERP evidence | Required reconciliation |
| --- | --- | --- | --- |
| POPL/11/26-27 | JOB 2048, quantity 564, challan 10959 | Transaction 4: same JOB/DN, quantity 563 | Resolve the one-unit quantity difference |
| POPL/29/26-27 | JOB 1599, quantity 2032, challan 10978 | Same DN has multiple product transactions; JOB 1599 transaction has quantity 46 | Verify the set/component allocation |
| POPL/138/26-27 | JOB 1599, quantity 2855, challan 11228 | Same DN is allocated across other JOBs/products | Verify the JOB and component allocation |
| POPL/347/26-27 | JOB 214, description says May fourth issue, challan 11671 | Challan belongs to JOB 259 / POPL/370/26-27; JOB 214 order says May third issue | Resolve the conflicting JOB, issue and document references |
| 432/2026-27 | JOB 1892, quantity 5600, challan 11496 | Transaction 862: same invoice/quantity, JOB 90 | Resolve the JOB mismatch before any resend |

No business values, order selections or quantity exceptions were guessed to
force a new posting. Successful new automatic posting still requires a clean
eligible voucher and subsequent fresh ERP verification.

## Validation

- All 261 dispatch tests passed, including application-level tag reconciliation
  without an ERP resend, conflicting identity/quantity cases and duplicate
  transaction ambiguity.
- ESLint and `git diff --check` passed.
