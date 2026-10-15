'use client';
import { useState } from 'react';
import AiConnections from '@/components/AiConnections';
import { driveFolderLink } from '@/lib/drive-folder-selection.mjs';

export default function PlateConnections({ configured, isAdmin, call, onChanged, automation, onAutomationChanged }) {
  const [folder, setFolder] = useState(null), [saving, setSaving] = useState(false), [feedback, setFeedback] = useState('');
  const folderValue = folder ?? automation?.folder ?? '';
  async function saveFolder(event) {
    event.preventDefault();
    const link = driveFolderLink(folderValue);
    if (!link) { setFeedback('Enter a valid Google Drive folder link.'); return; }
    setSaving(true); setFeedback('');
    try {
      const result = await call('/api/plates/automation', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stage: 'scan', link }) });
      if (result.status === 'busy') { setFeedback('A folder check is already running. Try saving again shortly.'); return; }
      await onAutomationChanged();
      setFolder(link); setFeedback(`Folder saved. ${result.added || 0} new files queued. Automatic checks run every 5 minutes.`);
    } catch (error) { setFeedback(error.message); }
    finally { setSaving(false); }
  }
  return <section className="card source-card plate-connections">
    <div className="card-head"><div><p className="section-kicker">PLATE WORKSPACE SETTINGS</p><h2>Connections & settings</h2><p>Use the shared AI and Drive connections for handwritten plate registers.</p></div></div>
    <div className="body">
      {isAdmin && <div className="access-settings-link"><div><b>User access & administrators</b><p>Assign workspaces by mobile number and manage administrator rights.</p></div><a className="btn secondary" href="/admin/access">Manage user access →</a></div>}
      <div className="access-panel">
        <div className="service-row"><div className="service-identity"><span className="service-mark erp-mark">P</span><span><strong>Paras ERP</strong><small>Your ERP session is verified.</small></span></div><span className="connected-badge"><i className="dot on" />Verified</span></div>
        <div className="service-row"><div className="service-identity"><span className="service-mark google-mark">G</span><span><strong>Google Drive</strong><small>{configured?.driveAuth ? 'Shared Drive connection is ready.' : 'Connect Drive to scan private files and folders. Public file links can also be used.'}</small></span></div>
          <div className="service-actions"><span className={`connected-badge ${configured?.driveAuth ? '' : 'muted'}`}><i className={`dot ${configured?.driveAuth ? 'on' : ''}`} />{configured?.driveAuth ? 'Connected' : 'Setup required'}</span>
          {isAdmin && configured?.googleOAuth ? <a className="btn secondary compact-btn" href="/api/auth/google">{configured.googleConnected ? 'Replace Drive account' : 'Connect Google Drive'}</a> : null}</div>
        </div>
        {configured && !configured.driveAuth && !isAdmin ? <p className="help">An ERP administrator can connect the shared Google Drive account.</p> : null}
        {isAdmin && configured && !configured.googleOAuth && !configured.driveAuth ? <p className="help">Configure Google OAuth or Drive credentials on the server to connect a shared account.</p> : null}
        <div className="service-row"><div className="service-identity"><span className="service-mark erp-mark">✓</span><span><strong>Approved ERP submissions</strong><small>{configured?.plateWritesEnabled ? 'Approved plate batches can be saved to ERP.' : 'Live plate submissions are off; extraction and review remain available.'}</small></span></div><span className={`connected-badge ${configured?.plateWritesEnabled ? '' : 'muted'}`}>{configured?.plateWritesEnabled ? 'Live enabled' : 'Live off'}</span></div>
        {configured && !configured.erpAdminConfigured ? <p className="warning">Administrator setup is pending. Configure the ERP administrator account before changing shared connections.</p> : null}
      </div>
      <section className="plate-panel" aria-labelledby="plate-drive-folder-title">
        <h3 id="plate-drive-folder-title">Automatic plate register extraction</h3>
        <p>Save your plate register folder once. New PDFs and register images will be fetched every 5 minutes and extracted automatically with your selected AI model.</p>
        <form onSubmit={saveFolder}><label className="label" htmlFor="plateDriveFolder">Plate register Drive folder</label><div className="input-action"><input id="plateDriveFolder" className="input" type="url" value={folderValue} onChange={event => { setFolder(event.target.value); setFeedback(''); }} placeholder="https://drive.google.com/drive/folders/…" required disabled={saving} /><button className="btn" type="submit" disabled={saving || !configured?.driveAuth || !folderValue.trim()}>{saving ? 'Saving folder…' : 'Save folder & start'}</button></div></form>
        {automation?.folder && <p className="help">Saved folder: <a href={automation.folder} target="_blank" rel="noreferrer">Open Drive folder ↗</a> · {automation.queued || 0} files waiting.</p>}
        <p className="help">PDF, JPG/JPEG, PNG and WebP files directly inside this folder are processed, up to 15 MB per file. Connect Google Drive and select an AI model to enable automatic extraction. Extracted rows remain available for review.</p>
        {automation?.folder && <p className="help">{automation.backgroundEnabled ? 'Background mode is enabled. The configured schedule can also check while the workspace is closed.' : 'Automatic checks run while the plate workspace is open.'}</p>}
        {feedback && <p className="help" role="status">{feedback}</p>}
      </section>
      <AiConnections isAdmin={isAdmin} call={call} onChanged={onChanged} />
      <p className="help">These connections are shared with PDF Extraction. After connecting a provider and choosing a model, return to Plate Registers to retry extraction.</p>
      <button className="btn secondary compact-btn" onClick={() => onChanged().catch(() => {})}>Refresh connection status</button>
    </div>
  </section>;
}
