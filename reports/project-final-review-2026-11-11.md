# Project final review — 11 November 2026

Reviewed PDF save/duplicate/retention paths, Drive downloads and token storage, plate approval/save/reconciliation, authentication/workspace boundaries, background operations and scheduling, and the previously repaired dispatch paths. The full automated suite covers all workspaces. This is code and automated-test verification, not a production end-to-end certification.

## New findings fixed

1. **Shared Drive disconnect could be undone.** Deleting the token document allowed another browser's legacy cookie to recreate it. An already-running OAuth refresh could also overwrite a disconnect or a newer connection. Disconnect now leaves a disabled record with encrypted credentials removed. Legacy migration only inserts an absent connection; token refresh conditionally updates the exact stored connection it read.
2. **Drive storage errors looked like missing credentials.** A failed shared-token read previously fell back to legacy credentials, potentially restoring outdated credentials during a database failure. Status now reports disconnected/unavailable and real Drive use fails closed until shared state can be verified.
3. **Plate verification lacked item identity in the no-FMS fallback.** A source marker plus date/count could accept a receipt for another card/item when the approved item had no FMS identity. That fallback now requires the exact internal card ID and job name. FMS-backed items continue requiring the exact FMS identity.
4. **Valid plate saves could be blocked by incomplete ERP search.** If upstream search omitted the approved card, verification declared it missing without checking the catalogue. It now falls back to a fresh catalogue read, requires one exact internal ID, and still rejects closed cards, missing items and failed reads.

Seven added regression tests cover these cases and their safety boundaries. They use mocked credentials and isolated database/ERP services; no real account tokens or business records are changed by them.

## Dependency review

- Updated `zod` from 4.6.5 to 4.6.7 and `qs` from 6.16.0 to 6.17.1, addressing the installed versions flagged by npm. Raised the direct Zod minimum in package.json and updated the lockfile. Advisory references: [Zod](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5), [qs](https://github.com/advisories/GHSA-6pq8-jhm2-2vcw).
- Applied compatible automatic dev-tool dependency updates, then reran validation.
- Final **production** dependency audit: **zero known vulnerabilities**.
- Full audit still reports **seven moderate development-only package advisories**, propagated from the same [minimatch advisory](https://github.com/advisories/GHSA-g3hv-75wg-m249) through the TypeScript ESLint chain. Installed TypeScript ESLint is 8.72.2 and its nested minimatch is 10.2.6. `npm audit fix` did not clear these remaining reports. No forced major-version override was applied; this remains an explicit review finding.

## Final validation

- Full test suite: **1,180 tests; 1,176 passed, four skipped, zero failures**.
- ESLint passed.
- Production webpack build passed.
- Whitespace/diff checks passed.

Bridge files/settings, live ERP data, database retention data and deployment settings were not changed during this pass. Earlier bridge changes already present in the checkout were preserved. Production deployment and browser-based end-to-end verification remain pending; previously denied browser access was not retried or bypassed.
