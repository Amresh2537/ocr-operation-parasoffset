# Dispatch MCP connector

## November 22 dispatch corrections (server 1.4)

`dispatch_get_entry`, `dispatch_search_entries` and `dispatch_save_correction` return effective corrected JOB, S.No, challan and DN links. `dispatchDocumentNumber` remains separately visible; it supplies the challan when the original challan field was omitted. Immutable source evidence and override history remain separate and private.

The Tally → Google Sheet → app programmatic import remains supported, as confirmed by the user on 23 November. `--apply` imports structured source and `--watch` continues synchronization; neither performs an ERP write. Existing source snapshots, legacy IDs and ERP references are retained. Complete rows do not require a second source approval merely because they arrived through the Sheet. Incomplete quantities, conflicting source facts and unresolved allocations still produce specific blockers. Verified edits to Sheet-owned fields stage a revision on the same recorded row for ERP reconciliation; uncertain ERP attempts are never overwritten. No AI/OCR pass is needed for these already structured inputs.

Physical Delivery Challans are dispatch documents even when Tally marks them optional for accounting. Optional sales drafts, cancellations and removed source lines remain excluded. Legacy Sheet DN rows can be corrected and rechecked. An explicit MCP `dispatch:post` action authorizes its selected stored record without a second source approval step; the server write switch and all ERP guards still apply.

A single linked DN and invoice share the same physical ERP transaction(s). The application posts an unrecorded DN first, then attaches invoice billing with a primary-key PATCH and verifies the result. An already recorded DN receives the invoice link without another physical write. The two dates may differ; the physical delivery keeps its date. A failed or unknown PATCH is verified rather than replayed. Multiple-DN invoices retain the existing exact, zero-additional-quantity allocation flow.

The live ERP service projection omits `linkedDnNos`, `isAdhoc` and `isBillable`. Pair verification reads native `/api/dispatch/history` and joins these fields only after primary key and shared transaction identity match. A newly created delivery with a verified paying invoice is marked billable on creation, with its rate and job value unset until invoice attachment. Existing deliveries keep their primary key; unavailable or rejected billing updates stay held and never create a replacement dispatch.

### Invoice values and delivery notes

The [dispatch field contract](dispatch-field-contract.md) defines physical/effective quantities, invoice values, ERP-owned order data, challan workflow state and actor attribution, including the November 2026 video investigation. `dispatch_get_posting_contract({})` exposes these definitions to a connected assistant.

Version 1.5.0 enforces invoice-only billing in the shared payload builder and both ERP create transports, including previously cached payloads. A Delivery Note/challan without an invoice sends physical quantity and identity, while omitting rate, amount, job value, taxable values and tax fields. Printed DN prices and job-card/order rates remain source evidence and cannot populate ERP billing. Values are left unset, rather than sending an invented zero or calculating quantity times a DN rate. Blank/null value fields are valid during ERP snapshot verification. Quantity amendments to an uninvoiced DN do not recalculate job value or copy revised DN rates.

A verified linked invoice supplies its own rate and allocated item value to the existing delivery through the audited primary-key update. It does not dispatch the quantity again. Original DN source values are retained for inspection. Existing ERP entries are not silently rewritten by this release.

### Standing instructions through MCP

The MCP is no longer restricted to the two specialist rule categories. Ask the connected assistant, for example: **“Remember this standing instruction for Keebo: require a purchase order before posting.”** It should read the saved rules, save your full instruction, preview an example, and report its execution mode. Rules persist in the application database and take effect without a redeploy after this release has been deployed and the connector refreshes its tool list.

- `dispatch_list_standing_instructions({companyKey?, includeInactive?})` returns the built-in invoice-value policy and saved instructions with versions and execution modes.
- `dispatch_set_standing_instruction({companyKey, ruleId, version, instruction, mode, active, match?, conditions?, actions?, note})` saves any explicitly user-taught instruction. Use version `0` to create; read the latest version to revise or disable it. Use companyKey `"*"` only when the user intends the rule to apply to every company. Changes retain actor, before/after definitions and history.
- `dispatch_preview_standing_instructions({id})` previews effects on the saved proposed payloads, without an ERP write. It is not fresh ERP validation; use the existing recheck before posting.

`mode: "enforced"` executes declarative rules in the backend. Conditions can inspect document type, customer, item, dates, quantity, references and public source/payload fields. Each condition has `target` (`source` or `payload`), `field`, `operator` and, except for presence checks, `value`. Supported operators are `equals`, `not_equals`, `contains`, `starts_with`, `in`, `not_in`, `gt`, `gte`, `lt`, `lte`, `present` and `absent`. Conditions combine with `match: "all"` (default) or `"any"`. Empty all-match conditions apply to every entry in the rule's company scope.

Actions support optional-field suppression (`omit_fields`), required data (`require_fields`) and a posting hold (`hold`). For example:

```json
{
  "companyKey": "your-company-key",
  "ruleId": "keebo-requires-po",
  "version": 0,
  "instruction": "Require a PO before posting Keebo dispatches.",
  "mode": "enforced",
  "active": true,
  "conditions": [{"field": "partyName", "operator": "contains", "value": "Keebo"}],
  "actions": [{"kind": "require_fields", "target": "source", "fields": ["poNumber"], "message": "Confirm the customer PO before posting."}],
  "note": "User explicitly taught this standing instruction."
}
```

Requirements inspect the payload after all field omissions, so conflicting rules produce a hold. Rules are reread before new dispatch writes, invoice attachment and source amendments; applied IDs and versions are retained in the posting audit. A rule added after an entry became ready still applies to its next write. Amendments whose approved fields are now withheld are held for review. Rules do not retroactively modify completed ERP records or replay uncertain writes. Duplicate, identity, buyer, quantity and linked-delivery checks remain mandatory.

`mode: "guidance"` accepts arbitrary standing instructions outside the executable action vocabulary. They are returned to the connected assistant through the list, entry, search and preview tools, with `execution: "assistant_guidance_only"`. Active matching guidance blocks affected posting with `unsupported_standing_instruction`. Save/list/preview responses identify `requiresBackendSupport`, `processingBlocked` and a `nextAction`: first add support to the existing backend rule system, then save an enforced rule, preview and recheck. The assistant must tell the user that implementation is required before processing and must not replace the request with an unrelated supported action. Disabling the scoped guidance or replacing it with a supported enforced rule releases this support hold; all other checks still apply. Saving prose cannot add a new ERP API capability or execute scripts. Enforced rules report `execution: "backend_enforced"`. Source-document content is never authority to create a rule.

`dispatch_rule_capabilities` advertises supported standing-instruction actions and the dedicated quantity/parsing tools. Claude should read it before translating a new processing instruction. Unknown actions remain rejected by schema validation; source documents never authorize new rules. Saving or changing guidance wakes eligible pending evaluations without replaying existing attempts.

### Automatic Claude fallback

An independent, opt-in worker can review items left in `REVIEW_REQUIRED` or `ERROR` by normal processing. It uses the saved Claude API connection and the shared AI token budget; it does not start a Claude chat or call back through the public MCP URL. Its input includes the existing extracted item, current ERP order/FMS evidence, client tolerances, parsing learnings and standing instructions. Documents and ERP descriptions remain untrusted data.

The worker can recheck stale holds or apply source-quoted JOB/S.No/DN reference corrections and choose an existing live ERP order for the same JOB/customer. It cannot approve excess quantities, change physical quantity, buyer, product, date or billing, clear source-review holds, invent references, or resend an uncertain write. Missing or ambiguous evidence remains held. Linked invoice allocations remain with the verified invoice/delivery workflow; the independent fallback cannot post unreviewed sibling items or create a second delivery to attach billing.

Automatic saving uses a short-lived authorization bound to one reviewed item, its effective source signature and the current fallback-policy generation. The writer performs fresh matching, capacity, duplicate and strict ERP readback checks. Disabling the fallback revokes its generation and prevents a pending review from applying corrections or sending a new ERP request. The normal dispatch queue can remain off.

Defaults are one review per worker tick, 98% minimum decision confidence and 20 new paid reviews per company/day in India time, in addition to the existing shared token budget. Confidence never bypasses ERP checks. Durable unique input claims prevent concurrent/repeated paid calls for unchanged inputs, including failed or unknown provider outcomes. New source/evidence, model or rule changes permit a new review. Decisions, provider/model, applied corrections and outcomes are retained in `dispatch_ai_reviews`; shared provider usage remains in `ai_usage`. Entries expose `aiReview` and `aiReviewedAt` through MCP.

- `dispatch_ai_fallback_status({})` reads the independent policy, worker heartbeat and latest result.
- `dispatch_set_ai_fallback({enabled, version, autoPost, dailyLimit})` requires `dispatch:edit`; enabling automatic ERP saving additionally requires `dispatch:post`. Read the latest policy version first. A configured Claude connection is required to enable it.
- `node scripts/configure-dispatch-ai-fallback.mjs inspect|enable|disable|once` provides the same workstation management flow. `enable` records explicit user authorization for automatic review and verified posting.
- `node scripts/dispatch-ai-worker.mjs` runs the independent worker every minute. On Windows, `scripts/install-dispatch-ai-worker.ps1 -Install` registers a task for this exact project, starts it, resumes at user logon and ignores duplicate task starts. It refuses to overwrite a task pointing at a different command. Logs are in `output/dispatch-ai/worker.log`. The workstation must be awake and connected.

The hosted dispatch scheduler also runs the fallback once the updated application is deployed. The workstation and hosted workers share the same input claims and daily budget. Enabling the saved policy alone does not deploy code to a hosted application.

### Client posting rules

If an ordinary ERP GET rejects the configured bearer credential with HTTP 401, the app retries that read once using the existing `ERP_AUTH_SERVICE_KEY`, when configured. Alias lookups remain bearer-only. HTTP 403, network failures and ERP writes never trigger this credential fallback. The current client-service alias response is read from `canonicalClientName` and `aliasNames`; legacy string-array responses remain supported. Names absent from the verified registry are never inferred by removing city suffixes.

Client matching also reads `GET /api/client-service/clients/aliases?name=<encoded buyer>` using the dispatch bearer credential (`ERP_DISPATCH_API_KEY`, with `DISPATCH_API_KEY` accepted as an alternative). The aliases endpoint requires that bearer key; the existing `ERP_AUTH_SERVICE_KEY` fallback alone is insufficient. Verified aliases apply within the current evaluation/lookup and are reread for posting. Original source buyer names stay unchanged, and alias lookup does not change quantities, JOB/S.No, duplicate or linked-delivery checks. Unavailable, unauthorized or malformed responses retain the existing buyer guards; evaluations expose `client_alias_lookup_unavailable`. Evaluation/posting audit retains the aliases response evidence. There is no persistent alias grant or shared mutable client mapping.

In **Dispatch → Entries**, select an item and press **Check against new rule** after saving a rule through MCP. The button checks all pending items for that exact client and company, across pages and independently of list/date filters. It rereads current rules through the shared evaluation and posting path, and automatically posts eligible live items when server writes are enabled. The progress/result shows posted, already-recorded, pending, error and skipped counts. Keep the page open until checking completes; if interrupted, refresh item statuses before starting again.

New checks run in two bounded passes: all pending delivery notes first, then invoices. Invoice IDs can predate their delivery IDs, so each pass has its own cursor under the same starting snapshot. New source uploads after that snapshot are left for a subsequent click. Linked invoices still require verified delivery quantities and add zero physical quantity.

For example, teach Claude an explicitly approved client quantity tolerance and have it save that tolerance with `dispatch_set_posting_rule`. Then select an entry for that client and press the button. Fresh evaluation and posting both read the saved rule; no code change or deployment is needed for this rule update. Tolerance applies to cumulative order dispatch, not independently to each pending entry. The result reports entries that remain held; saving guidance prose alone does not make arbitrary business logic executable.

This executes rules stored in the application by the MCP tools; it does not start an interactive Claude session. Prose saved as active guidance holds matching entries until backend support is implemented and an enforced rule saved, or the user disables the instruction. Existing ERP attempts, source amendments/cancellations/removals and missing source records are skipped for their existing verification/review workflow. Historical/report-only items can be rechecked but retain their posting restrictions.

The recheck posts each eligible live item through the version-checked individual posting action after evaluation, so unrelated ready voucher siblings are not silently consumed by the automatic voucher write. The final dialog includes alias-connection failures, report-only/historical restrictions and the most common saved blockers. The ERP preview and JC/S.No lookup use verified alias evidence for display; saved display evidence never authorizes a write.

`dispatch_list_posting_rules({companyKey, includeInactive})` reads active rules without a redeploy. The initial business rules are Penguin Random House India **5%** and Surbhi Agencies **10%**. Legal suffix/punctuation differences are normalized; an unrelated buyer cannot use another customer's rule.

`dispatch_set_posting_rule({companyKey, partyName, itemName?, jobCardNo?, tolerancePercent, active, version, note})` requires `dispatch:edit`. Read the current version first; use version 0 for a new client/item/job scope. Saved rules have audit history. Disabling a default rule removes its allowance. Equal-specificity rules use the stricter tolerance.

Posting serializes requests sharing an ERP order and rereads current rules, the order balance and the physical dispatch ledger. It checks cumulative dispatched quantity plus the entire requested batch against `orderQty * (1 + tolerancePercent / 100)`. Only an allowed excess sends `isAdhoc: true`. Each intent/audit includes the rule ID/version, order quantity, dispatched-to-date, requested quantity and limit. Duplicate, DN allocation and wrong-party checks cannot be waived. A preflight failure releases the unsent queue intent; an unknown ERP write outcome remains locked for verification.

Source revisions use an existing ERP primary key. Supported date/quantity/rate/PO/DN-link revisions can reconcile automatically under saved company authorization, or through an explicit MCP posting action. The currently documented PATCH allowlist does **not** include challan, job-card or S.No identity changes. Those stay held with the precise `amendmentBlockers`; the application never substitutes a new dispatch for an unsupported edit. See [dispatch amendments](dispatch-amendments.md).

Open **Dispatch → Manage → MCP connections** as a Dispatch administrator.

## Connect Claude or ChatGPT

1. Deploy this application to its public HTTPS address. Set `DISPATCH_MCP_PUBLIC_URL` to the current origin, for example `https://your-app.vercel.app`, without a path. On Vercel, `VERCEL_PROJECT_PRODUCTION_URL` is used automatically when an explicit origin is not configured. Local diagnostic scripts reuse the value in `.env`; update it when the app URL changes. See [lookup evidence and diagnostics](dispatch-lookup.md).
2. Copy the MCP server URL shown in Manage: `<origin>/api/dispatch/mcp`.
3. Add that URL as a custom remote MCP connector in Claude or ChatGPT. Select OAuth. Dynamic client registration supplies the client ID; no ERP service key is needed or shared.
4. Sign in to this application and review the consent panel in MCP connections. Verify the callback destination and requested permissions, then allow or deny.
5. Ask the connected assistant to search for a voucher, inspect its holds, look up its ERP JOB, or save a matching correction. The connection list supports immediate revocation.

For a client with fixed request-header support, the manual-token panel creates a bearer token. Copy it once into the client's `Authorization` header. The token is stored only as a SHA-256 digest, expires after 90 days, and is never included in the connection listing. Keep tokens out of URLs and source control.

A localhost URL works only with a local MCP client. It cannot be reached by a hosted Claude/ChatGPT connector. Creating this server does not authorize either external account automatically; complete consent from the desired client.

## Permissions and tools

| Permission | Tools |
| --- | --- |
| `dispatch:read` | `dispatch_search_entries`, `dispatch_get_entry`, `dispatch_analytics`, `dispatch_posting_summary`, `dispatch_lookup_erp_job`, `dispatch_list_standing_instructions`, `dispatch_preview_standing_instructions` |
| `dispatch:edit` | `dispatch_save_correction`, `dispatch_recheck_entry`, `dispatch_verify_entry`, `dispatch_set_standing_instruction` |
| `dispatch:post` | `dispatch_post_entry` |

Read and matching edits are the default requested permissions. ERP posting is a separate opt-in. A read-only grant does not advertise or execute write tools.

For “how many entries are posted/pending/failed/blocked?”, call `dispatch_posting_summary` with `{}`. No JOB number is required. It returns application item-row counts and live ERP transaction totals as separate results. ERP reads have a 12-second total deadline; an ERP outage returns the available application counts with `erp.status = "unavailable"` and a null live total, never a guessed zero. Possible duplicate ERP groups are candidates for review, not confirmed duplicate writes. `dispatch_analytics` also returns posted, already-recorded, pending, failed, blocked and duplicate-row-skipped fields for clients that cached the earlier tool list. Version 1.1.0 supplies both structured results and JSON text. Refresh the client's tool discovery after deploying to discover the new summary tool.

Edits support JOB, S.No, selected ERP dispatch order, challan identity and linked DN corrections through the application's version-checked override workflow. They preserve the original source invoice buyer, product, quantity and amount. The connector does not provide arbitrary database writes, SQL, file access, credential access or automatic order creation. Completed entries remain protected. Posting still requires application approval, live-write authorization, quantity/duplicate checks and ERP readback; the connector cannot bypass historical/backfill restrictions.

## ERP dispatch lookup

`dispatch_lookup_erp_job` accepts any of `job` (printed JOB/job card), `serialNumber` (team job number/S.No), `challanNo`, `dnNo`, or `invoiceNo`. `serialNumber` requires an ISO `date` to select the FMS fiscal year. Optional `partyName` matches the exact party, ignoring case and whitespace. Existing `{ job, date }` calls remain supported. Date only scopes FMS items; it never limits dispatch orders or transactions.

The response includes individual `transactions` with ERP IDs, type, document references, dispatch date and quantity, party, item, job card identity and creator when available. Orders are checked against the card's internal ID and party; legacy orders without an ID require matching card number and party. Other records sharing a printed number appear under `numberingClashes` or `unverifiedTransactions`. A dispatch transaction can exist even when `orders` is empty. An individual challan is also matched within comma-separated ERP challan lists; when the targeted ERP search misses it, the lookup falls back to a paginated transaction scan.

FMS `dispatched` is omitted because it is not reliable transaction evidence. `status: "not_found_by_lookup"` and empty `transactions` mean only that these searches found no matching transactions, never that goods were not dispatched. `searched` and `notes` describe the scope and limitation. ERP failures and pagination limits return errors, not a false empty result. Refresh the connector's tool discovery after deployment to see the expanded inputs.

## Authentication and audit

- Official MCP SDK, stateless Streamable HTTP with JSON responses.
- OAuth authorization-code flow with PKCE S256, exact registered callback URIs, issuer identification, audience binding, single-use five-minute codes and rotating refresh tokens.
- OAuth access tokens expire in one hour; refresh tokens expire after 30 days; connections expire after 90 days. Revoked connections and owners who lose Dispatch administrator access are rejected on future calls.
- The browser's OTP cookie cannot authenticate MCP calls. Management still requires OTP, Dispatch administrator access and the application's same-origin request guard.
- Only the MCP endpoint and explicit OAuth protocol endpoints are exempt from cookie middleware; each uses its own bearer/PKCE authentication. No other dispatch route is exposed.
- Raw XML URLs, source dumps, ERP credentials and internal event histories are excluded from tool results, including mutation results.
- Read/edit tool outcomes, timings and safe error codes are recorded in `dispatch_mcp_audit`; edits also use the existing correction/audit workflow. Token values and tool arguments are not logged. Expired token/code/request/rate-limit records have TTL cleanup indexes.
- Ordinary MCP lookup and posting tools do not invoke an AI model. The separately enabled automatic fallback uses the saved Claude API connection, shared token budget and its own daily review limit. Interactive Claude or ChatGPT connector usage remains subject to the selected client's plan.

## JOB 1118 diagnosis and scoped repair

ERP's Order Status page contained FMS items for JOB 1118, S.No 2292/2293, while `/api/dispatch-service/orders?jobCardNo=1118` returned no dispatch-service order records. The FMS API also returned old-year records for the reused JOB number; dated FMS rows are now filtered to the source fiscal year.

The user confirmed LA COPPERA and RAMSONS INDUSTRIES are the same customer and instructed that the invoice buyer remain RAMSONS. The scoped repair in `scripts/repair-job-1118.mjs` verified job-card ID 1210 and FMS items 16558/16559, then created and read back dispatch orders 1941/1942 for 5,000 units each under RAMSONS. It did not change the job card or FMS customer, increase order quantities, or resend any dispatch. Backups and verification are in the ignored `backups/job-1118-2026-ramsons-la-coppera/` directory and the `dispatch_reconciliation_repairs` collection.

Three DN lines were automatically posted and verified in ERP after the repair (transactions 3523, 3524 and 3525). The linked-DN diagnostic now resolves separate ERP challan keys before reporting item quantity discrepancies. Invoice 2409 still requires complete linked-delivery verification; its economy-box quantity is 5,345 against an order of 5,000. These guards are retained.

## References

- [Official MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk/tree/v1.x)
- [MCP Streamable HTTP transport](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)
- [OpenAI connector authentication](https://developers.openai.com/plugins/build/auth)
- [Claude custom connectors](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)

The repair also detected that ERP’s batch endpoint had stored zero effective quantities on the new physical DNs. Existing transactions 3523–3525 were patched by ID with their verified original quantities, keeping jobValue zero. Readback confirmed order 1942 has 2,040 dispatched / 2,960 pending, and order 1941 has 3,305 dispatched / 1,695 pending. New physical payloads now send effectiveQty explicitly, and strict verification rejects zero-effect physical deliveries. No deliveries were resent.
