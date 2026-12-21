# Dispatch repair safety audit — 21 December 2026

Read-only audit: zero ERP writes and zero database mutations. Detailed readback is saved in `dispatch-repair-safety-audit-2026-12-21.json`.

- All 30 affected saved records were compared with fresh ERP primary-key reads. No quantity, identity, invoice-value or duplicate-invoice discrepancy was detected in this scope.
- DN POPL/1588 remains exactly three physical rows totaling 6,250 units. Invoice 2918 has two invoice-only rows with zero effective physical quantity. Its two DN products still name invoice 2918; the unrelated 117-unit product remains unbilled by that invoice.
- JAI SANTOSHI invoice-number lookups found no additional ERP rows for the audited invoices.
- Exactly one local dispatch worker was found, PID 18032. The final health read showed a fresh heartbeat, IDLE, no last error, with company automation enabled.
- The broader queue still contains five ERROR entries: invoices 1746, 1711 and 1532 report changing ERP pagination totals; 1881 reports ERP connectivity failure; 2842 reports an ERP lookup timeout. These are unresolved integration results, not evidence of duplicate posting or corruption. This audit did not retry or post them.
- Sixteen entries remain VERIFICATION_REQUIRED, matching the count before the repair. They were not replayed.

Validation: full repository suite — 1,986 passed, zero failed, five skipped. ESLint for the changed code and audit script, and whitespace checks, passed. These results establish consistency for the inspected records and checked paths; they do not establish that every historical review hold is resolved.
