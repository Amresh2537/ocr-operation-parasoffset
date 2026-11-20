"use client";

import { useCallback, useEffect, useState } from 'react';
import { requestJson } from '@/lib/client-request.mjs';

export default function DispatchMcpConnections() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('Claude / ChatGPT');
  const [edit, setEdit] = useState(true);
  const [post, setPost] = useState(false);
  const [token, setToken] = useState(null);
  const [copied, setCopied] = useState('');
  const load = useCallback(async () => {
    const authorization = new URL(window.location.href).searchParams.get('authorization');
    const body = await requestJson(`/api/dispatch/mcp-connections${authorization ? `?authorization=${encodeURIComponent(authorization)}` : ''}`);
    setData(body);
  }, []);
  useEffect(() => { let active = true; const authorization = new URL(window.location.href).searchParams.get('authorization');
    requestJson(`/api/dispatch/mcp-connections${authorization ? `?authorization=${encodeURIComponent(authorization)}` : ''}`)
      .then(body => { if (active) setData(body); }).catch(error => { if (active) setError(error.message); });
    return () => { active = false; };
  }, []);
  const action = async input => {
    setBusy(true); setError(''); setCopied('');
    try {
      const body = await requestJson('/api/dispatch/mcp-connections', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
      if (body.redirect) { window.location.assign(body.redirect); return; }
      if (body.token) setToken(body);
      await load();
    } catch (error) { setError(error.message); }
    finally { setBusy(false); }
  };
  const copy = async (value, label) => { try { await navigator.clipboard.writeText(value); setCopied(`${label} copied`); } catch { setError('Copy was unavailable. Select and copy the value manually.'); } };
  return <section className="dispatch-card dispatch-wide-card dispatch-mcp-settings">
    <div className="dispatch-card-head"><div><p>MANAGE</p><h2>MCP connections</h2></div><button type="button" onClick={() => load().catch(error => setError(error.message))}>Refresh connections</button></div>
    <div className="dispatch-mcp-body">
      <p>Connect Claude or ChatGPT to read dispatch entries, investigate ERP matching and save corrections. This connector does not call an AI model or spend AI credits by itself.</p>
      <p>Teach customer-specific product names and alternate JC labels using a corrected example. Your assistant can list saved learnings, preview them on another entry, and enable or disable them. Learnings start in review mode; automatic use can be enabled explicitly. Conflicting or unresolved matches stay available for manual review.</p>
      {error && <p role="alert" className="dispatch-error">{error}</p>}
      {!data && !error && <p role="status">Loading connector settings…</p>}
      {data?.configurationError && <p role="alert">{data.configurationError}</p>}
      {data?.endpoint && <><label>MCP server URL<input readOnly value={data.endpoint} aria-label="Dispatch MCP server URL" /></label><button type="button" onClick={() => copy(data.endpoint, 'Server URL')}>Copy server URL</button></>}
      {data && !data.remoteReady && <p>Remote Claude and ChatGPT connections need this application’s public HTTPS URL. A localhost URL is only usable by a local client. Set <code>DISPATCH_MCP_PUBLIC_URL</code> on the deployed application.</p>}
      <ol><li>In Claude’s custom connectors or ChatGPT’s developer connector settings, add the MCP server URL above.</li><li>Choose OAuth and sign in to this application as a Dispatch administrator.</li><li>Review the requested permissions below and allow the connection. You can revoke it at any time.</li></ol>
      {data?.authorizationExpired && <p role="alert">The connection request expired or was already used. Start the connection again from your client.</p>}
      {data?.pending && <section className="dispatch-mcp-consent" aria-label="Authorize MCP connection"><h3>Allow {data.pending.name} to access Dispatch?</h3><p>Callback destination: <strong>{data.pending.callbackOrigin}</strong></p><p>Requested permissions: <strong>{data.pending.scopes.join(', ')}</strong></p><p>Read can access invoice and ERP business details. Edit can save JOB/order/DN corrections, manage customer learnings and run checks. ERP posting is a separate permission.</p><div className="dispatch-actions"><button type="button" disabled={busy} onClick={() => action({ action: 'authorize', id: data.pending.id, allow: true })}>Allow connection</button><button type="button" disabled={busy} onClick={() => action({ action: 'authorize', id: data.pending.id, allow: false })}>Deny</button></div></section>}
      <details><summary>Manual bearer token for Claude or a local MCP client</summary><p>Use this only when your client supports a custom Authorization header. ChatGPT’s interactive connection uses OAuth above.</p>
        <label>Connection name<input value={name} maxLength={120} onChange={event => setName(event.target.value)} /></label>
        <div className="dispatch-mcp-permissions"><label><input type="checkbox" checked disabled />Read dispatch data</label><label><input type="checkbox" checked={edit} onChange={event => setEdit(event.target.checked)} />Edit corrections, manage learnings and recheck</label><label><input type="checkbox" checked={post} onChange={event => setPost(event.target.checked)} />Allow ERP posting through existing checks</label></div>
        <button type="button" disabled={busy || !name.trim() || !data?.endpoint} onClick={() => { setToken(null); action({ action: 'create-token', name, scopes: ['dispatch:read', ...(edit ? ['dispatch:edit'] : []), ...(post ? ['dispatch:post'] : [])] }); }}>Create connection token</button>
        {token && <div><p>Shown once. Expires {new Date(token.expiresAt).toLocaleDateString('en-IN')}.</p><label>Authorization header<textarea readOnly value={`Bearer ${token.token}`} aria-label="New MCP authorization header" /></label><button type="button" onClick={() => copy(`Bearer ${token.token}`, 'Authorization header')}>Copy authorization header</button><button type="button" onClick={() => setToken(null)}>Hide token</button></div>}
      </details>
      {copied && <p role="status">{copied}</p>}
      <h3>Connections</h3>
      {data?.connections.length === 0 && <p>No connections have been authorized yet.</p>}
      {data?.connections.map(connection => <article className="dispatch-mcp-connection" key={connection.id}><div><strong>{connection.name}</strong><p>{connection.scopes.join(' · ')}</p><small>{connection.revokedAt ? 'Revoked' : new Date(connection.expiresAt) < new Date() ? 'Expired' : `Expires ${new Date(connection.expiresAt).toLocaleDateString('en-IN')}`}</small></div><button type="button" disabled={busy || Boolean(connection.revokedAt)} onClick={() => action({ action: 'revoke', id: connection.id })}>Revoke</button></article>)}
      <p>Only Dispatch administrators can create connections. Revoking a connection or removing its owner’s Dispatch administrator access stops future MCP requests. ERP credentials and raw database access are never shared with the client.</p>
    </div>
  </section>;
}
