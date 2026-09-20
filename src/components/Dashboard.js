"use client";

import { useCallback, useEffect, useState } from "react";
import { chooseMachine, chooseOperation, processFromFilename } from "@/lib/production-auto-match";

const initial = { configured: {}, files: [], entries: [], stats: { queued: 0, extracting: 0, extracted: 0, duplicate: 0, failed: 0 } };
const editableFields = [
  ["jobNumber", "PDF Job No.", "number"], ["clientName", "Client", "text"], ["jobName", "Job name", "text"],
  ["reference", "Reference / component", "text"], ["sourceMachineName", "PDF machine", "text"], ["shift", "Shift", "text"],
  ["processType", "Process", "text"], ["colour", "Colour", "text"], ["printSpec", "Print specification", "text"],
  ["workDate", "Work date", "date"], ["quantity", "Completed quantity", "number"], ["unit", "PDF unit", "text"],
  ["side", "Side", "text"], ["operator", "Operator", "text"],
];
const extractionFields = editableFields.filter(([key]) => !["quantity", "operator"].includes(key));

function defaultRemarks(entry) {
  return [
    entry.fileName,
    `Page ${entry.page}`,
    `Job ${entry.jobNumber || "?"}`,
    entry.clientName,
    entry.reference,
    entry.colour,
    entry.printSpec,
  ].filter(Boolean).join(" | ");
}

function readinessFor(entry) {
  if (entry.status === "DUPLICATE") return { label: "Already uploaded", tone: "duplicate", detail: entry.duplicateReason || "Same machine register/row was uploaded earlier." };
  if (entry.status === "MATCHED") return { label: "Ready to save", tone: "ready", detail: "Live ERP mapping and pending quantity verified." };
  if (entry.status === "SAVED") return { label: "Saved in ERP", tone: "saved", detail: entry.completionId ? `Completion ID ${entry.completionId}` : "ERP completion verified." };
  if (entry.status === "REJECTED") return { label: "Rejected", tone: "blocked", detail: entry.rejectionReason || "Rejected by reviewer." };
  if (["SENDING", "VERIFICATION_REQUIRED"].includes(entry.status)) return { label: "Verify ERP", tone: "verify", detail: entry.error || "Write result must be verified before any retry." };
  if (entry.lastValidationError) {
    const pendingExceeded = entry.lastValidationError.includes("exceeds ERP pending quantity");
    const pendingUnavailable = entry.lastValidationError.includes("pending quantity is unavailable");
    return {
      label: pendingExceeded ? "Over pending qty" : pendingUnavailable ? "Pending qty unavailable" : "Blocked",
      tone: "blocked",
      detail: entry.lastValidationError,
    };
  }
  return { label: "Review required", tone: "review", detail: "Confirm Job Card, operation, quantity and machine." };
}

async function jsonCall(url, options) {
  const response = await fetch(url, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Request failed.");
  return body;
}

export default function Dashboard() {
  const [data, setData] = useState(initial);
  const [driveLink, setDriveLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [loginOpen, setLoginOpen] = useState(false);
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [selected, setSelected] = useState(null);
  const [draft, setDraft] = useState({});
  const [reviewError, setReviewError] = useState("");
  const [cards, setCards] = useState([]);
  const [options, setOptions] = useState({ card: null, operations: [], machines: [] });

  const refresh = useCallback(async () => {
    const body = await jsonCall("/api/imports", { cache: "no-store" });
    setData(body);
    return body;
  }, []);

  useEffect(() => {
    let active = true;
    const googleResult = new URLSearchParams(window.location.search).get("google");
    const googleMessages = {
      connected: "Google Drive connected successfully.", denied: "Google Drive permission was not granted.",
      "config-error": "Google OAuth configuration incomplete hai.", "callback-error": "Google sign-in complete nahi hua.",
    };
    if (googleMessages[googleResult]) {
      queueMicrotask(() => { if (active) setMessage(googleMessages[googleResult]); });
      window.history.replaceState({}, "", window.location.pathname);
    }
    fetch("/api/imports", { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Dashboard could not be loaded.");
        return body;
      })
      .then((body) => { if (active) setData(body); })
      .catch((error) => { if (active) setMessage(error.message); });
    return () => { active = false; };
  }, [refresh]);

  async function run(url, options, closeReview = false) {
    setBusy(true);
    setMessage("");
    try {
      const body = await jsonCall(url, options);
      setMessage(body.message || "Done.");
      await refresh();
      if (closeReview) setSelected(null);
      return body;
    } catch (error) {
      setMessage(error.message);
      throw error;
    } finally { setBusy(false); }
  }

  function scan(event) {
    event.preventDefault();
    run("/api/drive/scan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ driveLink }) }).catch(() => {});
  }

  function processNext() {
    const next = data.files.find((file) => file.status === "QUEUED" || file.status === "FAILED");
    if (!next) return setMessage("Extraction ke liye queued PDF nahi hai.");
    run(`/api/imports/${next.id}/extract`, { method: "POST" }).catch(() => {});
  }

  async function sendOtp() {
    await run("/api/erp/auth/send-otp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone }) });
  }

  async function verifyOtp() {
    await run("/api/erp/auth/verify-otp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ otp }) });
    setOtp("");
    setLoginOpen(false);
  }

  function openReview(entry) {
    const nextDraft = Object.fromEntries(editableFields.map(([key]) => [key, entry[key] ?? ""]).concat([
      ["jobCardNumber", entry.jobCardNumber ?? ""], ["selectedOperationId", entry.selectedOperationId ?? ""],
      ["actualMachineId", entry.actualMachineId ?? ""], ["remarks", entry.remarks || defaultRemarks(entry)],
      ["reviewNote", entry.reviewNote || "PDF page and ERP mapping confirmed."],
    ]));
    nextDraft.processType = processFromFilename(entry.fileName) || nextDraft.processType;
    setSelected(entry);
    setDraft(nextDraft);
    setReviewError("");
    setCards([]);
    setOptions({ card: null, operations: [], machines: [] });
    if (configured.erpLoggedIn && nextDraft.jobNumber) findCards(nextDraft, entry.fileName);
  }

  async function findCards(source = draft, filename = selected?.fileName) {
    if (!source.jobNumber) return setMessage("Pehle PDF Job No. enter karein.");
    setBusy(true);
    try {
      const body = await jsonCall(`/api/erp/job-cards?search=${encodeURIComponent(source.jobNumber)}`, { cache: "no-store" });
      setCards(body.cards);
      setMessage(`${body.cards.length} ERP Job Card match mile.`);
      const exactJc = body.cards.filter((card) => String(card.jobCardNumber) === String(source.jobNumber));
      const exactJob = body.cards.filter((card) => String(card.jobNumber) === String(source.jobNumber));
      const match = exactJc.length === 1 ? exactJc[0] : exactJc.length === 0 && exactJob.length === 1 ? exactJob[0] : null;
      if (match) {
        setDraft((value) => ({ ...value, jobCardNumber: String(match.jobCardNumber) }));
        await loadOptions(match.jobCardNumber, source, filename);
      }
    } catch (error) { setMessage(error.message); setReviewError(error.message); }
    finally { setBusy(false); }
  }

  async function loadOptions(jobCardNumber, source = draft, filename = selected?.fileName) {
    if (!jobCardNumber) return setOptions({ card: null, operations: [], machines: [] });
    setBusy(true);
    try {
      const body = await jsonCall(`/api/erp/job-cards/${jobCardNumber}/options`, { cache: "no-store" });
      setOptions(body);
      setDraft((value) => {
        const operation = chooseOperation(body.operations, { ...source, filename });
        const machine = chooseMachine(body.machines, source.sourceMachineName);
        return {
          ...value,
          jobCardNumber: String(jobCardNumber),
          selectedOperationId: value.selectedOperationId || (operation ? String(operation.operationId) : ""),
          actualMachineId: value.actualMachineId || (machine ? String(machine.id) : ""),
        };
      });
    } catch (error) { setMessage(error.message); setReviewError(error.message); }
    finally { setBusy(false); }
  }

  async function confirmMatch() {
    const failReview = (text) => { setMessage(text); setReviewError(text); };
    setReviewError("");
    if (!configured.erpLoggedIn) return failReview("Paras ERP login required hai. Review close karke ERP login karein.");
    if (!draft.jobCardNumber) return failReview("ERP Job Card select karein.");
    if (!draft.selectedOperationId) return failReview("ERP operation select karein.");
    if (!draft.actualMachineId) return failReview("Actual machine select karein.");
    if (!draft.quantity || Number(draft.quantity) <= 0) return failReview("Completed quantity zero se zyada honi chahiye.");
    if ((draft.reviewNote || "").trim().length < 8) return failReview("Source verification note minimum 8 characters ka likhein.");
    const numberOrNull = (value) => value === "" || value == null ? null : Number(value);
    const payload = {
      ...Object.fromEntries(editableFields.map(([key, , type]) => [key, type === "number" ? numberOrNull(draft[key]) : (draft[key] || null)])),
      jobCardNumber: Number(draft.jobCardNumber), selectedOperationId: Number(draft.selectedOperationId),
      actualMachineId: Number(draft.actualMachineId), remarks: draft.remarks || "", reviewNote: draft.reviewNote || "",
    };
    try {
      await run(`/api/entries/${selected.id}/review`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }, true);
    } catch (error) {
      setReviewError(error.message);
      await refresh().catch(() => {});
      throw error;
    }
  }

  const configured = data.configured || {};
  const entryStats = {
    review: data.entries.filter((entry) => !entry.status || entry.status === "PENDING_REVIEW").length,
    matched: data.entries.filter((entry) => entry.status === "MATCHED").length,
    saved: data.entries.filter((entry) => entry.status === "SAVED").length,
    verify: data.entries.filter((entry) => ["SENDING", "VERIFICATION_REQUIRED"].includes(entry.status)).length,
  };

  return (
    <div className="shell">
      <header className="topbar"><div className="topbar-inner">
        <div><p className="eyebrow">Paras / production desk</p><h1>Register se verified ERP record.</h1><p className="topbar-copy">Drive PDF extract karo, source row ko live ERP operation se match karo, phir audited production completion save karo.</p></div>
        <div className="connection">
          <div><span className={`dot ${configured.mongodb ? "on" : ""}`} />MongoDB {configured.mongodb ? "connected" : "key required"}</div>
          <div><span className={`dot ${configured.openai ? "on" : ""}`} />OpenAI {configured.openai ? "configured" : "key required"}</div>
          <div><span className={`dot ${configured.googleConnected || configured.driveAuth ? "on" : ""}`} />Drive {configured.googleConnected ? "connected" : configured.driveAuth ? "enabled" : "not connected"}</div>
          <div><span className={`dot ${configured.erpLoggedIn ? "on" : ""}`} />Paras ERP {configured.erpLoggedIn ? "WhatsApp verified" : "login required"}</div>
        </div>
      </div></header>

      <main className="main">
        <div className="notice" role="status">{message}</div>
        <section className="workflow-stats">
          <div><span>Needs review</span><b>{entryStats.review}</b></div><div><span>Matched</span><b>{entryStats.matched}</b></div>
          <div><span>Verify</span><b>{entryStats.verify}</b></div><div><span>Saved in ERP</span><b>{entryStats.saved}</b></div>
        </section>

        <div className="grid">
          <section className="card"><div className="card-head"><div><h2>Connections & source</h2><p>Drive PDF and Paras Offset ERP</p></div><span className="pill">STEP 01</span></div>
            <div className="body">
              <div className="connection-actions">
                {configured.googleOAuth ? configured.googleConnected
                  ? <button type="button" className="btn secondary" disabled={busy} onClick={() => run("/api/auth/google/disconnect", { method: "POST" }).catch(() => {})}>Disconnect Drive</button>
                  : <a className="btn" href="/api/auth/google">Connect Google Drive</a> : null}
                {configured.erpLoggedIn
                  ? <><button className="btn secondary" disabled={busy} onClick={() => run("/api/erp/test", { cache: "no-store" }).catch(() => {})}>Test ERP</button><button className="btn secondary" disabled={busy} onClick={() => run("/api/erp/auth/logout", { method: "POST" }).catch(() => {})}>ERP logout</button></>
                  : <button className="btn" disabled={busy || !configured.erpAuth} onClick={() => setLoginOpen(true)}>Paras Offset login</button>}
              </div>
              {!configured.erpAuth || !configured.erpSchedule ? <p className="warning">ERP keys missing: `.env.local` mein ERP_AUTH_SERVICE_KEY aur ERP_SCHEDULE_API_KEY add karein.</p> : null}
              <form onSubmit={scan}><label className="label" htmlFor="driveLink">Google Drive PDF/folder link</label><input id="driveLink" className="input" value={driveLink} onChange={(event) => setDriveLink(event.target.value)} placeholder="https://drive.google.com/drive/folders/…" required /><button className="btn full" disabled={busy}>{busy ? "Working…" : "Scan Drive link"}</button></form>
              <div className="steps"><div className="step"><span className="step-no">1</span><span><strong>Extract</strong>PDF rows MongoDB review queue mein aati hain.</span></div><div className="step"><span className="step-no">2</span><span><strong>Map</strong>Job Card, operation aur actual machine confirm hote hain.</span></div><div className="step"><span className="step-no">3</span><span><strong>Save</strong>ERP write attempt tag se verify hota hai.</span></div></div>
            </div>
          </section>

          <section className="card"><div className="card-head"><div><h2>PDF extraction queue</h2><p>Ek action mein ek bounded PDF</p></div><div className="toolbar"><button className="btn secondary" disabled={busy} onClick={() => refresh().catch((error) => setMessage(error.message))}>Refresh</button><button className="btn" disabled={busy || !configured.mongodb || !configured.openai} onClick={processNext}>Process next PDF</button></div></div>
            <div className="stats"><div className="stat"><span>Queued</span><b>{data.stats.queued}</b></div><div className="stat"><span>Running</span><b>{data.stats.extracting}</b></div><div className="stat"><span>Extracted</span><b>{data.stats.extracted}</b></div><div className="stat"><span>Duplicate</span><b>{data.stats.duplicate || 0}</b></div><div className="stat"><span>Failed</span><b>{data.stats.failed}</b></div></div>
            {data.files.length ? <div className="table-wrap"><table><thead><tr><th>PDF</th><th>Status</th><th>Rows</th></tr></thead><tbody>{data.files.map((file) => <tr key={file.id}><td><div className="file-name">{file.name}</div><div className="sub">{file.driveFileId}</div></td><td><span className={`pill ${file.status}`}>{file.status}</span>{file.error ? <div className="sub">{file.error}</div> : null}</td><td>{file.entryCount ?? "—"}</td></tr>)}</tbody></table></div> : <div className="empty"><b>No PDFs</b>Drive PDF ya folder scan karein.</div>}
          </section>
        </div>

        <section className="card entries"><div className="card-head"><div><h2>Extracted rows → ERP mapping</h2><p>AI confidence sirf transcription score hai; ERP match review required hai.</p></div><span className="pill EXTRACTED">STEP 02–03</span></div>
          {data.entries.length ? <div className="mapping-list">
            <div className="mapping-columns" aria-hidden="true"><span /><span>Extracted row</span><span>ERP readiness</span><span>Actions</span></div>
            {data.entries.map((entry) => { const readiness = readinessFor(entry); return <article className={`mapping-row ${entry.status === "DUPLICATE" ? "duplicate-row" : ""}`} key={entry.id}>
              <div className="score" style={{ "--score": entry.extractionConfidence || 0 }}><span>{entry.extractionConfidence || 0}%</span></div>
              <div><div className="entry-title">PDF Job {entry.jobNumber || "?"} · {entry.clientName || "Client unclear"}</div><div className="entry-fields">{entry.quantity ?? "?"} {entry.unit || "unit not written"} · {entry.processType || "process unclear"} · {entry.reference || "reference missing"} · Page {entry.page}</div><div className="sub">{entry.operationName ? `ERP: ${entry.operationName} / ${entry.component || "—"}` : entry.rawText}</div></div>
              <div className={`readiness ${readiness.tone}`}><b>{readiness.label}</b><span>{readiness.detail}</span></div>
              <div className="row-actions">{entry.status !== "DUPLICATE" ? <button className="btn secondary" onClick={() => openReview(entry)}>Review</button> : null}{entry.status === "MATCHED" ? <button className="btn" disabled={busy || !configured.erpLoggedIn} onClick={() => run(`/api/entries/${entry.id}/save`, { method: "POST" }).catch(() => {})}>Save to ERP</button> : null}{["SENDING", "VERIFICATION_REQUIRED"].includes(entry.status) ? <button className="btn" disabled={busy} onClick={() => run(`/api/entries/${entry.id}/verify`, { method: "POST" }).catch(() => {})}>Verify ERP</button> : null}</div>
            </article>; })}
          </div> : <div className="empty"><b>No extracted rows</b>Queued PDF process karne ke baad rows yahan milengi.</div>}
        </section>
      </main>

      {loginOpen ? <div className="modal-backdrop"><section className="modal small-modal" role="dialog" aria-modal="true"><div className="modal-head"><div><h2>Paras Offset WhatsApp login</h2><p>ERP identity verify karein</p></div><button className="close" onClick={() => setLoginOpen(false)}>×</button></div><div className="modal-body"><label className="label">WhatsApp number with country code</label><input className="input" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="919876543210" /><button className="btn full" disabled={busy} onClick={() => sendOtp().catch(() => {})}>Send OTP</button><label className="label spaced">OTP</label><input className="input" value={otp} onChange={(event) => setOtp(event.target.value)} inputMode="numeric" maxLength={8} /><button className="btn full" disabled={busy} onClick={() => verifyOtp().catch(() => {})}>Verify login</button></div></section></div> : null}

      {selected ? <div className="modal-backdrop"><section className="modal review-modal" role="dialog" aria-modal="true"><div className="modal-head"><div><h2>Compare PDF line with ERP</h2><p>{selected.fileName} · Page {selected.page} · {selected.sourceRow}</p></div><button className="close" onClick={() => setSelected(null)}>×</button></div>
        <div className="review-grid">
          <section className="review-pane source-pane"><div className="pane-heading"><h3>1. Source PDF page</h3><a className="source-link" target="_blank" rel="noreferrer" href={`/api/imports/${selected.fileId}/pdf#page=${selected.page}`}>Open ↗</a></div><iframe className="pdf-frame" title={`${selected.fileName} page ${selected.page}`} src={`/api/imports/${selected.fileId}/pdf#page=${selected.page}`} /><p className="page-hint">Showing PDF page {selected.page}. Browser PDF toolbar se zoom kar sakte hain.</p></section>
          <section className="review-pane extraction-pane"><h3>2. PDF extracted data</h3><pre className="evidence">{selected.originalSource?.rawText || selected.rawText}</pre><div className="form-grid">{extractionFields.map(([key, label, type]) => <label key={key}>{label}<input className="input" type={type} step={type === "number" ? "any" : undefined} value={draft[key] ?? ""} onChange={(event) => setDraft((value) => ({ ...value, [key]: event.target.value }))} /></label>)}</div></section>
          <section className="review-pane erp-pane"><div className="pane-heading"><h3>3. ERP completion</h3><button className="btn secondary compact-btn" disabled={busy || !configured.erpLoggedIn} onClick={() => findCards()}>Find Job Card</button></div><label>ERP Job Card<select className="input" value={draft.jobCardNumber || ""} onChange={(event) => { const jobCardNumber = event.target.value; const source = { ...draft, jobCardNumber, selectedOperationId: "", actualMachineId: "" }; setDraft(source); loadOptions(jobCardNumber, source); }}><option value="">Select Job Card</option>{cards.map((card) => <option key={card.jobCardNumber} value={card.jobCardNumber}>JC {card.jobCardNumber} · Job {card.jobNumber || "—"} · {card.clientName} · {card.jobName}</option>)}</select></label>
            {options.card ? <div className="erp-summary">JC {options.card.jobCardNumber} · Job {options.card.jobNumber || "—"}<br />{options.card.clientName} · {options.card.jobName}</div> : null}
            <label>ERP operation {processFromFilename(selected.fileName) ? <span className="auto-note">Auto: {processFromFilename(selected.fileName)} from filename</span> : null}<select className="input" value={draft.selectedOperationId || ""} onChange={(event) => setDraft((value) => ({ ...value, selectedOperationId: event.target.value }))}><option value="">Select exact operation</option>{options.operations.map((operation) => <option key={operation.operationId} value={operation.operationId}>{operation.operationName} · {operation.component || "—"} · {operation.machineName || "—"} · pending {operation.pendingQty ?? "?"} {operation.unit}</option>)}</select></label>
            <label>Actual machine <span className="auto-note">From PDF header: {draft.sourceMachineName || "not read"}</span><select className="input" value={draft.actualMachineId || ""} onChange={(event) => setDraft((value) => ({ ...value, actualMachineId: event.target.value }))}><option value="">Select machine used</option>{options.machines.map((machine) => <option key={machine.id} value={machine.id}>{machine.name} (#{machine.id})</option>)}</select></label>
            <div className="completion-grid"><label>Completed Qty ({options.operations.find((operation) => String(operation.operationId) === String(draft.selectedOperationId))?.unit || draft.unit || "sheets"})<input className="input" type="number" step="any" value={draft.quantity ?? ""} onChange={(event) => setDraft((value) => ({ ...value, quantity: event.target.value }))} /></label><label>Operator<input className="input" value={draft.operator ?? ""} onChange={(event) => setDraft((value) => ({ ...value, operator: event.target.value }))} /></label></div>
            <label>Remarks<textarea className="input textarea remarks" value={draft.remarks || ""} onChange={(event) => setDraft((value) => ({ ...value, remarks: event.target.value }))} /></label>
            <label>Source verification note<textarea className="input textarea" value={draft.reviewNote || ""} onChange={(event) => setDraft((value) => ({ ...value, reviewNote: event.target.value }))} placeholder="PDF page aur ERP selection verify karke note likhein (minimum 8 characters)" /></label>
            <div className="safety-note">Match action live ERP values dobara padhega: Job/JC, process, reference, pending quantity, unit aur machine mismatch par save block hoga.</div>
          </section>
        </div>
        <div className="modal-footer"><button className="btn danger" disabled={busy || Boolean(selected.attemptId)} onClick={() => run(`/api/entries/${selected.id}/reject`, { method: "POST" }, true).catch(() => {})}>Reject row</button>{reviewError ? <div className="modal-notice" role="alert">{reviewError}</div> : null}<div className="toolbar"><button className="btn secondary" onClick={() => setSelected(null)}>Close</button><button className="btn" disabled={busy || Boolean(selected.attemptId)} onClick={() => confirmMatch().catch(() => {})}>Confirm & match ERP</button></div></div>
      </section></div> : null}
    </div>
  );
}
