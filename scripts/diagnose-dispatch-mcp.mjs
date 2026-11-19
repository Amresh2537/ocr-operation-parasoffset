// Real SDK client smoke test against the deployed MCP endpoint. Its temporary,
// read-only diagnostic grant is revoked in finally; no credentials are printed.
import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createMcpGrant, issueMcpTokens } from '../src/lib/dispatch-mcp-auth.mjs';
import { workspaceAccess } from '../src/lib/workspace-access.mjs';
const target = 'https://ocr-operation-parasoffset.vercel.app/api/dispatch/mcp';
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
  for (const name of ['dispatch_analytics', ...(list.tools.some(tool => tool.name === 'dispatch_posting_summary') ? ['dispatch_posting_summary'] : [])]) {
    started = Date.now();
    const response = await client.callTool({ name, arguments: {} }, undefined, { timeout: 30000 });
    console.log(JSON.stringify({ phase: 'tool-result', name, ms: Date.now() - started, ...response }));
  }
} catch (error) {
  console.log(JSON.stringify({ phase: 'failed', message: String(error.message || error).replaceAll(token || '__no_token__', '[redacted]').slice(0, 1200) }));
  process.exitCode = 1;
} finally {
  try { await client?.close(); }
  finally { if (grant) await mongo.db(process.env.MONGODB_DB).collection('dispatch_mcp_grants').updateOne({ _id: grant._id }, { $set: { revokedAt: new Date(), revocationReason: 'diagnostic_complete' } }); await mongo.close(); }
}
