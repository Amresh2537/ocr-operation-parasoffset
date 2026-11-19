import { mcpMetadata, mcpOrigin } from '@/lib/dispatch-mcp-auth.mjs';
export const dynamic = 'force-dynamic';
export function GET(request) {
  try { return Response.json(mcpMetadata(mcpOrigin(request)).resource); }
  catch { return Response.json({ error: 'MCP public URL is not configured.' }, { status: 503 }); }
}
