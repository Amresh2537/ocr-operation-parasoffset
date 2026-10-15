"use client";

import Image from "next/image";
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from "react";

function ModeIcon({ type }) {
  if (type === "plates") return <svg viewBox="0 0 32 32" aria-hidden="true"><path d="m16 4 12 7-12 7-12-7zM4 16l12 7 12-7M4 22l12 7 12-7" /></svg>;
  if (type === "dispatch") return <svg viewBox="0 0 32 32" aria-hidden="true"><path d="M4.5 7.5h14v15h-14z"/><path d="M18.5 12.5h5l4 4v6h-9zM9 26a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm14 0a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z"/><path d="M8 11h7M8 15h6"/></svg>;
  return <svg viewBox="0 0 32 32" aria-hidden="true"><path d="M8 3.5h11l5 5v20H8z"/><path d="M19 3.5v6h5M12 15h8M12 19h8M12 23h5"/><path d="m4 12 2-2m-2 2 2 2M28 19l-2-2m2 2-2 2"/></svg>;
}

function maskedPhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits.length >= 4 ? `+91 •••••• ${digits.slice(-4)}` : "ERP user verified";
}

export default function ModeSelector({ phone, allowedModes = [], admin = false }) {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  async function choose(mode, path) {
    setBusy(mode); setError("");
    try {
      const response = await fetch("/api/mode", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Mode selection failed.");
      window.location.assign(path);
    } catch (selectionError) { setError(selectionError.message); setBusy(""); }
  }

  return <main className="mode-screen"><section className="mode-card" aria-labelledby="mode-title">
    <div className="mode-brandbar">
      <div className="login-brand"><Image className="brand-mark" src="/paras-offset-logo.png" alt="Paras Offset" width={250} height={281} priority /><span><b>Paras Offset</b><small>Operations workspace</small></span></div>
      <div className="mode-session"><i /><span><b>ERP verified</b><small>{maskedPhone(phone)}</small></span></div>
    </div>
    <div className="mode-heading"><p className="section-kicker">Select workspace</p><h1 id="mode-title">Where would you like to continue?</h1>
      <p className="mode-intro">Choose the workspace for your current task. You can switch modes later without signing in again.</p>
    </div>
    <div className="mode-options">
      {allowedModes.includes('pdf') && <button className="mode-option production" disabled={Boolean(busy)} onClick={() => choose("pdf", "/")}>
        <span className="mode-icon"><ModeIcon type="production" /></span><span className="mode-copy"><span className="mode-label">PRODUCTION</span><strong>PDF Extraction Desk</strong><small>Extract register PDFs, verify production rows, and save approved ERP completions.</small><span className="mode-enter">{busy === "pdf" ? "Opening workspace…" : "Open workspace"}<b>→</b></span></span>
      </button>}
      {allowedModes.includes('dispatch') && <button className="mode-option dispatch" disabled={Boolean(busy)} onClick={() => choose("dispatch", "/dispatch")}>
        <span className="mode-icon"><ModeIcon type="dispatch" /></span><span className="mode-copy"><span className="mode-label">ACCOUNTS & LOGISTICS</span><strong>Dispatch Reconciliation</strong><small>Connect Tally vouchers with dispatch records and review every source line safely.</small><span className="mode-enter">{busy === "dispatch" ? "Checking access…" : "Open workspace"}<b>→</b></span></span>
      </button>}
      {allowedModes.includes('plates') && <button className="mode-option plates" disabled={Boolean(busy)} onClick={() => choose("plates", "/plates")}>
        <span className="mode-icon"><ModeIcon type="plates" /></span><span className="mode-copy"><span className="mode-label">PLATE DEPARTMENT</span><strong>Plate Processing</strong><small>Upload Plate Register from Drive, extract handwritten components, match ERP items and approve plate records.</small><span className="mode-enter">{busy === "plates" ? "Opening workspace…" : "Open workspace"}<b>→</b></span></span>
      </button>}
    </div>
    {!allowedModes.length && <div className="access-feedback"><b>No workspace assigned</b><p>Ask an administrator to enable access for your mobile number.</p></div>}
    <div className="mode-account-actions">{admin && <Link className="btn secondary" href="/admin/access">User access & administrators</Link>}<button className="text-action" disabled={Boolean(busy)} onClick={async () => { setBusy('logout'); try { const response = await fetch('/api/erp/auth/logout', { method: 'POST' }); if (!response.ok) throw new Error('Sign out failed. Try again.'); router.replace('/'); router.refresh(); } catch (failure) { setError(failure.message); setBusy(''); } }}>Sign out</button></div>
    {error ? <p className="login-error" role="alert">{error}</p> : null}
    <div className="mode-footer"><span>✓</span><p><b>Secure shared login</b><small>Your verified ERP session is used across workspaces.</small></p></div>
  </section></main>;
}
