# November 22 dispatch repair — 23 November 2026

## Application changes

- Effective reads/search/save/posting include saved JOB/S.No/challan/DN corrections. Historical dispatch document numbers supply challan; corrected S.No supersedes stale description text while original evidence remains retained.
- Keep the user-confirmed **Tally → Google Sheet → app** programmatic import, including `--apply`/`--watch`. Reuse structured data without another OCR/AI extraction. Remove blanket source-approval gates for complete records; factual conflicts, missing fields and ambiguous allocations remain blocked.
- Physical optional-accounting Delivery Challans can dispatch. Optional sales drafts, cancellations and removed lines cannot. Known Sheet-owned revisions stage amendments on the same ERP-linked row and retain their accepted baseline; uncertain writes and manual corrections remain protected.
- One linked DN/invoice pair shares physical ERP transactions. Invoice-first processing checks the entire allocation, creates an unrecorded DN once, then attaches billing by primary-key PATCH. A newly created DN backed by a verified invoice is billable from creation with zero DN job value until attachment. This matters because ERP PATCH cannot change its billing flag afterwards.
- Native ERP history supplies billing/link flags omitted by the service projection. Verification joins by primary key only after shared identity and values match. Existing nonbillable excess DNs are held before invoice mutation. Unknown/partial outcomes are read back without resending or replacing physical dispatches.
- Client posting rules have versions, history and client/item/JOB scopes, exposed by MCP list/set tools. Defaults: Penguin 5%, Surbhi 10%. Fresh cumulative capacity checks run under order leases, include the full batch and existing dispatches, and persist rule evidence before any permitted `isAdhoc` write. Rules cannot waive duplicates, wrong parties or DN allocations.
- Supported posted-source revisions update existing ERP primary keys under saved company authorization or explicit MCP posting. Quantity increases also use fresh cumulative checks and order leases. Unsupported identity edits remain held with precise blockers.

## Validation

The dispatch/Sheet regression suite passed **507/507**. Repository ESLint (excluding private local diagnostics), production build and production HTTP/authentication smoke checks passed. Targeted native-history and paired-write tests also passed after adding the precise pending-billing diagnostic. Local evidence is in ignored `output/dispatch-nov22-20261123/`; live source backups are in ignored `backups/penguin-1310-nov22-2026/`.

An earlier full suite had 1,432 passing, 35 failing and 4 skipped tests. The same 35 failure names reproduced on unchanged HEAD in `phase10-save.test.mjs` and `save-queue-integration.test.mjs`. Subsequent investigation found their historical fixtures lacked an upload-date anchor, causing new date warnings as the calendar advanced. Supplying the original fixture upload timestamps fixes these failures without changing production guards. The current full suite passes **1,496 tests, 4 skipped, zero failures**; lint, build and production HTTP/authentication smoke also pass. See [lookup follow-up](../docs/dispatch-lookup.md). Private diagnostic files are excluded from the commit.

## Live Penguin result

The saved Tally/Sheet source, full paged ERP ledger, job card and FMS were verified before writing. No fresh OCR or source-sheet rewrite was used. Job-card primary key **1411** is JOB **1310**; FMS **16552** is S.No **2582**, ISBN **9780143453277**, order quantity **3,000**. The job card and FMS agree on PO **4500052583**; saved source PO is blank. The report's different PO was not substituted into ERP master data.

The missing dispatch order was created and read back as **1996**. Exactly one physical transaction was created:

| Field | Verified ERP value |
|---|---|
| Transaction | **3660** |
| Challan | **1971** |
| Invoice | **2565/2026-27** |
| DN | **POPL/1402/26-27** |
| JOB / S.No | **1310 / 2582** (S.No verified through FMS) |
| Physical / effective quantity | **3,005 / 3,005**, counted once |
| Invoice rate / value excluding GST | **28.31 / 85,071.55** |
| Source DN state | **POSTED** |
| Source invoice state | **VERIFICATION_REQUIRED** |

The invoice number, DN link, rate and value were attached to transaction 3660 by PATCH and read back from native history. Its `is_adhoc` is true but **`is_billable` remains false**. This is an unresolved billing issue, not a completed invoice. The first live DN was created before discovering this ERP contract limitation; the application now supplies billing eligibility at creation for verified pairs and blocks existing incompatible DNs before mutation.

## External ERP work still required

1. Correct **only transaction 3660's billing eligibility** to `isBillable: true` in the ERP, preserving its primary key, both document numbers, physical quantity and invoice value. `PATCH /api/dispatch-service/transactions/3660` with this field returned **400: No updatable fields provided**. The native UI edit route `PATCH /api/dispatch/transaction/3660` returned **404: Transaction not found**, although both service and native GET history return this primary key. Mapping the supported Invoice status did not change billing eligibility. These are confirmed responses, not an inference from the application's allowlist. No replacement entry or repeat physical dispatch was sent.
2. Provide a supported existing-entry update contract for **challan/JOB/S.No identity corrections**, with fresh readback. The available PATCH contract does not establish these changes. The deployed browser's edit form also lacks them. The original supplied API reference is referenced at an old Mac path and was not found among accessible local/connected copies; this does not establish that no ERP-side implementation can be added.

After the ERP-side billing correction, run `node scripts/repair-penguin-1310.mjs --apply` to verify and settle the existing pair. A pending write is verified rather than resent; order creation is protected by a persisted one-time intent. The command defaults to a read-only plan without `--apply`.

## Rollout

Application commit **90077c373a8f17c657f97e01a51921ab7c2f0886** was pushed to `main`. The existing GitHub → Vercel integration reported **success: Deployment has completed**, deployment **B2DxihYwRipkJG5qn1A2fhGh7xUz**.

Initial requests to the old `https://ocr-operation-parasoffset.vercel.app` returned HTTP 402 `DEPLOYMENT_DISABLED`. The user subsequently identified the current app origin as **https://ocr-operation-parasoffset-livid.vercel.app**. That origin returned HTTP 200 at `/` and the expected unauthenticated 307 redirect from `/dispatch/entries`; its authenticated read-only MCP also worked. The earlier hosting diagnosis concerned the obsolete URL and does not establish a hosting block on the current app. `DISPATCH_MCP_PUBLIC_URL` now stores the current origin locally, and diagnostic scripts reuse it. No billing changes were made.

GitHub Actions showed `startup_failure` on this release and preceding unchanged commits; this is separate from the passing local checks and successful Vercel build. No automation policy, customer master, original source, unrelated order or global ERP write setting was changed during this repair.

Application fixes and partial live repair do not establish that the two external ERP requirements above are resolved, or guarantee that future source/API failures cannot occur.
