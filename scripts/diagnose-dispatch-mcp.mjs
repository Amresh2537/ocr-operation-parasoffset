// Real SDK client smoke test against the deployed MCP endpoint. Its temporary,
// read-only diagnostic grant is revoked in finally; no credentials are printed.
import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createMcpGrant, issueMcpTokens } from '../src/lib/dispatch-mcp-auth.mjs';
import { workspaceAccess } from '../src/lib/workspace-access.mjs';
if (!process.env.DISPATCH_MCP_PUBLIC_URL) throw Error('Set DISPATCH_MCP_PUBLIC_URL to the current app origin in .env.');
const target = new URL('/api/dispatch/mcp', process.env.DISPATCH_MCP_PUBLIC_URL).href;
const argument = key => process.argv.find(value => value.startsWith(`--${key}=`))?.slice(key.length + 3);
const entryId = argument('entry');
const lookupArguments = Object.fromEntries([['job', 'job'], ['serial', 'serialNumber'], ['challan', 'challanNo'],
  ['dn', 'dnNo'], ['invoice', 'invoiceNo'], ['date', 'date'], ['party', 'partyName']]
  .map(([flag, key]) => [key, argument(flag)]).filter(([, value]) => value !== undefined));
const lookup = Object.keys(lookupArguments).length > 0;
if (entryId && lookup) throw Error('Use either --entry or ERP lookup arguments, not both.');
const mongo = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
let grant, client, token;
try {
  await mongo.connect(); const db = mongo.db(process.env.MONGODB_DB);
  const existing = await db.collection('dispatch_mcp_grants').findOne({ resource: target, revokedAt: null, expiresAt: { $gt: new Date() } }, { sort: { createdAt: -1 } });
  const access = existing && await workspaceAccess({ user: existing.owner }, { db });
  if (!access?.admin || !access.modes.includes('dispatch')) throw Error('No active, authorized connector owner found.');
  grant = await createMcpGrant(db, { owner: existing.owner, name: 'Temporary MCP read-only diagnosis', scopes: ['dispatch:read'], resource: target, days: 1 / 144 });
  token = (await issueMcpTokens(db, grant, { personal: true })).access_token;
  client = new Client({ name: 'paras-mcp-diagnostic', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(target), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
  let started = Date.now();
  await client.connect(transport, { timeout: 30000 });
  console.log(JSON.stringify({ phase: 'connected', ms: Date.now() - started, server: client.getServerVersion() }));
  const list = await client.listTools({}, { timeout: 30000 });
  console.log(JSON.stringify({ phase: 'tools', names: list.tools.map(tool => tool.name) }));
  for (const name of entryId ? ['dispatch_get_entry'] : lookup ? ['dispatch_lookup_erp_job'] : ['dispatch_analytics', ...(list.tools.some(tool => tool.name === 'dispatch_posting_summary') ? ['dispatch_posting_summary'] : [])]) {
    started = Date.now();
    const response = await client.callTool({ name, arguments: entryId ? { id: entryId } : lookup ? lookupArguments : {} }, undefined, { timeout: 30000 });
    if (response.isError) throw Error(response.content.find(item => item.type === 'text')?.text || 'MCP diagnostic returned an error.');
    if (entryId) {
      const value = response.structuredContent || JSON.parse(response.content.find(item => item.type === 'text').text);
      console.log(JSON.stringify({ phase: 'entry-result', name, isError: response.isError, entry: Object.fromEntries(
        ['id', 'voucherNumber', 'processingState', 'version', 'flags', 'reviewHold', 'lastTechnicalError', 'postingStatus', 'challanNo'].filter(key => value[key] !== undefined).map(key => [key, value[key]])) }));
    } else if (lookup) console.log(JSON.stringify({ phase: 'lookup-result', name, value: response.structuredContent
      || JSON.parse(response.content.find(item => item.type === 'text').text) }));
    else console.log(JSON.stringify({ phase: 'tool-result', name, ms: Date.now() - started, ...response }));
  }
} catch (error) {
  console.log(JSON.stringify({ phase: 'failed', message: String(error.message || error).replaceAll(token || '__no_token__', '[redacted]').slice(0, 1200) }));
  process.exitCode = 1;
} finally {
  try { await client?.close(); }
  finally { if (grant) await mongo.db(process.env.MONGODB_DB).collection('dispatch_mcp_grants').updateOne({ _id: grant._id }, { $set: { revokedAt: new Date(), revocationReason: 'diagnostic_complete' } }); await mongo.close(); }
}
