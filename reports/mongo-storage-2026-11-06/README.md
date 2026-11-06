# MongoDB space-quota investigation — 6 November 2026

Read-only diagnostics at approximately 1:07 PM IST confirm MongoDB is rejecting sync updates with `Executing this update would put you over your space quota`. No database records, indexes, retention settings, or cluster configuration were changed.

| Shared cluster usage | Data + index bytes | MiB |
| --- | ---: | ---: |
| paras_pdf_extraction | 392,398,171 | 374.2 |
| sample_mflix | 142,123,672 | 135.5 |
| Other authorized databases | 3,318,433 | 3.2 |
| Total | 537,840,276 | 512.9 |

The observed size and quota failure are consistent with a 512 MiB Free-cluster limit. Actual cluster tier and configured limit were not retrieved from the Atlas management console. MongoDB documents a 0.5 GB Free-cluster cap based on uncompressed BSON documents **plus associated indexes**, across collections. Physical compressed storage is a different metric and must not be used to conclude that quota remains available. See [Atlas Free Cluster Limits](https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/).

## App storage contributors

Logical document sizes, excluding indexes:

| Collection | Documents | Bytes |
| --- | ---: | ---: |
| dispatch_documents | 1,001 | 121,014,595 |
| dispatch_lines | 2,118 | 101,959,919 |
| dispatch_audit | 19,716 | 62,566,181 |
| entries | 3,759 | 57,431,438 |

The current source-retention layout stores returned source/XML in the document, inventory lines, and each line's sourceOriginal snapshot. The largest fields measured were document source (~86.3 MB), document lines (~34.0 MB), line sourceOriginal (~34.5 MB), and line source (~33.0 MB). Line candidateOrders uses another ~25.4 MB. Field-level size measurements include a small wrapper overhead and should not be summed as exact collection totals.

Audit extractedFields accounts for approximately 44.4 MB. There are 19,716 audit events for 2,118 stored item lines. Ingestion writes an audit snapshot on every received sync attempt, and evaluations write further events. The audit includes over 11,000 ingestion events in UNPROCESSED/REVIEW_REQUIRED alone, plus 6,642 unmatched-review evaluations. This demonstrates repeated history storage; event repetition is not itself proof of duplicate business vouchers.

## Operational effect

The last observed successfully recorded batch completed at 12:55:35 PM IST (2 vouchers / 9 items). The 12:56 and 12:57 batches failed on quota. Existing collection counts show how far storage has progressed; they do not prove completeness of the failed batches or of all Tally history.

## Remediation choices — not executed

1. If `sample_mflix` is unused, confirm its ownership/use and retain a backup before removing it. It accounts for about 135.5 MiB of quota usage. A sample-like name alone is not authorization to delete it.
2. Increase cluster capacity if required for the complete February-onwards history. This requires an explicit paid infrastructure change and was not performed.
3. Reduce future growth: keep complete versioned source evidence once, reference it from line/audit records, avoid repeating unchanged source snapshots on every sync, and store compact ERP candidate summaries. Preserve corrections, write intents/results, immutable receipt history, and source-download behavior. Any existing-data migration needs backup and verification before deletion.

Detailed evidence: [collection and field sizes](summary.json), [shared cluster sizes](cluster-summary.json).
