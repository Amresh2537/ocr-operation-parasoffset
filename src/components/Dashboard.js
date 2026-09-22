"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { chooseMachine, chooseOperation, processFromFilename, repairExtractedJobName, repairExtractedProcess, repairKnownRegisterTerms } from "@/lib/production-auto-match";
import PdfPageViewer from "@/components/PdfPageViewer";

const initial = { configured: {}, files: [], entries: [], stats: { queued: 0, extracting: 0, extracted: 0, duplicate: 0, failed: 0 } };
const editableFields = [
  ["jobNumber", "PDF Job No.", "number"], ["clientName", "Client", "text"], ["jobName", "Job name / जॉब नाम", "text"],
  ["jobNameSearch", "ERP search name (Roman)", "text"],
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
  if (entry.status === "MATCHED") return entry.acceptedWarnings?.length
    ? { label: "Ready with caution", tone: "verify", detail: entry.acceptedWarnings.join(" ") }
    : { label: "Ready to save", tone: "ready", detail: "Live ERP mapping verified." };
  if (entry.status === "SAVED") return { label: "Saved in ERP", tone: "saved", detail: entry.completionId ? `Completion ID ${entry.completionId}` : "ERP completion verified." };
  if (entry.status === "REJECTED") return { label: "Rejected", tone: "blocked", detail: entry.rejectionReason || "Rejected by reviewer." };
  if (["SENDING", "VERIFICATION_REQUIRED"].includes(entry.status)) return { label: "Verify ERP", tone: "verify", detail: entry.error || "Write result must be verified before any retry." };
  if (entry.pendingWarnings?.length) return { label: "Caution — confirm", tone: "verify", detail: entry.pendingWarnings.join(" ") };
  if (entry.lastValidationError) {
    const pendingExceeded = entry.lastValidationError.includes("exceeds ERP pending quantity");
    const pendingUnavailable = entry.lastValidationError.includes("pending quantity is unavailable");
    return {
      label: pendingExceeded ? "Caution — high qty" : pendingUnavailable ? "Caution — qty unavailable" : "Blocked",
      tone: pendingExceeded || pendingUnavailable ? "verify" : "blocked",
      detail: entry.lastValidationError,
    };
  }
  if (entry.autoReadiness?.state === "READY") return { label: "Ready to entry", tone: "ready", detail: entry.autoReadiness.remarks?.join(" ") || "Automatic ERP check passed." };
  if (entry.autoReadiness?.state === "WARNING") return { label: "Warning", tone: "verify", detail: entry.autoReadiness.remarks?.join(" ") || "Check the ERP caution before continuing." };
  if (entry.autoReadiness?.state === "REVIEW_REQUIRED") return { label: "Review required", tone: "review", detail: entry.autoReadiness.remarks?.join(" ") || "Automatic match needs human review." };
  return { label: "Review required", tone: "review", detail: "Confirm Job Card, operation, quantity and machine." };
}

function readinessBucket(entry) {
  if (["MATCHED", "SAVED"].includes(entry.status) && !entry.acceptedWarnings?.length) return "ready";
  if (entry.autoReadiness?.state === "READY") return "ready";
  if (entry.autoReadiness?.state === "WARNING" || entry.pendingWarnings?.length || entry.acceptedWarnings?.length) return "warning";
  if (entry.lastValidationError?.includes("pending quantity")) return "warning";
  if (entry.status === "PENDING_REVIEW") return "review";
  return "other";
}

const effectiveJobCard = (entry) => entry.jobCardNumber || entry.autoReadiness?.suggestedJobCardNumber || "";
const effectiveMachine = (entry) => entry.sourceMachineName || entry.machineName || "";
const displayMachine = (entry) => effectiveMachine(entry) || "Machine not captured";
const normalizedText = (value) => String(value || "").trim().toLocaleLowerCase();

function matchesConfidence(entry, filter) {
  const confidence = Number(entry.extractionConfidence) || 0;
  if (filter === "high") return confidence >= 90;
  if (filter === "medium") return confidence >= 75 && confidence < 90;
  if (filter === "low") return confidence < 75;
  return true;
}

async function jsonCall(url, options) {
  const response = await fetch(url, options);
  const body = await response.json();
  if (!response.ok) {
    const error = new Error(body.error || "Request failed.");
    error.details = body;
    throw error;
  }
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
  const [cardSearchMessage, setCardSearchMessage] = useState("");
  const [warningConfirmation, setWarningConfirmation] = useState(null);
  const [readinessBusy, setReadinessBusy] = useState(false);
  const [readinessFilter, setReadinessFilter] = useState("all");
  const [jobCardFilter, setJobCardFilter] = useState("");
  const [machineFilter, setMachineFilter] = useState("");
  const [processFilter, setProcessFilter] = useState("");
  const [fileFilter, setFileFilter] = useState("");
  const [confidenceFilter, setConfidenceFilter] = useState("all");
  const [entrySearch, setEntrySearch] = useState("");
  const [entrySort, setEntrySort] = useState("priority");
  const readinessRunning = useRef(false);
  const [cards, setCards] = useState([]);
  const [options, setOptions] = useState({ card: null, operations: [], machines: [] });

  const refresh = useCallback(async () => {
    const body = await jsonCall("/api/imports", { cache: "no-store" });
    setData(body);
    return body;
  }, []);

  const runReadiness = useCallback(async (silent = false) => {
    if (readinessRunning.current) return;
    readinessRunning.current = true;
    setReadinessBusy(true);
    try {
      const totals = { checked: 0, ready: 0, warning: 0, review: 0 };
      let remaining = 0;
      for (let batch = 0; batch < 10; batch += 1) {
        const body = await jsonCall("/api/entries/readiness", { method: "POST" });
        totals.checked += body.checked || 0;
        totals.ready += body.ready || 0;
        totals.warning += body.warning || 0;
        totals.review += body.review || 0;
        remaining = body.remaining || 0;
        if (!silent || totals.checked) setMessage(`ERP readiness: ${totals.checked} checked in this run, ${remaining} remaining…`);
        if (!remaining || !body.checked) break;
      }
      await refresh();
      if (!silent || totals.checked) setMessage(`ERP readiness complete: ${totals.checked} checked · ${totals.ready} ready · ${totals.warning} warnings · ${totals.review} review required${remaining ? ` · ${remaining} remaining` : ""}.`);
    } catch (error) {
      setMessage(`ERP readiness failed: ${error.message}`);
    } finally {
      readinessRunning.current = false;
      setReadinessBusy(false);
    }
  }, [refresh]);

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

  useEffect(() => {
    const unchecked = data.entries.some((entry) => entry.status === "PENDING_REVIEW" && !entry.autoReadiness?.checkedAt);
    if (data.configured?.erpLoggedIn && unchecked) queueMicrotask(() => runReadiness(true));
  }, [data.configured?.erpLoggedIn, data.entries, runReadiness]);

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

  function reextractFile(file) {
    const confirmed = window.confirm(`Re-extract ${file.name}?\n\nOpenAI tokens use honge. Pending/rejected rows replace hongi; matched, sending, verification-required aur saved ERP rows preserve rahengi.`);
    if (!confirmed) return;
    run(`/api/imports/${file.id}/extract`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reextract: true }),
    }).catch(() => {});
  }

  async function sendOtp() {
    await run("/api/erp/auth/send-otp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone }) });
  }

  async function verifyOtp() {
    await run("/api/erp/auth/verify-otp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ otp }) });
    setOtp("");
    setLoginOpen(false);
  }

  function openReview(sourceEntry) {
    // Repair older imported rows at review time too, so users do not need to
    // re-import a PDF just to recover a labelled Job Name split across fields.
    const entry = repairKnownRegisterTerms(repairExtractedProcess(repairExtractedJobName(sourceEntry)));
    const nextDraft = Object.fromEntries(editableFields.map(([key]) => [key, entry[key] ?? ""]).concat([
      ["jobCardNumber", entry.jobCardNumber ?? entry.autoReadiness?.suggestedJobCardNumber ?? ""],
      ["selectedOperationId", entry.selectedOperationId ?? entry.autoReadiness?.suggestedOperationId ?? ""],
      ["actualMachineId", entry.actualMachineId ?? entry.autoReadiness?.suggestedMachineId ?? ""], ["remarks", entry.remarks || defaultRemarks(entry)],
      ["reviewNote", entry.reviewNote || "PDF page and ERP mapping confirmed."],
    ]));
    nextDraft.processType = processFromFilename(entry.fileName) || nextDraft.processType;
    setSelected(entry);
    setDraft(nextDraft);
    setReviewError("");
    setCardSearchMessage("");
    setCards([]);
    setOptions({ card: null, operations: [], machines: [] });
    if (configured.erpLoggedIn && (nextDraft.jobNumber || nextDraft.jobNameSearch || nextDraft.jobName)) findCards(nextDraft, entry.fileName);
  }

  async function findCards(source = draft, filename = selected?.fileName) {
    const lookup = String(source.jobNumber || source.jobNameSearch || source.jobName || "").trim();
    if (!lookup) return setMessage("PDF Job No. ya Job Name enter karein.");
    setBusy(true);
    setCardSearchMessage(`ERP mein “${lookup}” ke closest Job Cards search ho rahe hain…`);
    try {
      const params = new URLSearchParams({ search: lookup });
      if (source.jobName) params.set("jobName", source.jobName);
      if (source.jobNameSearch) params.set("jobNameSearch", source.jobNameSearch);
      if (source.clientName) params.set("clientName", source.clientName);
      if (source.reference) params.set("reference", source.reference);
      if (source.processType) params.set("processType", source.processType);
      if (source.workDate) params.set("workDate", source.workDate);
      const body = await jsonCall(`/api/erp/job-cards?${params.toString()}`, { cache: "no-store" });
      setCards(body.cards);
      const resultMessage = body.jobNameMatchScore
        ? `${body.cards.length} ERP candidates ${body.matchMethod?.startsWith("ai") ? "OpenAI" : "backend text matching"} se compare hue. Closest Job Name match ${body.jobNameMatchScore}% hai${body.autoSelected ? " aur review ke liye select hua" : "—confidence kam hone ke kaaran auto-select nahi hua"}.${body.matchReason ? ` ${body.matchReason}` : ""}`
        : body.cards.length
          ? `${body.cards.length} ERP Job Card candidates mile; closest strong match nahi mila, manually select karein.`
          : `ERP Job Card candidate nahi mila${body.searchedTerms?.length ? ` (searched: ${body.searchedTerms.join(", ")})` : ""}.${body.aiNote ? ` ${body.aiNote}` : ""}`;
      setMessage(resultMessage);
      setCardSearchMessage(resultMessage);
      const exactJc = source.jobNumber ? body.cards.filter((card) => String(card.jobCardNumber) === String(source.jobNumber)) : [];
      const exactJob = source.jobNumber ? body.cards.filter((card) => String(card.jobNumber) === String(source.jobNumber)) : [];
      const match = exactJc.length === 1
        ? exactJc[0]
        : exactJc.length === 0 && exactJob.length === 1
          ? exactJob[0]
          : body.cards.find((card) => String(card.jobCardNumber) === String(body.suggestedJobCardNumber));
      if (match) {
        setDraft((value) => ({ ...value, jobCardNumber: String(match.jobCardNumber) }));
        await loadOptions(match.jobCardNumber, source, filename);
      }
    } catch (error) { setMessage(error.message); setReviewError(error.message); setCardSearchMessage(error.message); }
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

  async function confirmMatch(warningAccepted = false) {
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
      actualMachineId: Number(draft.actualMachineId), remarks: draft.remarks || "", reviewNote: draft.reviewNote || "", warningAccepted,
    };
    try {
      await run(`/api/entries/${selected.id}/review`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }, true);
    } catch (error) {
      if (error.details?.requiresConfirmation) {
        setWarningConfirmation(error.details.warnings || [error.message]);
        setReviewError("");
        await refresh().catch(() => {});
        return;
      }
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
  const readinessStats = data.entries.reduce((stats, entry) => {
    const bucket = readinessBucket(entry);
    if (bucket !== "other") stats[bucket] += 1;
    return stats;
  }, { ready: 0, warning: 0, review: 0 });
  const jobCardOptions = [...new Set(data.entries.map(effectiveJobCard).filter(Boolean).map(String))]
    .sort((left, right) => Number(left) - Number(right));
  const machineOptions = [...new Set(data.entries.map(effectiveMachine).filter(Boolean).map(String))]
    .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
  const processOptions = [...new Set(data.entries.map((entry) => entry.processType).filter(Boolean).map(String))]
    .sort((left, right) => left.localeCompare(right));
  const fileOptions = [...new Set(data.entries.map((entry) => entry.fileName).filter(Boolean).map(String))]
    .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
  const normalizedSearch = normalizedText(entrySearch);
  const filteredEntries = data.entries.filter((entry) => {
    const searchable = [entry.jobNumber, effectiveJobCard(entry), entry.clientName, entry.jobName, entry.jobNameSearch, entry.reference, entry.fileName, entry.operator, entry.rawText]
      .map(normalizedText).join(" ");
    return (readinessFilter === "all" || readinessBucket(entry) === readinessFilter)
      && (!jobCardFilter || String(effectiveJobCard(entry)) === jobCardFilter)
      && (!machineFilter || (machineFilter === "__missing__" ? !effectiveMachine(entry) : effectiveMachine(entry) === machineFilter))
      && (!processFilter || entry.processType === processFilter)
      && (!fileFilter || entry.fileName === fileFilter)
      && matchesConfidence(entry, confidenceFilter)
      && (!normalizedSearch || searchable.includes(normalizedSearch));
  }).sort((left, right) => {
    if (entrySort === "confidence-asc") return (Number(left.extractionConfidence) || 0) - (Number(right.extractionConfidence) || 0);
    if (entrySort === "confidence-desc") return (Number(right.extractionConfidence) || 0) - (Number(left.extractionConfidence) || 0);
    if (entrySort === "job") return String(left.jobNumber || "").localeCompare(String(right.jobNumber || ""), undefined, { numeric: true });
    if (entrySort === "machine") return displayMachine(left).localeCompare(displayMachine(right), undefined, { numeric: true });
    const priority = { review: 0, warning: 1, ready: 2, other: 3 };
    return priority[readinessBucket(left)] - priority[readinessBucket(right)];
  });
  const filteredInsights = {
    machines: new Set(filteredEntries.map(effectiveMachine).filter(Boolean)).size,
    jobCards: new Set(filteredEntries.map(effectiveJobCard).filter(Boolean).map(String)).size,
    lowConfidence: filteredEntries.filter((entry) => (Number(entry.extractionConfidence) || 0) < 75).length,
  };
  const filtersActive = readinessFilter !== "all" || jobCardFilter || machineFilter || processFilter || fileFilter || confidenceFilter !== "all" || entrySearch;
  const clearFilters = () => {
    setReadinessFilter("all");
    setJobCardFilter("");
    setMachineFilter("");
    setProcessFilter("");
    setFileFilter("");
    setConfidenceFilter("all");
    setEntrySearch("");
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
            <div className="body import-json-action"><button className="btn secondary full" disabled={busy || !configured.mongodb} onClick={() => run("/api/imports/pre-extracted", { method: "POST" }).catch(() => {})}>Import supplied JSON (no AI)</button><p className="sub">Renamed Drive PDFs scan karne ke baad 152 verified rows directly load karein. OpenAI tokens use nahi honge.</p></div>
            <div className="stats"><div className="stat"><span>Queued</span><b>{data.stats.queued}</b></div><div className="stat"><span>Running</span><b>{data.stats.extracting}</b></div><div className="stat"><span>Extracted</span><b>{data.stats.extracted}</b></div><div className="stat"><span>Duplicate</span><b>{data.stats.duplicate || 0}</b></div><div className="stat"><span>Failed</span><b>{data.stats.failed}</b></div></div>
            {data.files.length ? <div className="table-wrap"><table><thead><tr><th>PDF</th><th>Status</th><th>Rows</th><th>Actions</th></tr></thead><tbody>{data.files.map((file) => <tr key={file.id}><td><div className="file-name">{file.name}</div><div className="sub">{file.driveFileId}</div></td><td><span className={`pill ${file.status}`}>{file.status}</span>{file.error ? <div className="sub">{file.error}</div> : null}</td><td>{file.entryCount ?? "—"}</td><td>{file.status === "EXTRACTED" ? <button type="button" className="btn secondary compact-btn" disabled={busy || !configured.mongodb || !configured.openai} onClick={() => reextractFile(file)}>Re-extract Hindi</button> : <span className="sub">—</span>}</td></tr>)}</tbody></table></div> : <div className="empty"><b>No PDFs</b>Drive PDF ya folder scan karein.</div>}
          </section>
        </div>

        <section className="card entries"><div className="card-head"><div><h2>Extracted rows → ERP mapping</h2><p>ERP login ke baad automatic read-only readiness check; final human review required hai.</p></div><div className="readiness-controls"><span className="pill EXTRACTED">STEP 02–03</span><button className="btn secondary compact-btn" disabled={readinessBusy || !configured.erpLoggedIn} onClick={() => runReadiness()}>{readinessBusy ? "Checking…" : "Run ERP readiness"}</button></div></div>
          <div className="readiness-summary">
            <button type="button" className={readinessFilter === "ready" ? "active" : ""} onClick={() => setReadinessFilter((value) => value === "ready" ? "all" : "ready")}><span>Ready to entry</span><b>{readinessStats.ready}</b></button>
            <button type="button" className={readinessFilter === "warning" ? "active" : ""} onClick={() => setReadinessFilter((value) => value === "warning" ? "all" : "warning")}><span>Warnings</span><b>{readinessStats.warning}</b></button>
            <button type="button" className={readinessFilter === "review" ? "active" : ""} onClick={() => setReadinessFilter((value) => value === "review" ? "all" : "review")}><span>Review required</span><b>{readinessStats.review}</b></button>
          </div>
          <div className="mapping-filter-panel">
            <div className="mapping-filters">
              <label className="search-filter">Search rows<input className="input" type="search" value={entrySearch} onChange={(event) => setEntrySearch(event.target.value)} placeholder="Job no., client, reference…" /></label>
              <label>Readiness<select className="input" value={readinessFilter} onChange={(event) => setReadinessFilter(event.target.value)}><option value="all">All readiness</option><option value="ready">Ready to entry ({readinessStats.ready})</option><option value="warning">Warnings ({readinessStats.warning})</option><option value="review">Review required ({readinessStats.review})</option></select></label>
              <label>Machine<select className="input" value={machineFilter} onChange={(event) => setMachineFilter(event.target.value)}><option value="">All machines</option>{machineOptions.map((machine) => <option key={machine} value={machine}>{machine}</option>)}<option value="__missing__">Machine not captured</option></select></label>
              <label>Process<select className="input" value={processFilter} onChange={(event) => setProcessFilter(event.target.value)}><option value="">All processes</option>{processOptions.map((process) => <option key={process} value={process}>{process}</option>)}</select></label>
              <label>Source PDF<select className="input" value={fileFilter} onChange={(event) => setFileFilter(event.target.value)}><option value="">All PDFs</option>{fileOptions.map((fileName) => <option key={fileName} value={fileName}>{fileName}</option>)}</select></label>
              <label>ERP Job Card<select className="input" value={jobCardFilter} onChange={(event) => setJobCardFilter(event.target.value)}><option value="">All Job Cards</option>{jobCardOptions.map((jobCard) => <option key={jobCard} value={jobCard}>JC {jobCard}</option>)}</select></label>
              <label>Confidence<select className="input" value={confidenceFilter} onChange={(event) => setConfidenceFilter(event.target.value)}><option value="all">All confidence</option><option value="low">Needs check · below 75%</option><option value="medium">Medium · 75–89%</option><option value="high">High · 90%+</option></select></label>
              <label>Sort by<select className="input" value={entrySort} onChange={(event) => setEntrySort(event.target.value)}><option value="priority">Action priority</option><option value="confidence-asc">Lowest confidence first</option><option value="confidence-desc">Highest confidence first</option><option value="job">Job number</option><option value="machine">Machine</option></select></label>
            </div>
            <div className="filter-footer">
              <div className="filter-result">Showing <b>{filteredEntries.length}</b> of {data.entries.length} rows</div>
              <div className="filtered-insights" aria-label="Filtered row insights"><span><b>{filteredInsights.machines}</b> machines</span><span><b>{filteredInsights.jobCards}</b> Job Cards</span><span className={filteredInsights.lowConfidence ? "needs-attention" : ""}><b>{filteredInsights.lowConfidence}</b> low confidence</span></div>
              {filtersActive ? <button type="button" className="btn secondary compact-btn" onClick={clearFilters}>Clear all filters</button> : null}
            </div>
          </div>
          {filteredEntries.length ? <div className="mapping-list">
            <div className="mapping-columns" aria-hidden="true"><span /><span>Extracted row</span><span>ERP readiness</span><span>Remarks</span><span>Actions</span></div>
            {filteredEntries.map((entry) => { const readiness = readinessFor(entry); return <article className={`mapping-row ${entry.status === "DUPLICATE" ? "duplicate-row" : ""}`} key={entry.id}>
              <div className="score" style={{ "--score": entry.extractionConfidence || 0 }}><span>{entry.extractionConfidence || 0}%</span></div>
              <div><div className="entry-title">PDF Job {entry.jobNumber || "?"} · {entry.clientName || "Client unclear"}</div><div className="entry-context"><span className="context-chip machine-chip">{displayMachine(entry)}</span>{entry.processType ? <span className="context-chip">{entry.processType}</span> : null}{effectiveJobCard(entry) ? <span className="context-chip">JC {effectiveJobCard(entry)}</span> : null}</div><div className="entry-fields">{entry.quantity ?? "?"} {entry.unit || "unit not written"} · {entry.reference || "reference missing"} · Page {entry.page}</div><div className="sub">{entry.operationName ? `ERP: ${entry.operationName} / ${entry.component || "—"}` : entry.rawText}</div></div>
              <div className={`readiness ${readiness.tone}`}><b>{readiness.label}</b></div>
              <div className="row-remark">{readiness.detail}</div>
              <div className="row-actions">{entry.status !== "DUPLICATE" ? <button className="btn secondary" onClick={() => openReview(entry)}>Review</button> : null}{entry.status === "MATCHED" ? <button className="btn" disabled={busy || !configured.erpLoggedIn} onClick={() => run(`/api/entries/${entry.id}/save`, { method: "POST" }).catch(() => {})}>Save to ERP</button> : null}{["SENDING", "VERIFICATION_REQUIRED"].includes(entry.status) ? <button className="btn" disabled={busy} onClick={() => run(`/api/entries/${entry.id}/verify`, { method: "POST" }).catch(() => {})}>Verify ERP</button> : null}</div>
            </article>; })}
          </div> : <div className="empty"><b>{data.entries.length ? "No matching rows" : "No extracted rows"}</b>{data.entries.length ? "Filters change ya clear karein." : "Queued PDF process karne ke baad rows yahan milengi."}</div>}
        </section>
      </main>

      {loginOpen ? <div className="modal-backdrop"><section className="modal small-modal" role="dialog" aria-modal="true"><div className="modal-head"><div><h2>Paras Offset WhatsApp login</h2><p>ERP identity verify karein</p></div><button className="close" onClick={() => setLoginOpen(false)}>×</button></div><div className="modal-body"><label className="label">WhatsApp number with country code</label><input className="input" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="919876543210" /><button className="btn full" disabled={busy} onClick={() => sendOtp().catch(() => {})}>Send OTP</button><label className="label spaced">OTP</label><input className="input" value={otp} onChange={(event) => setOtp(event.target.value)} inputMode="numeric" maxLength={8} /><button className="btn full" disabled={busy} onClick={() => verifyOtp().catch(() => {})}>Verify login</button></div></section></div> : null}

      {selected ? <div className="modal-backdrop"><section className="modal review-modal" role="dialog" aria-modal="true"><div className="modal-head"><div><h2>Compare PDF line with ERP</h2><p>{selected.fileName} · Page {selected.page} · {selected.sourceRow}</p></div><button className="close" onClick={() => setSelected(null)}>×</button></div>
        <div className="review-grid">
          <section className="review-pane source-pane"><div className="pane-heading"><h3>1. Source PDF page</h3><a className="source-link" target="_blank" rel="noreferrer" href={`/api/imports/${selected.fileId}/pdf#page=${selected.page}`}>Open ↗</a></div><PdfPageViewer url={`/api/imports/${selected.fileId}/pdf`} pageNumber={selected.page} title={`${selected.fileName} page ${selected.page}`} /><p className="page-hint">Showing PDF page {selected.page}. Mobile par page app ke andar render hota hai; Open se original PDF khol sakte hain.</p></section>
          <section className="review-pane extraction-pane"><h3>2. PDF extracted data</h3><pre className="evidence">{selected.originalSource?.rawText || selected.rawText}</pre><div className="form-grid">{extractionFields.map(([key, label, type]) => <label key={key}>{label}<input className="input" type={type} step={type === "number" ? "any" : undefined} value={draft[key] ?? ""} onChange={(event) => setDraft((value) => ({ ...value, [key]: event.target.value }))} /></label>)}</div></section>
          <section className="review-pane erp-pane"><div className="pane-heading"><h3>3. ERP completion</h3><button className="btn secondary compact-btn" disabled={busy || !configured.erpLoggedIn} onClick={() => findCards()}>Find Job Card</button></div><label>ERP Job Card<select className="input" value={draft.jobCardNumber || ""} onChange={(event) => { const jobCardNumber = event.target.value; const source = { ...draft, jobCardNumber, selectedOperationId: "", actualMachineId: "" }; setDraft(source); loadOptions(jobCardNumber, source); }}><option value="">Select Job Card</option>{cards.map((card) => <option key={card.jobCardNumber} value={card.jobCardNumber}>JC {card.jobCardNumber} · Job {card.jobNumber || "—"} · {card.clientName} · {card.jobName}</option>)}</select>{cardSearchMessage ? <span className={`field-help search-feedback ${cards.length ? "found" : ""}`}>{cardSearchMessage}</span> : null}</label>
            {options.card ? <div className="erp-summary">JC {options.card.jobCardNumber} · Job {options.card.jobNumber || "—"}<br />{options.card.clientName} · {options.card.jobName}{selected.autoReadiness?.matchedBy === "job-name" ? <><br /><strong>Suggested from Job Name · {selected.autoReadiness.jobNameMatchScore}% text match — please confirm</strong></> : null}</div> : null}
            <label>ERP operation {draft.processType ? <span className="auto-note">From PDF: {draft.processType}</span> : processFromFilename(selected.fileName) ? <span className="auto-note">Auto: {processFromFilename(selected.fileName)} from filename</span> : null}<select className="input" disabled={!draft.jobCardNumber || !options.operations.length} value={draft.selectedOperationId || ""} onChange={(event) => setDraft((value) => ({ ...value, selectedOperationId: event.target.value }))}><option value="">{draft.jobCardNumber ? "Select exact operation" : "Select Job Card first"}</option>{options.operations.map((operation) => <option key={operation.operationId} value={operation.operationId}>{operation.operationName} · {operation.component || "—"} · {operation.machineName || "—"} · pending {operation.pendingQty ?? "?"} {operation.unit}</option>)}</select>{!draft.jobCardNumber ? <span className="field-help">Job Card match/select hone ke baad PDF header process se operation auto-select hogi.</span> : null}</label>
            <label>Actual machine <span className="auto-note">From PDF header: {draft.sourceMachineName || "not read"}</span><select className="input" value={draft.actualMachineId || ""} onChange={(event) => setDraft((value) => ({ ...value, actualMachineId: event.target.value }))}><option value="">Select machine used</option>{options.machines.map((machine) => <option key={machine.id} value={machine.id}>{machine.name} (#{machine.id})</option>)}</select></label>
            <div className="completion-grid"><label>Completed Qty ({options.operations.find((operation) => String(operation.operationId) === String(draft.selectedOperationId))?.unit || draft.unit || "sheets"})<input className="input" type="number" step="any" value={draft.quantity ?? ""} onChange={(event) => setDraft((value) => ({ ...value, quantity: event.target.value }))} /></label><label>Operator<input className="input" value={draft.operator ?? ""} onChange={(event) => setDraft((value) => ({ ...value, operator: event.target.value }))} /></label></div>
            <label>Remarks<textarea className="input textarea remarks" value={draft.remarks || ""} onChange={(event) => setDraft((value) => ({ ...value, remarks: event.target.value }))} /></label>
            <label>Source verification note<textarea className="input textarea" value={draft.reviewNote || ""} onChange={(event) => setDraft((value) => ({ ...value, reviewNote: event.target.value }))} placeholder="PDF page aur ERP selection verify karke note likhein (minimum 8 characters)" /></label>
            <div className="safety-note">Match action live ERP values dobara padhega. Duplicate document aur identity mismatch block honge; high/pending quantity caution confirmation ke baad continue kar sakte hain.</div>
          </section>
        </div>
        <div className="modal-footer"><button className="btn danger" disabled={busy || Boolean(selected.attemptId)} onClick={() => run(`/api/entries/${selected.id}/reject`, { method: "POST" }, true).catch(() => {})}>Reject row</button>{reviewError ? <div className="modal-notice" role="alert">{reviewError}</div> : null}<div className="toolbar"><button className="btn secondary" onClick={() => setSelected(null)}>Close</button><button className="btn" disabled={busy || Boolean(selected.attemptId)} onClick={() => confirmMatch().catch(() => {})}>Confirm & match ERP</button></div></div>
      </section></div> : null}
      {warningConfirmation ? <div className="warning-dialog-backdrop"><section className="warning-dialog" role="alertdialog" aria-modal="true" aria-labelledby="warning-title"><div className="warning-symbol">⚠</div><h2 id="warning-title">ERP caution</h2><p>Entry automatically reject nahi hogi. Neeche ki warning verify karke hi continue karein:</p><ul>{warningConfirmation.map((warning) => <li key={warning}>{warning}</li>)}</ul><div className="toolbar"><button className="btn secondary" disabled={busy} onClick={() => setWarningConfirmation(null)}>Go back</button><button className="btn warning-action" disabled={busy} onClick={() => { setWarningConfirmation(null); confirmMatch(true).catch(() => {}); }}>I checked — continue</button></div></section></div> : null}
    </div>
  );
}
