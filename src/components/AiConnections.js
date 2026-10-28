"use client";
import { useCallback, useEffect, useState } from 'react';
import { aiModelOptions, initialAiModel } from '../lib/ai-model-options.mjs';
const labels = { openai: 'OpenAI / ChatGPT models', anthropic: 'Claude / Anthropic' };
const number = value => value == null ? 'Unknown' : Number(value).toLocaleString('en-IN');
export default function AiConnections({ isAdmin, call, onChanged }) {
  const [state, setState] = useState(null), [usage, setUsage] = useState(null);
  const [keys, setKeys] = useState({}), [models, setModels] = useState({});
  const [tokenLimit, setTokenLimit] = useState(null);
  const [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const load = useCallback(async (includeUsage = false) => {
    const body = await call(includeUsage ? '/api/ai' : '/api/ai?usage=0', { cache: 'no-store' });
    setState(body.ai); if (body.usage) setUsage(body.usage);
  }, [call]);
  useEffect(() => { let active = true; call('/api/ai?usage=0', { cache: 'no-store' }).then(body => { if (active) setState(body.ai); }).catch(error => { if (active) setMessage(error.message); }); return () => { active = false; }; }, [call]);
  async function act(action, provider) {
    setBusy(true); setMessage('');
    try {
      const body = await call('/api/ai', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, provider,
        ...(action === 'connect' ? { apiKey: keys[provider] || '' } : {}), ...(action === 'select' ? { model: models[provider] ?? initialAiModel(provider, state.connections[provider]) } : {}) }) });
      setState(body.ai); setMessage(body.message); setKeys(value => ({ ...value, [provider]: '' }));
      if (action === 'connect' || action === 'test') {
        const available = body.ai.connections[provider].models;
        setModels(value => {
          const selected = value[provider] ?? initialAiModel(provider, body.ai.connections[provider]);
          return { ...value, [provider]: aiModelOptions(provider, available).some(model => model.id === selected && model.selectable) ? selected : '' };
        });
      }
      Promise.resolve().then(() => onChanged({ silent: true })).catch(() => setMessage('Settings saved. Dashboard refresh failed; refresh the page to update its status.'));
    } catch (error) { setMessage(error.message); }
    finally { setBusy(false); }
  }
  async function saveLimit(event) {
    event.preventDefault();
    const value = tokenLimit ?? (state.tokenBudget?.limit == null ? '' : String(state.tokenBudget.limit));
    const limit = value.trim() === '' ? null : Number(value);
    if (limit !== null && (!Number.isSafeInteger(limit) || limit < 1)) { setMessage('Enter a positive whole number, or leave blank for unlimited.'); return; }
    setBusy(true); setMessage('');
    try {
      const body = await call('/api/ai', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'budget', tokenLimit: limit }) });
      setState(body.ai); setTokenLimit(null); setMessage(body.message);
      Promise.resolve().then(() => onChanged({ silent: true })).catch(() => setMessage('Token limit saved. Dashboard refresh failed; refresh the page to update its status.'));
    } catch (error) { setMessage(error.message); }
    finally { setBusy(false); }
  }
  return <section className="ai-connections" aria-label="AI extraction connections">
    <div className="ai-section-head"><div><h3>AI extraction</h3><p className="help">Choose OpenAI or Claude. Connection tests load models without generating text or reading a PDF.</p></div><button className="btn secondary compact-btn" disabled={busy} onClick={() => load(true).catch(error => setMessage(error.message))}>{usage ? 'Refresh usage' : 'Load usage'}</button></div>
    {message ? <p role="status" className="ai-message">{message}</p> : null}
    {!isAdmin ? <p className="help">An ERP administrator manages shared API keys and model selection.</p> : null}
    {state ? <><p className="ai-active"><strong>Selected:</strong> {labels[state.activeProvider]} · {state.model || 'Choose a model'} · {state.enabled ? 'Extraction enabled' : 'Disconnected — extraction blocked'}</p>
      <form className="ai-provider" onSubmit={saveLimit}>
        <h4>Token limit (optional)</h4>
        <p className="help">One shared input + output budget for OpenAI and Claude across all PDFs and users. Leave blank for unlimited. Counting starts when you first save a limit; saving again does not reset usage.</p>
        <label className="label">Total token limit<input className="input" type="number" min="1" step="1" max={Number.MAX_SAFE_INTEGER} placeholder="Unlimited — e.g. 100000" value={tokenLimit ?? (state.tokenBudget?.limit == null ? '' : String(state.tokenBudget.limit))} onChange={event => setTokenLimit(event.target.value)} disabled={busy || !isAdmin} /></label>
        <p className="help">Used: {number(state.tokenBudget?.usedTokens ?? 0)} · Reserved for running calls: {number(state.tokenBudget?.reservedTokens ?? 0)} · Remaining: {state.tokenBudget?.remainingTokens == null ? 'Unlimited' : number(state.tokenBudget.remainingTokens)}</p>
        {state.tokenBudget?.unknownCalls > 0 ? <p className="help">{number(state.tokenBudget.unknownCalls)} unlimited calls have unreported usage. A cumulative limit cannot be verified until that usage is reconciled.</p> : null}
        <p className="help">Extraction stops when the remaining budget cannot cover the input. Output is capped to the remaining allowance. Claude input counts are estimates with extra room reserved. If usage is unavailable, the full reserved allowance stays charged.</p>
        {isAdmin ? <button className="btn secondary compact-btn" type="submit" disabled={busy}>Save token limit</button> : null}
      </form>
      <div className="ai-provider-grid">{['openai', 'anthropic'].map(provider => {
        const connection = state.connections[provider];
        const isSelected = state.activeProvider === provider;
        const isActive = isSelected && connection.enabled && Boolean(connection.model);
        const options = aiModelOptions(provider, connection.models);
        const selectedModel = models[provider] ?? initialAiModel(provider, connection);
        const knownModel = options.find(model => model.id === selectedModel);
        return <article className={`ai-provider${isActive ? ' ai-provider-active' : ''}`} key={provider}><div className="ai-section-head"><h4>{labels[provider]}</h4><span className={`pill ${isActive ? 'EXTRACTED' : 'QUEUED'}`}>{isActive ? 'Active for extraction' : !connection.enabled ? 'Disconnected' : isSelected ? 'Choose a model' : 'Standby'}</span></div>
          <p className="help">{isActive ? 'All AI extraction stages for PDFs and images use this provider and its active model.' : connection.enabled && !isSelected ? 'Connected and saved. Select Activate model to switch extraction to this provider.' : 'Select a model and connect this provider to enable extraction.'} Only one provider is active for extraction.</p>
          <p className="help">Key status: {!connection.enabled ? 'Disconnected' : connection.testStatus === 'verified' ? 'Verified' : connection.testStatus === 'failed' ? 'Test failed' : 'Not tested'}</p>
          <p className="help">{connection.keySource === 'environment' ? 'Server environment key' : connection.keySource === 'workspace' ? 'Encrypted shared key' : 'API key required'}{connection.testedAt ? ` · Last test ${new Date(connection.testedAt).toLocaleString('en-IN')}` : ''}</p>
          {connection.credentialError ? <p className="help">{connection.credentialError}</p> : null}
          {isAdmin ? <label className="label">API key<input className="input" type="password" autoComplete="new-password" value={keys[provider] || ''} onChange={event => setKeys(value => ({ ...value, [provider]: event.target.value }))} placeholder={connection.keySource ? 'Leave blank to use the existing server key' : 'Paste provider API key'} disabled={busy} /></label> : null}
          <label className="label">Model<select className="input ai-model-select" aria-describedby={`${provider}-model-help`} value={selectedModel || ''} disabled={busy || !isAdmin} onChange={event => setModels(value => ({ ...value, [provider]: event.target.value }))}>
            <option value="">{!connection.enabled ? 'Connect an API key to load models' : !connection.models.length ? 'Load models to see available options' : 'Select a model'}</option>{selectedModel && !knownModel ? <option value={selectedModel} disabled>{selectedModel} — refresh models to verify</option> : null}
            {options.map(model => <option key={model.id} value={model.id} disabled={!model.selectable}>{model.name}{model.name !== model.id ? ` (${model.id})` : ''}{model.support === 'access_unverified' ? ' (access checked on activation)' : !model.selectable ? ' — not for PDF extraction' : model.support === 'unverified' ? ' — PDF support unverified' : ''}</option>)}
          </select></label>
          <p id={`${provider}-model-help`} className="help">{!isAdmin ? 'An ERP administrator can change the model.' : !connection.enabled ? 'Paste an API key above and click Connect / update key. Available models will then appear in this dropdown.' : !connection.models.length ? 'The model list has not been loaded. Click Load models below.' : `${connection.models.filter(model => model.selectable).length} extraction models available. Select one, then click Activate model.`}</p>
          {isAdmin && connection.enabled ? <button className="btn secondary compact-btn" type="button" disabled={busy} onClick={() => act('test', provider)}>Load models</button> : null}
          {knownModel?.support === 'access_unverified' ? <p className="help">Select Claude Haiku 5.5, then click Activate model after connecting your key. Access is checked directly; loading the full model list is optional.</p> : null}
          {knownModel?.support === 'unverified' ? <p className="help">Model access is listed; PDF/structured-output compatibility remains unverified until an explicit extraction succeeds.</p> : null}
          {isAdmin ? <div className="ai-actions"><button className="btn compact-btn" disabled={busy} onClick={() => act('connect', provider)}>Connect / update key</button><button className="btn secondary compact-btn" disabled={busy || !connection.enabled || !knownModel?.selectable || (isActive && selectedModel === connection.model)} onClick={() => act('select', provider)}>{isActive && selectedModel === connection.model ? 'Active model' : 'Activate model'}</button><button className="text-action" disabled={busy || !connection.enabled} onClick={() => act('disconnect', provider)}>Disconnect</button></div> : null}
        </article>;
      })}</div>
    </> : message ? <div><p className="help">AI connections could not be loaded.</p><button className="btn secondary compact-btn" type="button" disabled={busy} onClick={async () => { setBusy(true); setMessage(''); try { await load(); } catch (error) { setMessage(error.message); } finally { setBusy(false); } }}>Retry loading connections</button></div> : <p className="help">Loading AI connections…</p>}
    {usage ? <div className="ai-usage"><h4>Token usage</h4><p className="help">{usage.scope} Cached input is included in input totals; reasoning is included in output totals. This is app usage, not the account balance. Historical usage before tracking is unknown.</p>
      {usage.totals.length ? <div className="table-scroll"><table><thead><tr><th>Provider / model</th><th>Calls</th><th>Input</th><th>Output</th><th>Total</th><th>Cache read / write</th><th>Unknown usage calls</th></tr></thead><tbody>{usage.totals.map(row => <tr key={`${row._id.provider}:${row._id.model}`}><td>{labels[row._id.provider]}<br />{row._id.model}</td><td>{number(row.calls)}</td><td>{number(row.inputTokens)}</td><td>{number(row.outputTokens)}</td><td>{number(row.totalTokens)}</td><td>{number(row.cachedInputTokens)} / {number(row.cacheWriteTokens)}</td><td>{number(row.unreportedCalls)}</td></tr>)}</tbody></table></div> : <p className="help">No extraction calls recorded yet. Connection tests use no generation tokens.</p>}
      {usage.history.length ? <div className="table-scroll"><table><thead><tr><th>Time</th><th>File / stage</th><th>Provider / model</th><th>Status</th><th>Input</th><th>Output</th><th>Total</th></tr></thead><tbody>{usage.history.map(row => <tr key={row.id}><td>{new Date(row.startedAt).toLocaleString('en-IN')}</td><td>{row.fileName || '—'}<br />{row.stage}{row.page ? ` · Page ${row.page}` : ''}</td><td>{labels[row.provider]}<br />{row.model}</td><td>{row.status}</td><td>{number(row.inputTokens)}</td><td>{number(row.outputTokens)}</td><td>{number(row.totalTokens)}</td></tr>)}</tbody></table></div> : null}<p className="help">Showing the latest 50 calls. Totals include all recorded calls, including incomplete and failed calls when usage was reported.</p>
    </div> : null}
    <p className="help">Connect with provider API keys. ChatGPT/Claude website subscriptions are separate. Disconnect blocks subsequent calls; a request already sent may finish.</p>
  </section>;
}
