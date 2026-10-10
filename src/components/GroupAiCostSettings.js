'use client';

import { useEffect, useState } from 'react';

const endpoint = '/api/entries/groups/ai-settings';
const fields = [
  ['threshold', 'Auto-selection confidence (50–100)', 50, 100],
  ['dailyLimit', 'Daily group call limit', 0, 1000],
  ['cacheHours', 'Cache hours (1–168)', 1, 168],
];

export default function GroupAiCostSettings({ isAdmin, call }) {
  const [settings, setSettings] = useState(null);
  const [config, setConfig] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (!isAdmin) return;
    let active = true;
    call(endpoint, { cache: 'no-store' }).then(body => {
      if (active) { setSettings(body); setConfig(body.config); }
    }).catch(error => { if (active) setMessage(error.message); });
    return () => { active = false; };
  }, [isAdmin, call]);
  async function save(event) {
    event.preventDefault(); setBusy(true); setMessage('');
    try {
      const body = await call(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(config) });
      setConfig(body.config); setSettings(value => ({ ...value, config: body.config }));
      setMessage('Group AI settings saved.');
    } catch (error) { setMessage(error.message); }
    finally { setBusy(false); }
  }
  if (!isAdmin) return null;
  return <section className="ai-connections" aria-label="Group AI cost settings">
    <div className="ai-section-head"><div><h3>Group AI cost settings</h3><p className="help">Shared limits for ERP group suggestions.</p></div></div>
    {message ? <p role="status" className="ai-message">{message}</p> : null}
    {config ? <form className="ai-provider" onSubmit={save}>
      <label><input type="checkbox" checked={config.enabled} disabled={busy || !settings.admin} onChange={event => setConfig(value => ({ ...value, enabled: event.target.checked }))} />Enable shared group suggestions</label>
      <div className="form-grid">{fields.map(([field, label, min, max]) => <label key={field}>{label}<input className="input" type="number" min={min} max={max} step="1" required value={config[field]} disabled={busy || !settings.admin} onChange={event => setConfig(value => ({ ...value, [field]: Number(event.target.value) }))} /></label>)}</div>
      {settings.usedToday != null ? <p className="help">{settings.usedToday} group calls used today</p> : null}
      <button className="btn secondary compact-btn" type="submit" disabled={busy || !settings.admin}>{busy ? 'Saving…' : 'Save group AI settings'}</button>
    </form> : <p className="help">Loading group AI settings…</p>}
  </section>;
}
