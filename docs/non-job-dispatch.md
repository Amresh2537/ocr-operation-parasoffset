# Executable non-job invoice rules

An instruction saved as `mode: guidance` with no actions records behavior that still needs backend support. Active matching guidance holds affected posting and tells the assistant to add backend support first, then save an enforced rule before processing. The `non_job_dispatch` action selects ERP's existing ad-hoc invoice contract instead of trying to resolve a production JOB, S.No or order quota.

## Scope and behavior

The action requires an exact company, client and stock-item name. It applies only when the original document has no production JOB/S.No. Old override-only JC/S.No/order mappings are ignored for this path; original evidence remains saved. Production quantity splits are blocked. Positive source quantity, document identity/date, source issues, existing invoice/challan checks, authenticated posting permission, voucher/item locks, audit and strict ERP readback still apply.

Single-physical-item delivery notes and sales invoices are supported. An invoice against one uniquely verified ERP delivery updates that transaction by primary key: quantity, effective quantity, DN identity, dispatch date and production allocation remain unchanged, while source invoice number/value/rate are attached. A later DN can attach its missing reference to an already-recorded invoice without another physical entry. Multiple references/items still use the established allocation workflow or remain under review; returns are not enabled by this policy.

New physical documents use `isAdhoc: true`, `jobCardNo: 0`, no production master/order IDs, and equal physical/effective quantities from the source. Financial values are taken only from source billing evidence; an uninvoiced DN sends none. Existing deliveries/invoices are matched by buyer, item, business DN/challan and quantity, across different transaction keys. They are never merged by quantity/rate alone. A matching billed invoice adds no quantity/value and causes no ERP write. A conflicting invoice owner, rate, quantity or duplicate physical history is blocked. Unknown write outcomes retain a claim on the delivery and are verified without resending.

Manual submission requires a fresh quantity summary. The summary is scoped to this invoice, with no invented production order limit. Its confirmation token is invalidated by changed source data, ERP history or policy version. Saving a rule does not itself post an entry or change report-only import flags.

Saving, updating or disabling a standing instruction invalidates pending, unattempted evaluations in its company scope. Quantity-tolerance changes do the same. The next authorized worker pass uses the latest saved rules; a running queue can re-admit a previously held voucher once for each new policy token (at most 20 retries per admission). Guidance saves and disables also trigger re-evaluation so support holds appear or release on the next authorized worker pass. Posted rows, uncertain attempts, known ERP transaction IDs and source-absent rows are excluded. This does not start a paused worker or grant posting permission.

## Activate JAI SANTOSHI MATA WASTE PAPERS

Deploy this application version first and refresh the MCP connector's tools. Do not save the new action against an older server that lacks its implementation.

1. Call `dispatch_list_standing_instructions` for the configured company and read the latest version of `jai-santoshi-waste-paper-non-job`.
2. Use `dispatch_set_standing_instruction` through the authenticated MCP connection with the following body. Replace `version` with the value just read (the diagnosed rule was version 1).

```json
{
  "companyKey": "paras offset (p) ltd (kundli unit) - (from 1-apr-2019) - (from 1-apr-22)",
  "ruleId": "jai-santoshi-waste-paper-non-job",
  "version": 1,
  "active": true,
  "mode": "enforced",
  "instruction": "Treat this client's Waste Paper delivery notes and sales invoices as non-job dispatch documents. No production JC, S.No or order-quantity limit is required. Preserve positive source quantity, source billing values, document identity and duplicate checks. Reuse an existing uniquely verified delivery and add only invoice billing; never add physical quantity twice.",
  "match": "all",
  "conditions": [
    { "target": "source", "field": "partyName", "operator": "equals", "value": "JAI SANTOSHI MATA WASTE PAPERS" },
    { "target": "source", "field": "itemName", "operator": "equals", "value": "Waste Paper" }
  ],
  "actions": [
    { "kind": "non_job_dispatch", "partyName": "JAI SANTOSHI MATA WASTE PAPERS", "itemName": "Waste Paper" }
  ],
  "note": "User requested an executable client-specific non-job sales policy. Retain identity, source, duplicate and posting authorization checks."
}
```

3. Preview using `dispatch_preview_standing_instructions`, then `dispatch_recheck_entry` for a representative entry. Preview reports `nonJobPolicy` but is not ERP validation. Recheck performs fresh ERP invoice/challan checks without posting.
4. When explicitly instructed to post, call `dispatch_process_pending` with the exact configured company and `buyer: "JAI SANTOSHI MATA WASTE PAPERS"`, or confirm an individual invoice's manual summary. Inspect verified outcomes and blockers; queued/ready is not posted.

Disable the action by saving the latest version with `active: false`. This prevents new non-job submissions. Existing uncertain write attempts still support read-only verification after rule removal.

This change has no migration that activates a policy, rewrites historical quantities, enables company-wide automation or posts live ERP data.
