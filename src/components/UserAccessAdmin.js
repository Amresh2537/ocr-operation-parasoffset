'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { WORKSPACE_MODES, WORKSPACE_LABELS } from '@/lib/workspace-access-rules.mjs';

async function request(options) {
  const response = await fetch('/api/admin/access', { cache: 'no-store', ...options });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || 'User access could not be updated.');
  return body;
}
const phoneLabel = phone => `+91 ${String(phone).slice(-10, -5)} ${String(phone).slice(-5)}`;
const draftFor = user => ({ enabled: user.enabled, admin: user.admin, modes: [...user.assignedModes] });
const dateLabel = value => new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });

export default function UserAccessAdmin() {
  const router = useRouter();
  const [data, setData] = useState(null), [loading, setLoading] = useState(true), [saving, setSaving] = useState(false);
  const [search, setSearch] = useState(''), [filter, setFilter] = useState('all'), [selectedPhone, setSelectedPhone] = useState('');
  const [draft, setDraft] = useState(null), [error, setError] = useState(''), [message, setMessage] = useState('');
  const [confirming, setConfirming] = useState(false);
  const dialogRef = useRef(null);
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try { setData(await request()); setSelectedPhone(''); setDraft(null); }
    catch (failure) { setError(failure.message); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => {
    let stopped = false;
    request().then(body => { if (!stopped) setData(body); })
      .catch(failure => { if (!stopped) setError(failure.message); })
      .finally(() => { if (!stopped) setLoading(false); });
    return () => { stopped = true; };
  }, []);
  useEffect(() => { if (confirming && dialogRef.current && !dialogRef.current.open) dialogRef.current.showModal(); }, [confirming]);
  const users = data?.users || [];
  const selected = users.find(user => user.phone === selectedPhone);
  const dirty = Boolean(selected && draft && JSON.stringify(draft) !== JSON.stringify(draftFor(selected)));
  const needle = search.trim().toLowerCase(), digits = search.replace(/\D/g, '');
  const filtered = users.filter(user => (!needle || user.name.toLowerCase().includes(needle) || digits && user.phone.includes(digits))
    && (filter === 'all' || filter === 'admins' && user.admin || filter === 'enabled' && user.enabled || filter === 'unassigned' && !user.enabled));
  function select(user) { setSelectedPhone(user.phone); setDraft(draftFor(user)); setError(''); setMessage(''); }
  async function save() {
    setConfirming(false); setSaving(true); setError(''); setMessage('');
    try {
      const body = await request({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: selected.phone, version: selected.version, ...draft }) });
      if (selected.phone === data.currentPhone && !body.user.admin) { router.replace('/choose-mode'); router.refresh(); return; }
      setData(previous => ({ ...previous, users: previous.users.map(user => user.phone === body.user.phone ? body.user : user) }));
      setDraft(draftFor(body.user)); setMessage(body.message);
    } catch (failure) { setError(failure.message); }
    finally { setSaving(false); }
  }
  function submit(event) {
    event.preventDefault();
    if (!selected || !dirty || selected.owner) return;
    if (selected.admin !== Boolean(draft.enabled && draft.admin)) setConfirming(true);
    else void save();
  }
  return <main className="user-access-page">
    <header className="user-access-top"><Link href="/choose-mode" className="user-access-brand"><span>P</span><div><b>Paras Offset</b><small>Administration</small></div></Link><Link className="btn secondary" href="/choose-mode">← Workspaces</Link></header>
    <div className="user-access-heading"><div><p className="section-kicker">ACCESS MANAGEMENT</p><h1>People & permissions</h1><p>Assign workspace access by mobile number and choose who can manage your team.</p></div><span className="access-role-badge admin">Administrator only</span></div>
    <section className="access-stats" aria-label="User access summary"><div><span>ERP users</span><strong>{users.length}</strong></div><div><span>Access enabled</span><strong>{users.filter(user => user.enabled).length}</strong></div><div><span>Administrators</span><strong>{users.filter(user => user.admin).length}</strong></div><div><span>Awaiting access</span><strong>{users.filter(user => !user.enabled).length}</strong></div></section>
    {error && <div className="access-feedback error" role="alert">{error}</div>}
    {message && <div className="access-feedback success" role="status">{message}</div>}
    <div className="access-layout">
      <section className="access-people" aria-labelledby="access-people-title"><div className="access-panel-head"><div><h2 id="access-people-title">Your team</h2><p>Users registered in Paras ERP</p></div><button className="btn secondary compact-btn" onClick={load} disabled={loading || saving || dirty}>{loading ? 'Loading…' : 'Refresh'}</button></div>
        <div className="access-search"><label htmlFor="access-search">Find a person</label><input id="access-search" className="input" type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search name or mobile number" /><div className="access-filters" aria-label="Filter users">{[['all', 'All people'], ['enabled', 'Has access'], ['unassigned', 'No access'], ['admins', 'Admins']].map(([value, label]) => <button key={value} aria-pressed={filter === value} className={filter === value ? 'active' : ''} onClick={() => setFilter(value)}>{label}</button>)}</div></div>
        <div className="access-people-list" aria-busy={loading}>{loading ? <p className="access-empty">Loading your team…</p> : filtered.map(user => <button key={user.phone} className={`access-person ${selectedPhone === user.phone ? 'selected' : ''}`} disabled={saving || dirty && selectedPhone !== user.phone} onClick={() => select(user)} aria-pressed={selectedPhone === user.phone}><span className="access-avatar">{user.name.slice(0, 1).toUpperCase() || 'U'}</span><span className="access-person-copy"><b>{user.name || 'ERP user'}</b><small>{phoneLabel(user.phone)}</small><span>{user.owner ? 'Primary administrator' : user.admin ? 'Administrator' : user.assignedModes.length ? user.assignedModes.map(mode => WORKSPACE_LABELS[mode]).join(' · ') : 'No workspace assigned'}</span></span><span className={`access-role-badge ${user.admin ? 'admin' : user.enabled ? 'enabled' : ''}`}>{user.admin ? 'Admin' : user.enabled ? 'Enabled' : 'No access'}</span></button>)}{!loading && !filtered.length && <p className="access-empty">No people match your search.</p>}</div>
        <p className="access-list-note">New team members must be registered in ERP before access can be assigned here.</p>
      </section>
      <section className="access-editor" aria-labelledby="access-editor-title">{selected && draft ? <form onSubmit={submit}>
        <div className="access-panel-head"><div><p className="section-kicker">PERSON SETTINGS</p><h2 id="access-editor-title">{selected.name || 'ERP user'}</h2><p>{phoneLabel(selected.phone)}{selected.phone === data.currentPhone ? ' · Your account' : ''}</p></div><span className={`access-role-badge ${selected.erpActive ? 'enabled' : ''}`}>{selected.erpActive ? 'ERP active' : 'ERP inactive'}</span></div>
        <div className="access-editor-body">
          {selected.owner && <p className="access-owner-note">Primary administrator. This account keeps full access and cannot be disabled or demoted from this panel.</p>}
          {!selected.erpActive && <p className="access-owner-note">This ERP account is inactive. It must be activated in ERP before the user can sign in.</p>}
          <label className="access-enable"><span><b>Allow workspace access</b><small>Turn off to block this person from all workspaces.</small></span><input type="checkbox" role="switch" checked={draft.enabled} disabled={saving || selected.owner} onChange={event => setDraft(previous => ({ ...previous, enabled: event.target.checked }))} /></label>
          <fieldset disabled={saving || selected.owner || !draft.enabled}><legend>Account role</legend><div className="access-role-options"><label className={!draft.admin ? 'selected' : ''}><input type="radio" name="account-role" checked={!draft.admin} onChange={() => setDraft(previous => ({ ...previous, admin: false }))} /><span><b>Team member</b><small>Uses only the assigned workspaces.</small></span></label><label className={draft.admin ? 'selected' : ''}><input type="radio" name="account-role" checked={draft.admin} onChange={() => setDraft(previous => ({ ...previous, admin: true, modes: [...WORKSPACE_MODES] }))} /><span><b>Administrator</b><small>Full workspace access. Can assign permissions and manage administrators.</small></span></label></div></fieldset>
          <fieldset disabled={saving || selected.owner || !draft.enabled || draft.admin}><legend>Workspace permissions</legend><p className="help">{draft.admin ? 'Administrators have access to every enabled workspace.' : 'Choose the workspaces this person can open.'}</p><div className="access-workspaces">{WORKSPACE_MODES.map(mode => <label key={mode}><input type="checkbox" checked={draft.admin || draft.modes.includes(mode)} onChange={event => setDraft(previous => ({ ...previous, modes: event.target.checked ? [...previous.modes, mode] : previous.modes.filter(value => value !== mode) }))} /><span><b>{WORKSPACE_LABELS[mode]}</b><small>{mode === 'pdf' ? 'Production registers, extraction and ERP entries' : mode === 'plates' ? 'Plate registers, matching and submission' : data.dispatchEnabled ? 'Dispatch documents, reconciliation and review' : 'Available when Dispatch is enabled for this installation'}</small></span></label>)}</div></fieldset>
          <div className="access-save-row"><div><b>{dirty ? 'Unsaved changes' : 'Permissions up to date'}</b><small>Changes take effect immediately across workspaces.</small></div><button type="button" className="btn secondary" disabled={saving || !dirty} onClick={() => setDraft(draftFor(selected))}>Discard</button><button className="btn" type="submit" disabled={saving || !dirty || selected.owner}>{saving ? 'Saving…' : 'Save access'}</button></div>
          <details className="access-history"><summary>Recent access changes</summary>{selected.history.length ? <ol>{selected.history.map((event, index) => <li key={index}><b>{event.after.admin ? 'Administrator' : event.after.enabled ? 'Team member access updated' : 'Access disabled'}</b><span>{dateLabel(event.at)} · {event.actor.displayName || phoneLabel(event.actor.phone)}</span><small>{event.after.enabled ? event.after.admin ? 'All enabled workspaces' : event.after.modes.map(mode => WORKSPACE_LABELS[mode]).join(', ') || 'No workspace assigned' : 'All workspace access blocked'}</small></li>)}</ol> : <p className="help">No changes recorded yet.</p>}</details>
        </div>
      </form> : <div className="access-editor-empty"><span>◎</span><h2 id="access-editor-title">Select a team member</h2><p>Search by name or mobile number to manage workspace permissions and administrator rights.</p></div>}</section>
    </div>
    {confirming && <dialog ref={dialogRef} className="plate-popup" aria-labelledby="access-confirm-title" onCancel={event => { event.preventDefault(); setConfirming(false); }}><div className="plate-popup-head"><h2 id="access-confirm-title">{draft.enabled && draft.admin ? 'Grant administrator access?' : 'Remove administrator access?'}</h2></div><div className="plate-popup-body"><p><b>{selected.name}</b> · {phoneLabel(selected.phone)}</p><p>{draft.enabled && draft.admin ? 'This person will have full workspace access and can grant permissions, appoint administrators and manage shared settings.' : selected.phone === data.currentPhone ? 'You will immediately lose access to this admin panel. A primary administrator can restore it.' : 'This person will lose administrator rights. Their workspace access will follow the permissions selected above.'}</p></div><div className="plate-popup-actions"><button className="btn secondary" onClick={() => setConfirming(false)}>Cancel</button><button className="btn" onClick={save}>Confirm changes</button></div></dialog>}
  </main>;
}
