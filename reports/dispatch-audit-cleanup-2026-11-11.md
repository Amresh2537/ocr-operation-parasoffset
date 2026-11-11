# Dispatch audit XML cleanup

The cleanup removes only `extractedFields.source.tallyXml` and
`extractedFields.tallyXml` strings from existing `dispatch_audit` rows. The
audit entries, extracted business fields, timestamps, rules, flags, overrides,
ERP requests/responses, outcome and transaction IDs remain intact. Original
Tally XML in `dispatch_documents` and `dispatch_lines` is unaffected.

Each batch is backed up under the ignored private `backups/dispatch-audit-xml-*`
directories before any database update. The script writes gzip EJSON, flushes
the file to disk, reads and decompresses it to verify exact equality, and saves
a SHA-256 checksum. Updates compare the original XML value before removing it,
so a concurrent source change is skipped. No audit entries are deleted.

Commands:

```sh
# Read-only preview
node scripts/cleanup-dispatch-audit-xml.mjs
# Backup and remove existing duplicate XML
node scripts/cleanup-dispatch-audit-xml.mjs --apply
# Validate and preview a backup restore
node scripts/cleanup-dispatch-audit-xml.mjs --restore-dir backups/dispatch-audit-xml-TIMESTAMP
# Restore only absent XML fields, without replacing other audit fields
node scripts/cleanup-dispatch-audit-xml.mjs --restore-dir backups/dispatch-audit-xml-TIMESTAMP --apply
```

For an interrupted run, keep its backup directory and rerun cleanup. Already
cleaned rows are naturally excluded. A partially applied batch remains
recoverable from its verified backup. Keep all run directories when restoring.

`src/lib/dispatch-audit.js` now omits raw XML from new audit snapshots. This
prevention takes effect when the updated application is deployed. Existing
hosted code can continue appending XML until deployment; cleanup does not pause
or change the Tally bridge, receiving, processing settings or ERP writes.

Logical BSON data size should fall. MongoDB can reuse freed storage internally;
allocated on-disk storage need not shrink immediately. This script does not run
compaction or change indexes.

Validation: audit/source-summary, compare-and-set cleanup/restore, retained ERP
evidence and fetch-history/status tests pass; ESLint passes.

Live cleanup completed at 2026-11-11 16:39:32 IST across three runs. Network
monitor timeouts interrupted the first two runs; retry excluded cleaned rows.

- 13,753 audit rows cleaned, zero compare-and-set conflicts.
- 55,012,000 XML string bytes removed and backed up (55.01 decimal MB).
- Audit logical size: 102,903,445 bytes before the first run; 50,103,913 bytes
  after the last run. Concurrent new audit entries account for the difference
  between the net reduction and removed XML bytes.
- Audit row count rose from 26,571 to 26,997 during cleanup; no audit rows deleted.
- Allocated collection storage: 18,198,528 to 17,690,624 bytes; indexes remain.
- All XML rows present at the final run's start were cleaned; its bounded
  verification returned zero remaining matches. New audits can still include
  XML until the prevention code is deployed.
- All 56 backup batches were independently decompressed, checksum-verified and
  validated against the restore allowlist after cleanup. The verification
  summary is in `dispatch-audit-backup-verification-2026-11-11.json`.
- Latest source receipt observed in the completion check: 16:36:37 IST.

Validation: 15 targeted audit, restore, fetch-history and status tests passed;
ESLint passed. No bridge changes, source document/line writes, index changes,
collection deletion, compaction or ERP calls were performed by cleanup.

Final read-only check at 16:42:22 IST: logical audit size 50,378,036 bytes;
27,044 audit entries; 210 newer XML snapshots (840,000 string bytes) were
present outside the cleanup pass. These show that hosted prevention still
requires deployment; receiving was intentionally left active. Latest document
receipt observed: 16:40:42 IST. The verification made zero database writes.
