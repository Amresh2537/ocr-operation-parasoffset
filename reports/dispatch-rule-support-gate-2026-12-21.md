# Unsupported rule support gate — 21 December 2026

MCP now advertises `dispatch_rule_capabilities` and instructs Claude to check the supported rule vocabulary before translating a processing instruction. Supported standing actions remain omissions, required fields, holds and scoped non-job dispatch; quantity tolerances and parsing learnings use their dedicated tools.

Unsupported instructions can be preserved as scoped guidance, but save/list/preview responses explicitly return `requiresBackendSupport`, `processingBlocked` and `nextAction`: first add backend support, then save an enforced rule, preview and recheck before processing. The MCP instructions prohibit claiming that prose is executable or substituting an unrelated supported action.

Active matching guidance creates a backend posting hold, including on cached READY_TO_POST entries immediately before the ERP request. Source-scoped guidance is visible in preview even before payload generation. Replacing it with a supported enforced rule, or explicitly disabling it, releases only this hold; ordinary source, quantity, buyer and duplicate checks remain. Guidance saves/changes wake eligible pending rechecks without replaying existing write attempts.

Validation: 1,991 tests passed, zero failed, five skipped. Production Next.js webpack build, targeted regressions, ESLint and whitespace checks passed. Regression verifies an unsent cached posting is held with zero ERP writes and its unsent write intent released.

No live standing rules were added or altered for testing. A read-only live rule inventory found only the active JAI SANTOSHI executable non-job rule. MCP server version is now 1.8.0 in the prepared application code. The production MCP URL is hosted on Vercel; that endpoint needs this version deployed and Claude's connector tools refreshed before the new capability/save responses are live. No Vercel CLI or linked deployment configuration is present in this workspace, and the Vercel plugin is not installed. The resident worker likewise needs the new code loaded before its new guidance hold behavior applies.
