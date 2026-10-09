'use client';
import AiConnections from '@/components/AiConnections';

export default function PlateConnections({ configured, isAdmin, call, onChanged }) {
  return <section className="card source-card plate-connections">
    <div className="card-head"><div><p className="section-kicker">PLATE WORKSPACE SETTINGS</p><h2>Connections & settings</h2><p>Use the shared AI and Drive connections for handwritten plate registers.</p></div></div>
    <div className="body">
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
      <AiConnections isAdmin={isAdmin} call={call} onChanged={onChanged} />
      <p className="help">These connections are shared with PDF Extraction. After connecting a provider and choosing a model, return to Plate Registers to retry extraction.</p>
      <button className="btn secondary compact-btn" onClick={() => onChanged().catch(() => {})}>Refresh connection status</button>
    </div>
  </section>;
}
