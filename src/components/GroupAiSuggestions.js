'use client';
import { useEffect, useState } from 'react';
async function api(url, body) {
  const response = await fetch(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Suggestions unavailable. Manual review remains available.');
  return result;
}
const defaults = { enabled: true, threshold: 95, dailyLimit: 20, cacheHours: 24 };
function Suggestion({ item, title, onChoose, disabled }) {
  if (!item) return null;
  return <div className="group-ai-item"><strong>{title}</strong><span className="pill">{item.label} · {item.confidence}%{item.autoSelected ? ' · auto-selected' : ''}</span><p>{item.reason}</p>{onChoose ? <button className="btn secondary compact-btn" disabled={disabled} onClick={onChoose}>Use suggestion for review</button> : null}</div>;
}
export default function GroupAiSuggestions({ groupKey, editing, onSuggestions }) {
  const [settings, setSettings] = useState({ config: { ...defaults, enabled: false }, admin: false });
  const [config, setConfig] = useState(defaults);
  const [useAi, setUseAi] = useState(true);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    let stopped = false;
    api('/api/entries/groups/ai-settings').then(body => { if (!stopped) { setSettings(body); setConfig(body.config); } }).catch(() => { if (!stopped) setMessage('AI settings unavailable. Manual review remains available.'); });
    return () => { stopped = true; };
  }, []);
  async function suggest() {
    if (!useAi || !settings.config.enabled || editing) return;
    setBusy(true); setMessage('');
    try { const body = await api('/api/entries/groups/suggestions', { key: groupKey }); setResult(body); setMessage(body.message || (body.cached ? 'Cached group suggestion; ERP targets checked again.' : 'One group suggestion prepared.')); if (body.status === 'READY') onSuggestions(body); }
    catch { setMessage('AI unavailable. Continue manual review.'); }
    finally { setBusy(false); }
  }
  const choose = patch => onSuggestions({ ...result, autoSelection: {}, reviewSelection: patch });
  return <section className="group-ai-panel" aria-label="Group AI suggestions"><div className="erp-groups-heading"><strong>Group suggestions</strong><label><input type="checkbox" checked={useAi} disabled={busy} onChange={event => setUseAi(event.target.checked)} />AI on for this group</label><button className="btn secondary compact-btn" disabled={busy || editing || !useAi || !settings.config.enabled} onClick={suggest}>{busy ? 'Preparing suggestion…' : 'Get AI suggestions'}</button></div>
    <small>Stored JSON only · suggestions never approve or save · threshold {settings.config.threshold}% · daily limit {settings.config.dailyLimit}{settings.usedToday != null ? ` · ${settings.usedToday} calls used today` : ''}</small>
    {!useAi || !settings.config.enabled ? <p>AI off. Manual/group review remains available.</p> : null}{message ? <p role="status">{message}</p> : null}
    {result?.status === 'READY' ? <><Suggestion item={result.summary} title={result.summary?.text} />{result.jobCards.map(item => <Suggestion key={item.cardKey} item={item} title={`JC ${item.jobCardNumber} · ${item.clientName} · ${item.name}`} disabled={editing || !useAi} onChoose={() => choose({ jobCardNumber: item.jobCardNumber, jobCardKey: item.cardKey })} />)}<Suggestion item={result.operation} title={result.operation ? `${result.operation.operationName} · ${result.operation.component || 'Item not recorded'}` : ''} disabled={editing || !useAi} onChoose={result.operation ? () => choose({ jobCardNumber: result.operation.jobCardNumber, jobCardKey: result.operation.cardKey, selectedOperationId: result.operation.operationId }) : null} /><Suggestion item={result.machine} title={result.machine ? `${result.machine.sourceText || 'PDF machine'} → ${result.machine.name}` : ''} disabled={editing || !useAi} onChoose={result.machine ? () => choose({ actualMachineId: result.machine.machineId }) : null} /><Suggestion item={result.party} title={result.party ? `${result.party.sourceText || 'PDF party'} → ${result.party.partyName}` : ''} disabled={editing || !useAi} onChoose={result.party ? () => choose({ clientName: result.party.partyName }) : null} /><Suggestion item={result.rejection} title={result.rejection ? `${result.rejection.explanation} ${result.rejection.fix}` : ''} />{result.hardStops.map(stop => <p key={stop}>Still blocked: {stop}</p>)}</> : null}
    {settings.admin ? <details><summary>Group AI cost settings</summary><label><input type="checkbox" checked={config.enabled} onChange={event => setConfig(value => ({ ...value, enabled: event.target.checked }))} />Enable shared group suggestions</label><div className="form-grid">{[['threshold', 'Auto-selection confidence (50–100)'], ['dailyLimit', 'Daily group call limit'], ['cacheHours', 'Cache hours (1–168)']].map(([field, label]) => <label key={field}>{label}<input className="input" type="number" value={config[field]} onChange={event => setConfig(value => ({ ...value, [field]: Number(event.target.value) }))} /></label>)}</div><button className="btn secondary compact-btn" disabled={busy} onClick={async () => { setBusy(true); try { const body = await api('/api/entries/groups/ai-settings', config); setSettings(value => ({ ...value, config: body.config })); setMessage('Group AI settings saved. PDF extraction settings are separate.'); } catch (error) { setMessage(error.message); } finally { setBusy(false); } }}>Save group AI settings</button></details> : null}
  </section>;
}
