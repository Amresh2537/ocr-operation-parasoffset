# PDF review timeout — 22 December 2026

The supplied 58-second recording shows the individual PDF production review for JC 1443. Its ERP options remain loading from roughly 0:06 through 0:41, followed by the read-timeout message around 0:47. The clip has no audio track.

Fresh read-only ERP measurements identified the blocking dependency:

| Read | Result |
| --- | --- |
| Operations for JC 1443 | HTTP 200, eight rows, 960 ms |
| Job-card search 1443 | HTTP 200, one card, 950 ms |
| Machine catalogue, concurrent probe | No completed response within 18 seconds |
| Machine catalogue, independent second probe | No response headers within 25 seconds |
| Authenticated `/api/machines` master, using the new production reader | HTTP 200, 37 unique machines, 579 ms |

The options API awaited operations, the job card and the full machine catalogue together. The common transport allowed two 30-second read attempts. Consequently, a stalled machine read kept otherwise available operations hidden and eventually failed the complete review-options request.

Changes:

- PDF review, readiness, save validation, automatic group processing, group AI context and the connection test now read the authenticated `/api/machines` master used by the ERP's own frontend. JC 1443's scheduling machine IDs/names were cross-checked against this catalogue and matched. The legacy scheduling catalogue is retried only when the master route is absent (HTTP 404/405), not after denied access, server errors or malformed data.
- Individual and group reviews request card/operation options independently from machines. Existing callers that request complete options retain their contract.
- Interactive machine reads have one 12-second upstream attempt, with a bounded browser request and an explicit **Retry machines** action. A retry preserves the selected JC/operation. Interactive and normal reads use separate in-flight caches so this limit cannot shorten readiness or save validation.
- A late machine result is retained when the reviewer changes cards in the same individual review; results from an older review cannot replace a newly opened review's machine catalogue.
- No machine list is fabricated. Confirmation remains blocked until the selected machine is available in the verified catalogue. Card identity, financial-year scoping and ERP write/readback safeguards remain enforced.
- Other ERP read deadlines retain their existing defaults. Writes retain their fixed deadline and are never automatically retried.

Validation covers the operation-only API with a stalled machine dependency, the existing complete-options contract, wrong financial-year keys, delayed catalogues, failed-catalogue retries, group confirmation, master-catalogue ID/name validation, authentication failures, compatibility fallback and unchanged write retry safeguards. Results are recorded in the local `output/pdf-timeout-*` and `output/pdf-machine-*` logs.

Final validation: 2,046 tests passed, five skipped and zero failed (2,051 total). Full ESLint reported zero errors/warnings. The production build passed. A live call through the new production catalogue reader returned the 37 unique ERP machines in 579 ms using only `/api/machines`.

The scheduling endpoint itself is unchanged; this application's machine reads use the responsive, authoritative ERP master instead. The changes require deployment before the hosted UI uses them. No ERP record was written while diagnosing or testing this issue.
