# Dispatch MCP connector

Open **Dispatch → Manage → MCP connections** as a Dispatch administrator.

## Connect Claude or ChatGPT

1. Deploy this application to its public HTTPS address. Set `DISPATCH_MCP_PUBLIC_URL` to the origin, for example `https://ocr-operation-parasoffset.vercel.app`, without a path. On Vercel, `VERCEL_PROJECT_PRODUCTION_URL` is used automatically when an explicit origin is not configured.
2. Copy the MCP server URL shown in Manage: `<origin>/api/dispatch/mcp`.
3. Add that URL as a custom remote MCP connector in Claude or ChatGPT. Select OAuth. Dynamic client registration supplies the client ID; no ERP service key is needed or shared.
4. Sign in to this application and review the consent panel in MCP connections. Verify the callback destination and requested permissions, then allow or deny.
5. Ask the connected assistant to search for a voucher, inspect its holds, look up its ERP JOB, or save a matching correction. The connection list supports immediate revocation.

For a client with fixed request-header support, the manual-token panel creates a bearer token. Copy it once into the client's `Authorization` header. The token is stored only as a SHA-256 digest, expires after 90 days, and is never included in the connection listing. Keep tokens out of URLs and source control.

A localhost URL works only with a local MCP client. It cannot be reached by a hosted Claude/ChatGPT connector. Creating this server does not authorize either external account automatically; complete consent from the desired client.

## Permissions and tools

| Permission | Tools |
| --- | --- |
| `dispatch:read` | `dispatch_search_entries`, `dispatch_get_entry`, `dispatch_analytics`, `dispatch_posting_summary`, `dispatch_lookup_erp_job` |
| `dispatch:edit` | `dispatch_save_correction`, `dispatch_recheck_entry`, `dispatch_verify_entry` |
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
- The connector itself invokes no AI model. Claude or ChatGPT usage remains subject to the selected client's plan.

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
