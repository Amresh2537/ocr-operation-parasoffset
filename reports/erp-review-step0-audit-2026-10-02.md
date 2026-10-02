# Review mapping audit — Step 0 — 2 October 2026

Application code and MongoDB/ERP records were not changed during this audit. The audit replayed read-only ERP GET requests using the configured application credentials and read the two existing extraction rows from MongoDB. Raw requests, filters, responses, candidates and ranking results are in `erp-review-step0-audit-2026-10-02.json`.

These are replayed requests, not a recovered historical request log. The saved `autoReadiness` results independently corroborate the current failures. No OpenAI extraction or ERP completion write was performed.

## Findings

1. The numeric matching and final validation incorrectly require a separate top-level ERP job-number field. The job-card endpoint does not supply that field on JC 397.
2. The job-card mapper and name ranker ignore the actual nested ERP job-name fields. This also makes name matching fail on otherwise useful results.
3. Name searches are restricted to the PDF production date's one financial year. Older open cards really are excluded. This is not the cause of A's empty results: A remains empty without an FY filter.
4. JC 397 is a conflicting candidate for B: its client/title and only operation disagree with the PDF. Removing the missing-number error alone would not make that card a valid mapping.
5. A's Sakurai machine can be resolved independently, but both existing flows defer machine resolution until a Job Card is found.
6. The date normalizer flags all short years for confirmation, without considering a recent-date window.

## A — post press (2).pdf, Page 1 Row 1

Saved extraction: `jobNumber=null`, `jobName=VPKO 4612`, `jobNameSearch=VPKO 4612`, `clientName=null`, `processType=UV COATING`, `sourceMachineName=Sakurai`, `quantity=500`, `workDate=2026-09-28`, `dateNeedsConfirmation=true`.

The user describes the source process as “Scodex U.V.”; the current stored extraction has normalized it to UV COATING. This audit did not re-read the physical PDF to verify that transcription.

The implemented name-search terms are `VPKO 4612`, `VPKO`, and `4612`. All requests below returned HTTP 200 with an empty array. Job-card searches do not send a status filter.

| search | Current FY: fyStart=2026-04-01, fyEnd=2027-03-31 | Previous FY: fyStart=2025-04-01, fyEnd=2026-03-31 | No FY filter |
| --- | ---: | ---: | ---: |
| VPKO 4612 | 0 | 0 | 0 |
| VPKO | 0 | 0 | 0 |
| 4612 | 0 | 0 | 0 |

Exact encoded paths and raw responses are logged in the JSON. There are no returned candidates to reject. The stored readiness error is “No unique, strong ERP Job Card match was found from the Job Name. Select one manually.”

`GET /api/schedule/machines` returns `{id:45,name:"SAKURAI",type:"post_press",units:"sheets"}`. The existing machine ranker resolves “Sakurai” to #45 with score 1, high confidence, reason “ERP name”, and no ambiguity. A special alias is not needed for this spelling. Readiness throws on the missing card before reaching machine ranking; the modal only invokes `loadOptions()` when a card is selected. That sequencing explains the blank machine despite a resolvable name.

No operations for A can be verified without a resolved Job Card. The actual A Job Card and any PO/lot/reference relationship to 4612 remain **unverified**. Empty search responses do not prove the card does not exist under another name or reference.

## B — post press (2).pdf, Page 3 Table Row 2

Saved extraction: `jobNumber=397`, `jobName="Pinwheel Book (I Can Colour Princess)"`, `jobNameSearch="Pinwheel Book I Can Colour Princess"`, `clientName=null`, `processType=LAMINATION`, `sourceMachineName=null`, `quantity=850`, `shift=Day`, `workDate=2026-09-28`.

The stored source machine is absent. A “Lamination MIC” ranking in the JSON is explicitly an illustrative diagnostic term, not a verified transcription of this row.

The implemented numeric lookup is `GET /api/job-cards?search=397`, with **no FY or status filter**. It returned exactly one raw candidate:

| Meaning | Actual ERP field/value | Current application mapping |
| --- | --- | --- |
| Internal record ID | `id=416` | Used only as a fallback if JC number is absent |
| Job Card number | `jobCardNumber=397` | 397 |
| Separate production job number | `jobNumber`, `jobNo`, `productionJobNumber` all absent | Empty string |
| Old-job reference | `oldJobNo=""` | Ignored |
| Client | `clientName="INNOVATIVE PRE-PRESS & PRINT PVT. LTD."` | Correctly mapped |
| Title | `jobNames[0].name="CALL PLUS POCKET"`; `productItems[0].nameOfJob` has the same title | Empty: mapper only checks top-level `jobName`, `name`, `title` |
| Description | `jobSpecDescription` contains printing on PP White Sheet and sheet dispatch | Ignored by name ranking |
| Status | `status="confirmed"` | Correctly mapped |

“ERP Job No. missing” means the application could not find any of its three top-level number aliases. It does **not** mean JC 397 is missing. The returned card has a distinct internal ID 416, JC number 397, and no separate production-number field. The schedule endpoint calls this card's identifier `jobNumber=397`. A separate production-number identity is therefore **not established** by the card response; its absence should not be treated as a contradictory number.

Current rejection paths:

- Readiness `findCard()` compares only the separate number aliases, so rejects the single JC 397 result and records “PDF Job No. 397; ERP returned JC 397 / Job ?”.
- Modal `findCards()` makes the same comparison, so does not auto-select or pre-select the single candidate.
- Final `verifySelectedCard()` finds JC 397 but then rejects its absent separate number field with the reported “Job No. missing” error.
- The numeric path does not fall back to name search and does not cross-check the source title/client.

## JC 397 operations and lamination representation

`GET /api/schedule/operations?status=all&jobCardNumber=397` returned exactly one row:

| Field | Value |
| --- | --- |
| `operationKey` | 8268 — row key used as the application's completion operation ID |
| `operationId` | 62 — upstream operation definition ID |
| `jobNumber` | 397 |
| `operationName` / `type` | PRINTING / printing |
| `jobName` / `component` | CALL PLUS POCKET / CALL PLUS POCKET |
| `machineName` / `machineId` | CD-6LX / 7 |
| `totalQty` / `workedQty` / `pendingQty` | 800 / 750 / 50 sheets |
| `status` | Pending |

JC 397 has **no LAMINATION operation** in the schedule response or its populated card operation loads. Its other load row is blank, not lamination. The existing ranker gives PRINTING a 32% lexical suggestion for LAMINATION, low confidence, and `autoSelected=null`. The 32% result is a suggestion, not an auto-selected operation; the UI lacks the more specific missing-operation explanation requested.

Other live schedule rows explicitly store lamination as **both** an operation and an assigned machine: `operationName=LAMINATION`, operation definition `operationId=1`, `type=operations`, `machineName=AUTO LAMINATION`, `machineId=12`. AUTO LAMINATION #12 and MANUAL LAMINATION #48 are distinct machines. “Lamination MIC” scores 0.5 against both and is ambiguous, so assigning #12 from that generic term alone is not justified.

The PDF title and client context disagree with INNOVATIVE / CALL PLUS POCKET, and 850 exceeds the only operation's pending 50. JC 397 should not be silently accepted for this source row merely because the numbers match.

## Wider name and financial-year diagnostics

- `GET /api/job-cards?search=Pinwheel` returned 56 raw cards. Current name ranking gives zero to these cards because their names live in nested fields that it does not read.
- `search=I Can Colour Princess` returned zero. This exact phrase does not match the hyphenated spelling of the useful title below; broader/token searches matter.
- Diagnostic inspection of nested names found JC **814**, client PINWHEEL PUBLICATIONS, with `jobNames[].name="I CAN COLOUR- PRINCESS"`. It is a title candidate only. Its eight current schedule rows contain PRINTING, FOLDING, GATHERING, CENTER PINNING and DIE CUTTING; **no LAMINATION**. This audit does not establish it as the correct B mapping.
- Pinwheel with FY 2026-27 returned 49 cards; FY 2025-26 returned 7. Older JC **2073**, dated 10/03/2026, `status=in_progress`, is present in the previous-FY response and absent from the current-FY response. It still has a pending LAMINATION row. This confirms that the current single-FY name lookup misses older open work.

The FY restriction originates in `financialYearForDate(workDate)` and the two query parameters added in `searchErpJobCardsByName()`. It is an application choice, not a necessary condition demonstrated by the ERP contract. No open/pending prioritization is implemented for job-card search; operation lookups request `status=all`, then the app discards `excluded` and `completed` rows.

## Date evidence

Calling the current `suggestedProductionDate("28-09-26")` yields `{value:"2026-09-28",confirm:true}`. The `confirm` condition is simply “year text length is not four, or starts with an apostrophe”. It has no ±45-day logic. The date is four days before the user's stated today, 02/10/2026, and day 28 is not a day/month ambiguity. The warning is therefore a current-code behavior, not evidence that this particular date is uncertain.

## Verification boundaries and next implementation requirements

Verified: two saved extraction rows, all listed ERP GET responses, actual field topology, JC 397 operation inventory, lamination representation, Sakurai resolution, older-FY exclusion, and current date/operation scoring behavior.

Unverified: A's actual Job Card; B's correct lamination Job Card/component; the physical PDF transcription; whether the ERP search indexes every PO/lot/reference field; machine-history policies; and the unspecified Phase 7 auto-save contract.

Step 1 should first normalize the actual nested ERP response shape, then correct ID matching with title/client conflict checks and a name fallback. Removing only the missing-number block could admit the wrong JC 397. Later steps can decouple machine/date suggestions from card resolution and improve the modal messages. No Step 1–6 implementation or acceptance-test claim is made by this Step 0 report.

## Code locations

- `src/lib/erp-job-search.js`: search terms and one-FY filter.
- `src/app/api/erp/job-cards/route.js`: card field mapping and 0.8 modal name threshold.
- `src/app/api/entries/readiness/route.js`: separate-number matching, 0.35 readiness name threshold, and machine ranking after card selection.
- `src/lib/erp-entry.js`: final separate-number rejection.
- `src/components/Dashboard.js`: exact-number auto-selection and option-loading dependency.
- `src/lib/production-auto-match.js`: top-level name ranking.
- `src/lib/operation-matcher.mjs`: low-scoring operation suggestions.
- `src/lib/production-date.mjs`: unconditional short-year warning.
