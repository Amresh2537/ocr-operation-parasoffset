import test from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server.js';
import { createWorkspaceProxy } from '../src/lib/workspace-proxy.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

test('only exact MCP/OAuth protocol endpoints bypass cookies; management and other APIs stay protected', async () => {
  const proxy = createWorkspaceProxy(async () => { throw Error('A protocol request must not use browser-session auth'); });
  for (const path of ['/api/dispatch/mcp', '/api/dispatch/mcp/oauth/register', '/api/dispatch/mcp/oauth/token', '/api/dispatch/mcp/oauth/authorize', '/api/dispatch/mcp/oauth/revoke']) {
    assert.equal((await proxy(new NextRequest(`https://example.com${path}`))).headers.get('x-middleware-next'), '1', path);
  }
  for (const path of ['/api/dispatch/mcp-connections', '/api/dispatch/mcp/other', '/api/dispatch/entries', '/api/dispatch/lines/123']) {
    assert.equal((await proxy(new NextRequest(`https://example.com${path}`))).status, 401, path);
  }
});
test('MCP endpoint challenges anonymous calls before database access, even with a browser cookie', async () => {
  const previous = process.env.DISPATCH_MCP_PUBLIC_URL;
  process.env.DISPATCH_MCP_PUBLIC_URL = 'https://example.com';
  try {
    const { POST } = await applicationModule('src/app/api/dispatch/mcp/route.js', {
      database: async () => { throw Error('No database work for an anonymous request'); },
      dispatchMcpOwnerAllowed: async () => { throw Error('Cookie is not MCP authorization'); },
      handleDispatchMcp: async () => { throw Error('Protocol must not run without token authorization'); },
    }, new Set(['src/lib/mongodb.js', 'src/lib/dispatch-mcp-admin.js', 'src/lib/dispatch-mcp-server.js']));
    const response = await POST(new Request('https://example.com/api/dispatch/mcp', { method: 'POST', headers: { cookie: 'paras_erp_session=some-browser-cookie' } }));
    assert.equal(response.status, 401);
    assert.match(response.headers.get('www-authenticate'), /oauth-protected-resource/);
    const hostile = await POST(new Request('https://example.com/api/dispatch/mcp', { method: 'POST', headers: { Origin: 'https://untrusted.example' } }));
    assert.equal(hostile.status, 403);
  } finally { if (previous === undefined) delete process.env.DISPATCH_MCP_PUBLIC_URL; else process.env.DISPATCH_MCP_PUBLIC_URL = previous; }
});
