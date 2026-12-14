# Dispatch hold/error root causes — 14 December 2026

Live read-only evidence at 2026-12-14T06:36:23.295Z. Scope: currently pending source-present rows from 2026-08-01 through 2026-12-14. No ERP writes, queue resets, source approvals, quantity exceptions or historical corrections were performed for this diagnosis.

3562 pending rows span 1644 vouchers. 913 charge-only context rows must not be posted as physical dispatches. The remaining 2,649 rows have these mutually exclusive primary classifications; voucher counts overlap between categories.

| Primary cause | Rows | Vouchers | Resolution |
| --- | ---: | ---: | --- |
| erp_connection_error | 882 | 547 | Retry fresh ERP reads after credential recovery; never resend uncertain writes. |
| delivery_dependency_or_identity | 207 | 141 | Verify/post eligible DNs first, then bind invoice billing with zero added physical quantity. |
| quantity_conflict | 291 | 190 | Verify existing counted deliveries and real remaining balance; do not automatically increase PO quantities. |
| matching | 914 | 542 | Recover/confirm original JC and S.No or resolve a unique admissible ERP allocation. |
| other_review | 178 | 76 | Resolve the specific charge/value allocation or stated review issue. |
| duplicate_or_document_conflict | 42 | 31 | Verify exact document identity against existing ERP records before any new dispatch. |
| source_conflict_or_allocation | 133 | 100 | Supply missing source details or explicit component allocation from the original document. |
| not_evaluated_or_ready | 2 | 2 | Perform fresh ordinary evaluation. |

Of 882 technical-error rows, 881 retained Unauthorized errors from the earlier run; one retained a pagination-total-change error. Fresh read-only checks succeeded for 3/3 sample vouchers:

- POPL/699/26-27: REVIEW_REQUIRED; Dispatch quantity 2480 exceeds pending quantity 0 on ERP order 1157.
- POPL/700/26-27: REVIEW_REQUIRED; No verified ERP item could be resolved for this source line. Check the JC, S.No, buyer and product; a dispatch order is not required.
- POPL/701/26-27: REVIEW_REQUIRED; No verified ERP item could be resolved for this source line. Check the JC, S.No, buyer and product; a dispatch order is not required.

Credential recovery is not proof these sources are ready. For example, DN 699 now reaches ERP but finds zero pending capacity; DNs 700/701 still need a verified allocation. No source references or quantities were invented.

## Code correction

The existing queue admission considered every voucher in its processed prefix permanently known until the whole run finished. Consequently, DNs that failed pre-write reads could stay behind while dependent invoices were checked and held. Automatic preview now marks only stale technical ERROR rows without an attempt or known ERP transaction. Admission allows one retry per voucher per run, with at most 20 technical retries per admission. DNs keep their normal priority ahead of invoices. Completed prefix and in-flight claim remain unchanged; state/source/authorization/duplicate/capacity checks still run immediately before posting. Rows in POSTING/VERIFICATION_REQUIRED or with a previous write attempt are excluded.

Source-held queue results now report actual missing/conflicting source details instead of incorrectly saying that explicit approval is always required.

Validation: 860 dispatch tests passed, one skipped. New tests cover retrying a consumed technical-failure DN before later invoices, bounded retries, no repeat of uncertain writes/known ERP IDs, cooldown, in-flight claim preservation, manual-run exclusion, and exact source-hold messages. ESLint and whitespace checks passed.

This new retry/message correction is local and needs deployment. The diagnosis does not promise every held entry will post: source and quantity conflicts remain real blockers requiring evidence. Queue processing percentage is not a posting success rate; admitting technical retries adds work to its denominator.
