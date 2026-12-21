# Live dispatch resolution — 21 December 2026

Verified at 11:11 UTC / 16:41 IST. Fresh ERP GET evidence is in `dispatch-live-resolution-2026-12-21.json`.

- JAI SANTOSHI MATA WASTE PAPERS: all 24 previously pending Waste Paper invoices posted and verified. One older invoice remains correctly ALREADY_RECORDED. The saved guidance rule is now version 2, backend-enforced, using the existing non-job dispatch action. Source quantity, invoice values and duplicate safeguards remain enforced; old workaround production overrides are ignored by this policy.
- POPL/1588/26-27: all three physical products posted and verified as ERP #4586, #4587 and #4588, quantities 3,085, 3,048 and 117.
- Invoice 2918/2026-27: both products posted as invoice-only billing, ERP #4615 and #4616. Each has effective quantity zero. Fresh readback confirms physical DN rows #4586 and #4587 now name invoice 2918; #4588 remains unbilled by this invoice.
- One scheduled worker remains, PID 18032, running the final code. Last health read was IDLE with a fresh heartbeat and no last error. The pre-existing 16 verification-required entries remain 16; uncertain writes were not replayed.

The source invoice lacked a DN reference. Automatic linking now requires unique matching company, buyer, challan, JC, S.No, positive quantity, complete description and unit, with an invoice date within seven days after delivery. Fingerprints and source snapshots are revalidated before writing. Recorded DNs with products belonging to separate invoices use per-item DN IDs and zero additional physical quantity.

Also corrected queue preview's handling of a supplied OR filter: its attempt guard previously overwrote that scope. A detected broad repair queue was stopped between vouchers after eight held vouchers and zero ERP postings. The corrected queue was preview-checked at 26 explicitly selected vouchers before processing. An invoice recheck hit an optimistic concurrency conflict with the old worker; no uncertain invoice attempt was replayed. Subsequent guarded processing and final ERP readback verified the completed results above.

Validation: 939 dispatch tests passed, one skipped; ESLint and whitespace checks passed. Regression coverage includes missing-reference linking, ambiguous/wrong-party/changed-source rejection, preserved queue scope, partial-product billing, unrelated invoice ownership and shared-challan evidence.
