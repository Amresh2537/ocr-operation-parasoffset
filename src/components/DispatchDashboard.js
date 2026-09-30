"use client";

import Image from "next/image";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";

const empty = {
  configured: {},
  stats: { documents: 0, lines: 0, review: 0, posted: 0, states: {} },
  connections: [],
  lastRun: null,
  runs: [],
  documents: [],
  reviewRows: [],
  auditRows: [],
  commands: [],
};

const views = [
  { id: "overview", label: "Overview", icon: "home" },
  { id: "review", label: "Review queue", icon: "review" },
  { id: "documents", label: "Source documents", icon: "document" },
  { id: "activity", label: "Sync activity", icon: "activity" },
  { id: "setup", label: "Bridge setup", icon: "settings" },
];

function AppIcon({ name }) {
  const paths = {
    home: <><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5M9 21v-7h6v7"/></>,
    review: <><path d="M5 3h14v18H5z"/><path d="M8 7h8M8 11h8M8 15h5"/><path d="m15.5 17 1.5 1.5 3-3"/></>,
    document: <><path d="M6 2h8l4 4v16H6z"/><path d="M14 2v5h5M9 11h6M9 15h6M9 19h4"/></>,
    activity: <><path d="M4 19V9M10 19V4M16 19v-7M22 19H2"/></>,
    settings: <><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-4V21a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9A1.7 1.7 0 0 0 3 14H2.8v-4H3a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1a1.7 1.7 0 0 0 1.9.3A1.7 1.7 0 0 0 10 3V2.8h4V3a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4H21a1.7 1.7 0 0 0-1.6 1Z"/></>,
    switch: <><path d="M8 7h11l-3-3M16 10l3-3-3-3M16 17H5l3 3M8 14l-3 3 3 3"/></>,
    logout: <><path d="M10 4H4v16h6M14 8l4 4-4 4M18 12H8"/></>,
    refresh: <><path d="M20 6v5h-5"/><path d="M19 11a7 7 0 1 0 .1 3"/></>,
  };
  return <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>;
}

function dateTime(value) {
  if (!value) return "Not yet";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}

function stateLabel(value) {
  return String(value || "UNPROCESSED").replaceAll("_", " ");
}

function stateTone(value) {
  if (["POSTED", "ALREADY_RECORDED", "COMPLETED"].includes(value)) return "success";
  if (["FAILED", "ERROR", "SOURCE_CANCELLED", "SOURCE_REMOVED"].includes(value)) return "danger";
  if (["REVIEW_REQUIRED", "RUNNING"].includes(value)) return "warning";
  return "neutral";
}

function maskedPhone(phone) {
  const value = String(phone || "");
  if (value.length < 4) return "ERP user";
  return `+91 •••••• ${value.slice(-4)}`;
}

function EmptyState({ title, copy }) {
  return <div className="dispatch-empty-state"><span>✓</span><strong>{title}</strong><p>{copy}</p></div>;
}

export default function DispatchDashboard({ user }) {
  const router = useRouter();
  const [activeView, setActiveView] = useState("overview");
  const [data, setData] = useState(empty);
  const [loading, setLoading] = useState(true);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [clientSearch, setClientSearch] = useState("");
  const [dateSort, setDateSort] = useState("desc");
  const [auditSearch, setAuditSearch] = useState("");
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncMessage, setSyncMessage] = useState("");
  const [stateFilter, setStateFilter] = useState("ALL");
  const [selectedLineId, setSelectedLineId] = useState("");
  const [busyAction, setBusyAction] = useState(false);
  const [fix, setFix] = useState({ challanNo: "", jobCardNo: "", orderId: "", note: "", reason: "" });
  const [jobLookup, setJobLookup] = useState(null);
  const [splits, setSplits] = useState({});

  const loadStatus = useCallback(async ({ quiet = false } = {}) => {
    if (!quiet) setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/dispatch/bridge/status", { cache: "no-store" });
      if (response.status === 401) {
        window.location.replace("/");
        return;
      }
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Dispatch status could not be loaded.");
      setData({ ...empty, ...body, stats: { ...empty.stats, ...body.stats } });
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Dispatch status could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetch("/api/dispatch/bridge/status", { cache: "no-store" })
      .then(async (response) => {
        if (response.status === 401) {
          window.location.replace("/");
          return null;
        }
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Dispatch status could not be loaded.");
        return body;
      })
      .then((body) => {
        if (active && body) setData({ ...empty, ...body, stats: { ...empty.stats, ...body.stats } });
      })
      .catch((requestError) => {
        if (active) setError(requestError instanceof Error ? requestError.message : "Dispatch status could not be loaded.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  const signOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await fetch("/api/erp/auth/logout", { method: "POST" });
    } finally {
      window.location.replace("/");
    }
  };

  const filteredRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return data.reviewRows.filter((row) => {
      if (stateFilter !== "ALL" && row.processingState !== stateFilter) return false;
      if (clientSearch.trim() && !String(row.partyName || "").toLowerCase().includes(clientSearch.trim().toLowerCase())) return false;
      if (!query) return true;
      return [row.voucherNumber, row.partyName, row.itemName, row.description, row.jobReference, row.poNumber, row.lotReference, row.serialReference]
        .some((value) => String(value || "").toLowerCase().includes(query));
    }).sort((left, right) => (dateSort === "desc" ? -1 : 1) * String(left.voucherDate || left.updatedAt || "").localeCompare(String(right.voucherDate || right.updatedAt || "")));
  }, [data.reviewRows, search, clientSearch, stateFilter, dateSort]);

  const filteredAudit = useMemo(() => data.auditRows.filter((entry) => [entry.docNo, entry.client, entry.outcome, entry.ruleResult, entry.message, entry.transactionId].some((value) => String(value || "").toLowerCase().includes(auditSearch.trim().toLowerCase()))), [data.auditRows, auditSearch]);

  const requestSync = async (mode) => {
    const bridgeId = data.connections[0]?.bridgeId;
    if (!bridgeId || syncBusy) return;
    setSyncBusy(true);
    setSyncMessage("");
    setError("");
    try {
      const response = await fetch("/api/dispatch/sync-request", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode, bridgeId }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not queue the Tally sync.");
      setSyncMessage(mode === "RECONCILIATION" ? "Full report-only reconciliation queued on the Tally bridge." : "Sync requested. The Tally bridge will pick it up shortly.");
      await loadStatus({ quiet: true });
    } catch (requestError) { setError(requestError.message); }
    finally { setSyncBusy(false); }
  };

  const selectedRow = filteredRows.find((row) => row.id === selectedLineId) || filteredRows[0] || null;
  const orderOptions = [...(selectedRow?.candidateOrders || []), ...(jobLookup?.orders || [])].filter((order, index, rows) => rows.findIndex((item) => String(item.id) === String(order.id)) === index);
  const chooseRow = (row) => {
    setSelectedLineId(row.id);
    setFix({ challanNo: row.overrides?.values?.challanNo || row.challanNo || "", jobCardNo: row.overrides?.values?.jobCardNo || row.jobReference || "", orderId: row.overrides?.values?.orderId || "", note: "", reason: "" });
    setJobLookup(null);
    setSplits(Object.fromEntries((row.overrides?.quantitySplits || []).map((item) => [String(item.orderId), String(item.quantity)])));
  };

  const lookupJob = async () => {
    if (!fix.jobCardNo.trim()) return;
    setBusyAction(true);
    setError("");
    try {
      const response = await fetch(`/api/dispatch/job-lookup?jobNo=${encodeURIComponent(fix.jobCardNo.trim())}`, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Job lookup failed.");
      setJobLookup(body);
    } catch (requestError) { setError(requestError.message); }
    finally { setBusyAction(false); }
  };

  const lineAction = async (action) => {
    if (!selectedRow || busyAction) return;
    setBusyAction(true);
    setError("");
    try {
      const values = {};
      if (fix.challanNo.trim() && fix.challanNo.trim() !== (selectedRow.challanNo || "")) values.challanNo = fix.challanNo.trim();
      if (fix.jobCardNo.trim() && fix.jobCardNo.trim() !== (selectedRow.jobReference || "")) {
        if (!jobLookup?.confirmed) throw new Error("Confirm the job card with the live ERP lookup first.");
        values.jobCardNo = fix.jobCardNo.trim();
      }
      if (fix.orderId) values.orderId = Number(fix.orderId);
      const quantitySplits = Object.entries(splits).filter(([, quantity]) => quantity !== "" && Number(quantity) > 0).map(([orderId, quantity]) => ({ orderId: Number(orderId), quantity: Number(quantity) }));
      if (quantitySplits.length && Math.abs(quantitySplits.reduce((sum, item) => sum + item.quantity, 0) - Number(selectedRow.quantity)) > 0.000001) throw new Error(`Split quantities must total ${selectedRow.quantity}.`);
      const payload = action === "override" ? { action, version: Number(selectedRow.version || 0), values, quantitySplits, note: fix.note, processWithUpload: !selectedRow.reportOnly && selectedRow.syncMode === "LIVE" && data.configured.writesEnabled } :
        action === "post" || action === "reject" ? { action, version: Number(selectedRow.version || 0), ...(action === "reject" ? { reason: fix.reason } : {}) } : { action };
      const response = await fetch(`/api/dispatch/lines/${selectedRow.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Dispatch action failed.");
      await loadStatus({ quiet: true });
      setFix({ challanNo: "", jobCardNo: "", orderId: "", note: "", reason: "" });
      setSplits({});
      setJobLookup(null);
    } catch (requestError) { setError(requestError.message); }
    finally { setBusyAction(false); }
  };
  const connection = data.connections[0];
  const lastRunFailed = connection?.bridgeHealth === "FAILED" || data.lastRun?.status === "FAILED";
  const healthy = Boolean(connection?.lastSuccessfulSyncAt) && !lastRunFailed;
  const setupReady = Boolean(data.configured.enabled && data.configured.token && data.configured.company);
  const title = views.find((view) => view.id === activeView)?.label || "Dispatch";

  return <div className="dispatch-app-shell">
    <aside className="dispatch-sidebar">
      <div className="dispatch-side-brand">
        <Image src="/paras-offset-logo.png" alt="Paras Offset" width={250} height={281} priority />
        <span><b>Paras Offset</b><small>Dispatch reconciliation</small></span>
      </div>

      <nav className="dispatch-nav" aria-label="Dispatch workspace">
        <p>Workspace</p>
        {views.map((view) => <button key={view.id} type="button" className={activeView === view.id ? "active" : ""} onClick={() => setActiveView(view.id)}>
          <span><AppIcon name={view.icon} /></span>
          <b>{view.label}</b>
          {view.id === "review" && data.stats.review > 0 ? <em>{data.stats.review}</em> : null}
        </button>)}
        <p>Application</p>
        <button type="button" onClick={() => router.push("/choose-mode")}><span><AppIcon name="switch" /></span><b>Switch mode</b></button>
      </nav>

      <div className="dispatch-side-user">
        <div className="dispatch-user-avatar">{String(user?.userId || "U").slice(0, 1).toUpperCase()}</div>
        <span><b>ERP user</b><small>{maskedPhone(user?.phone)}</small></span>
        <button type="button" onClick={signOut} disabled={signingOut} aria-label="Sign out"><AppIcon name="logout" />{signingOut ? "Signing out…" : "Sign out"}</button>
      </div>
    </aside>

    <main className="dispatch-workspace">
      <header className="dispatch-workspace-head">
        <div><p>DISPATCH CONTROL</p><h1>{title}</h1></div>
        <button type="button" onClick={() => loadStatus()} disabled={loading}><AppIcon name="refresh" />{loading ? "Refreshing…" : "Refresh data"}</button>
      </header>

      <div className="dispatch-content">
        {error ? <div className="dispatch-error">{error}</div> : null}
        {syncMessage ? <div className="dispatch-contract-note"><span>{syncMessage}</span></div> : null}

        {activeView === "overview" ? <>
          <section className={`dispatch-health-banner ${healthy ? "healthy" : lastRunFailed ? "failed" : "waiting"}`}>
            <div className="dispatch-health-copy"><p>LIVE OPERATIONS</p><h2>{healthy ? "Tally bridge is connected" : lastRunFailed ? "Latest sync needs attention" : "Ready for the first Tally sync"}</h2><span>{healthy ? `Last successful upload from ${connection?.company || "Tally"} at ${dateTime(connection?.lastSuccessfulSyncAt)}.` : lastRunFailed ? data.lastRun?.error || "Open Sync activity to inspect the failed bridge run." : "Complete Bridge setup on the accounts computer, then run a report-only sync."}</span></div>
            <div className="dispatch-health-state"><i /><span><small>SYNC HEALTH</small><b>{healthy ? "Connected" : lastRunFailed ? "Action required" : "Waiting"}</b></span></div>
          </section>
          <div className="dispatch-actions"><button type="button" onClick={() => requestSync("LIVE")} disabled={syncBusy || !connection}>{syncBusy ? "Sending request…" : "Sync now"}</button><button type="button" onClick={() => requestSync("RECONCILIATION")} disabled={syncBusy || !connection}>Full report-only reconciliation</button></div>

          <section className="dispatch-metrics">
            <article><small>Source documents</small><b>{data.stats.documents}</b><span>Delivery Notes and invoices</span></article>
            <article><small>Voucher lines</small><b>{data.stats.lines}</b><span>Tracked independently</span></article>
            <article><small>Needs review</small><b>{data.stats.review}</b><span>Business exceptions only</span></article>
            <article><small>Posted / duplicate</small><b>{data.stats.posted}</b><span>Protected from reposting</span></article>
          </section>

          <div className="dispatch-two-column">
            <section className="dispatch-card">
              <div className="dispatch-card-head"><div><p>NEXT STEPS</p><h2>Go-live checklist</h2></div><button type="button" onClick={() => setActiveView("setup")}>Open setup</button></div>
              <div className="dispatch-checklist">
                <div className={data.configured.enabled ? "done" : ""}><i>{data.configured.enabled ? "✓" : "1"}</i><span><b>Enable dispatch workspace</b><small>{data.configured.enabled ? "Dispatch mode is enabled." : "Set DISPATCH_ENABLED=true on the hosted app."}</small></span></div>
                <div className={data.configured.token ? "done" : ""}><i>{data.configured.token ? "✓" : "2"}</i><span><b>Pair the Windows bridge</b><small>{data.configured.token ? "Bridge token is configured securely." : "Generate a token in the local panel on port 8787."}</small></span></div>
                <div className={data.configured.company ? "done" : ""}><i>{data.configured.company ? "✓" : "3"}</i><span><b>Lock the Tally company</b><small>{data.configured.companyName || "Set the exact company name used in Tally."}</small></span></div>
                <div className={connection ? "done" : ""}><i>{connection ? "✓" : "4"}</i><span><b>Run report-only validation</b><small>{connection ? `ALTERID watermark: ${connection.watermark || 0}` : "Test Tally on port 9000 before enabling writes."}</small></span></div>
              </div>
            </section>

            <section className="dispatch-card">
              <div className="dispatch-card-head"><div><p>EXCEPTIONS</p><h2>Latest review items</h2></div><button type="button" onClick={() => setActiveView("review")}>View all</button></div>
              {data.reviewRows.length ? <div className="dispatch-mini-list">{data.reviewRows.slice(0, 5).map((row) => <button type="button" key={row.id} onClick={() => { chooseRow(row); setActiveView("review"); }}>
                <i className={stateTone(row.processingState)} />
                <span><b>{row.itemName || row.description || "Unnamed voucher line"}</b><small>{row.partyName || "Party not supplied"} · {row.voucherNumber || "No voucher no."}</small></span>
                <em>{stateLabel(row.processingState)}</em>
              </button>)}</div> : <EmptyState title="No exceptions waiting" copy="New unmatched or incomplete voucher lines will appear here." />}
            </section>
          </div>
        </> : null}

        {activeView === "review" ? <section className="dispatch-card dispatch-wide-card">
          <div className="dispatch-card-head"><div><p>HUMAN REVIEW</p><h2>Voucher line exceptions</h2></div><span>{filteredRows.length} rows shown</span></div>
          <div className="dispatch-filterbar">
            <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search invoice / DN number or item…" aria-label="Search document or item" />
            <input value={clientSearch} onChange={(event) => setClientSearch(event.target.value)} placeholder="Search client" aria-label="Search client" />
            <select value={dateSort} onChange={(event) => setDateSort(event.target.value)} aria-label="Sort review queue by date"><option value="desc">Date, newest first</option><option value="asc">Date, oldest first</option></select>
            <select value={stateFilter} onChange={(event) => setStateFilter(event.target.value)} aria-label="Filter by state">
              <option value="ALL">All open states</option>
              <option value="UNPROCESSED">Unprocessed</option>
              <option value="REVIEW_REQUIRED">Review required</option>
              <option value="ERROR">Error</option>
              <option value="READY_TO_POST">Ready to post</option>
              <option value="VERIFICATION_REQUIRED">Verification required</option>
              <option value="POSTED">Posted with flag</option>
              <option value="SOURCE_CANCELLED">Source cancelled</option>
              <option value="SOURCE_REMOVED">Source removed</option>
            </select>
          </div>
          {filteredRows.length ? <div className="dispatch-review-layout">
            <div className="dispatch-review-list">{filteredRows.map((row) => <button type="button" key={row.id} className={selectedRow?.id === row.id ? "active" : ""} onClick={() => chooseRow(row)}>
              <i className={stateTone(row.processingState)} />
              <span><b>{row.itemName || row.description || "Unnamed line"}</b><small>{row.partyName || "Unknown party"} · {row.voucherNumber || "No voucher no."}</small></span>
              <em>{row.quantityText || [row.quantity, row.unit].filter(Boolean).join(" ") || "—"}</em>
            </button>)}</div>
            <div className="dispatch-line-detail">
              <div className="dispatch-line-title"><span className={`dispatch-status ${stateTone(selectedRow?.processingState)}`}>{stateLabel(selectedRow?.processingState)}</span><small>ALTERID {selectedRow?.sourceAlterId || "—"}</small></div>
              <h3>{selectedRow?.itemName || selectedRow?.description || "Voucher line"}</h3>
              <p>{selectedRow?.partyName || "Party not supplied"} · {selectedRow?.voucherTypeName || "Voucher"} {selectedRow?.voucherNumber || ""}</p>
              <dl>
                <div><dt>Voucher date</dt><dd>{selectedRow?.voucherDate || "—"}</dd></div>
                <div><dt>Quantity</dt><dd>{selectedRow?.quantityText || [selectedRow?.quantity, selectedRow?.unit].filter(Boolean).join(" ") || "—"}</dd></div>
                <div><dt>Job reference</dt><dd>{selectedRow?.jobReference || "Missing"}</dd></div>
                <div><dt>PO number</dt><dd>{selectedRow?.poNumber || "Missing"}</dd></div>
                <div><dt>Lot reference</dt><dd>{selectedRow?.lotReference || "Missing"}</dd></div>
                <div><dt>Serial reference</dt><dd>{selectedRow?.serialReference || "Missing"}</dd></div>
                <div><dt>Challan</dt><dd>{selectedRow?.challanNo || "Missing"}</dd></div>
                <div><dt>Rule</dt><dd>{selectedRow?.ruleResult || "Not evaluated"}</dd></div>
              </dl>
              {selectedRow?.flags?.length ? <ul className="dispatch-flags">{selectedRow.flags.map((flag, index) => <li key={`${flag.code}-${index}`}><b>{flag.code}</b> — {flag.reason}</li>)}</ul> : null}
              {selectedRow?.lastTechnicalError ? <p className="dispatch-inline-error">{selectedRow.lastTechnicalError}</p> : null}
              {["UNPROCESSED", "REVIEW_REQUIRED", "READY_TO_POST", "ERROR"].includes(selectedRow?.processingState) ? <div className="dispatch-fix-form">
                <label>Challan number<input value={fix.challanNo} onChange={(event) => setFix((current) => ({ ...current, challanNo: event.target.value }))} placeholder="Enter missing challan" /></label>
                <label>Job card number<span className="dispatch-inline-field"><input value={fix.jobCardNo} onChange={(event) => { setFix((current) => ({ ...current, jobCardNo: event.target.value })); setJobLookup(null); }} placeholder="JOB number" /><button type="button" onClick={lookupJob} disabled={busyAction || !fix.jobCardNo}>Check ERP</button></span></label>
                {jobLookup ? <p>{jobLookup.confirmed ? `Confirmed in ERP: ${jobLookup.orders.length} dispatch order(s).` : "No exact job card found in ERP."}</p> : null}
                {orderOptions.length ? <label>ERP order<select value={fix.orderId} onChange={(event) => setFix((current) => ({ ...current, orderId: event.target.value }))}><option value="">Use rule match</option>{orderOptions.map((order) => <option key={order.id} value={order.id}>{order.itemName} · PO {order.poNo || "—"} · pending {order.pendingQty}</option>)}</select></label> : null}
                {selectedRow?.flags?.some((flag) => flag.code === "ambiguous_split") && orderOptions.length ? <fieldset className="dispatch-split-fields"><legend>Quantity split by ERP order</legend>{orderOptions.map((order) => <label key={order.id}>{order.itemName} · PO {order.poNo || "—"}<input type="number" min="0" step="any" value={splits[String(order.id)] || ""} onChange={(event) => setSplits((current) => ({ ...current, [String(order.id)]: event.target.value }))} /></label>)}<p>Total {Object.values(splits).reduce((sum, value) => sum + (Number(value) || 0), 0)} / {selectedRow.quantity}</p></fieldset> : null}
                <label>Review note<input value={fix.note} onChange={(event) => setFix((current) => ({ ...current, note: event.target.value }))} placeholder="Why this override is correct" /></label>
                <div className="dispatch-actions"><button type="button" onClick={() => lineAction("override")} disabled={busyAction}>{selectedRow?.reportOnly || selectedRow?.syncMode !== "LIVE" || !data.configured.writesEnabled ? "Save and recheck override" : "OK, process with upload"}</button><button type="button" onClick={() => lineAction("evaluate")} disabled={busyAction}>Recheck rules</button>{selectedRow?.processingState === "READY_TO_POST" ? <button type="button" onClick={() => lineAction("post")} disabled={busyAction || selectedRow?.reportOnly || selectedRow?.syncMode !== "LIVE" || !data.configured.writesEnabled}>Post ready entry</button> : null}</div>
                <label>Reject reason<input value={fix.reason} onChange={(event) => setFix((current) => ({ ...current, reason: event.target.value }))} placeholder="Wrong source document or other reason" /></label>
                <div className="dispatch-actions"><button type="button" onClick={() => lineAction("reject")} disabled={busyAction || !fix.reason.trim()}>Reject source line</button></div>
              </div> : null}
              {["VERIFICATION_REQUIRED", "POSTING"].includes(selectedRow?.processingState) ? <div className="dispatch-actions"><button type="button" onClick={() => lineAction("verify")} disabled={busyAction}>Verify ERP outcome</button></div> : null}
              {selectedRow?.reportOnly ? <div className="dispatch-contract-note"><b>Report-only source</b><span>This row can be reviewed, but ERP posting is disabled for this sync.</span></div> : null}
            </div>
          </div> : <EmptyState title="Nothing matches this filter" copy="Change the search or state filter, or run another bridge sync." />}
        </section> : null}

        {activeView === "documents" ? <section className="dispatch-card dispatch-wide-card">
          <div className="dispatch-card-head"><div><p>TALLY SOURCE</p><h2>Recent documents</h2></div><span>{data.documents.length} recent</span></div>
          {data.documents.length ? <div className="dispatch-table">
            <div className="dispatch-table-head"><span>Voucher</span><span>Party</span><span>Date</span><span>Lines</span><span>ALTERID</span><span>State</span></div>
            {data.documents.map((document) => <div className="dispatch-table-row" key={document.id}>
              <span><b>{document.voucherNumber || "No number"}</b><small>{document.voucherTypeName || "Voucher"}</small></span>
              <span>{document.partyName || "—"}</span><span>{document.voucherDate || "—"}</span><span>{document.lineCount}</span><span>{document.alterId || "—"}</span>
              <span><em className={`dispatch-status ${stateTone(document.documentState)}`}>{stateLabel(document.documentState || "RECEIVED")}</em></span>
            </div>)}
          </div> : <EmptyState title="No Tally documents received" copy="Complete Bridge setup and run the first report-only sync from the Tally computer." />}
        </section> : null}

        {activeView === "activity" ? <section className="dispatch-card dispatch-wide-card">
          <div className="dispatch-card-head"><div><p>AUDIT TRAIL</p><h2>Bridge sync runs</h2></div><span>{data.runs.length} recent</span></div>
          {data.runs.length ? <div className="dispatch-activity-list">{data.runs.map((run) => <article key={run.id}>
            <i className={stateTone(run.status)} />
            <span><b>{run.status || "UNKNOWN"}</b><small>{run.syncId || "No sync ID"} · {dateTime(run.startedAt)}</small>{run.error ? <p>{run.error}</p> : null}</span>
            <dl><div><dt>Documents</dt><dd>{run.documentsRecorded ?? 0}</dd></div><div><dt>Lines</dt><dd>{run.linesRecorded ?? 0}</dd></div><div><dt>Max ALTERID</dt><dd>{run.maxAlterId ?? "—"}</dd></div></dl>
          </article>)}</div> : <EmptyState title="No sync activity yet" copy="Runs uploaded by the Windows bridge will be recorded here." />}
          <div className="dispatch-card-head"><div><p>LINE HISTORY</p><h2>Detailed processing log</h2></div><span>{data.auditRows.length} recent</span></div>
          <div className="dispatch-filterbar"><input value={auditSearch} onChange={(event) => setAuditSearch(event.target.value)} placeholder="Search log by voucher, client, result or transaction" aria-label="Search processing log" /></div>
          {filteredAudit.length ? <div className="dispatch-audit-list">{filteredAudit.map((entry) => <article key={entry.id}><time>{dateTime(entry.timestamp)}</time><b>{entry.docNo || "Voucher"} · {entry.lineItemRef || "Line"}</b><span className={`dispatch-status ${stateTone(entry.outcome)}`}>{stateLabel(entry.outcome)}</span><p>{entry.message || entry.ruleResult}{entry.transactionId ? ` · ERP txn ${entry.transactionId}` : ""}</p></article>)}</div> : <EmptyState title="No matching processing log" copy="Try a different search or run a Tally sync." />}
          <div className="dispatch-card-head"><div><p>REQUESTS</p><h2>Dashboard sync requests</h2></div></div>
          {data.commands.length ? <div className="dispatch-audit-list">{data.commands.map((command) => <article key={command.id}><time>{dateTime(command.requestedAt)}</time><b>{command.mode === "RECONCILIATION" ? "Full reconciliation" : "Incremental sync"}</b><span className={`dispatch-status ${stateTone(command.status)}`}>{stateLabel(command.status)}</span>{command.error ? <p>{command.error}</p> : null}</article>)}</div> : null}
        </section> : null}

        {activeView === "setup" ? <>
          <section className="dispatch-card dispatch-wide-card">
            <div className="dispatch-card-head"><div><p>WINDOWS CONNECTOR</p><h2>Connect the accounts computer</h2></div><span className={`dispatch-status ${setupReady ? "success" : "warning"}`}>{setupReady ? "SERVER READY" : "SETUP NEEDED"}</span></div>
            <div className="dispatch-port-guide">
              <div><small>1 · TALLY PRIME</small><b>127.0.0.1:9000</b><span>Tally XML HTTP service</span></div><i>→</i>
              <div><small>2 · LOCAL BRIDGE</small><b>127.0.0.1:8787</b><span>Control panel and token</span></div><i>→</i>
              <div><small>3 · HOSTED APP</small><b>This workspace</b><span>Secure review ledger</span></div>
            </div>
            <div className="dispatch-setup-steps">
              <div><b>1</b><span><strong>Enable Tally HTTP on port 9000</strong><small>Open the correct company in Tally Prime and confirm its local HTTP service is available.</small></span></div>
              <div><b>2</b><span><strong>Start the standalone bridge on the same Windows PC</strong><code>start-bridge.cmd</code></span></div>
              <div><b>3</b><span><strong>Open the local control panel</strong><code>http://127.0.0.1:8787</code></span></div>
              <div><b>4</b><span><strong>Pair it with the hosted app</strong><small>Copy the generated token into <code>TALLY_BRIDGE_TOKEN</code> and set <code>TALLY_COMPANY_NAME</code> exactly.</small></span></div>
              <div><b>5</b><span><strong>Test Tally, then run Sync now</strong><small>Use the button in the local port 8787 control panel. Keep report-only mode enabled during cutover.</small></span></div>
              <div><b>6</b><span><strong>Install Windows auto-start once</strong><code>install-autostart.cmd</code><small>The bridge will start after Windows login and sync at the interval selected in its local panel.</small></span></div>
            </div>
          </section>

          <div className="dispatch-two-column dispatch-setup-grid">
            <section className="dispatch-card">
              <div className="dispatch-card-head"><div><p>SERVER</p><h2>Readiness</h2></div></div>
              <div className="dispatch-readiness">
                <div><i className={data.configured.enabled ? "ok" : ""}/><span><b>Dispatch mode</b><small>{data.configured.enabled ? "Enabled" : "Set DISPATCH_ENABLED=true"}</small></span></div>
                <div><i className={data.configured.token ? "ok" : ""}/><span><b>Bridge token</b><small>{data.configured.token ? "Configured securely" : "Add the token generated on the Tally PC"}</small></span></div>
                <div><i className={data.configured.company ? "ok" : ""}/><span><b>Tally company</b><small>{data.configured.companyName || "Set TALLY_COMPANY_NAME exactly"}</small></span></div>
                <div><i className={connection ? "ok" : ""}/><span><b>Durable watermark</b><small>{connection ? `ALTERID ${connection.watermark || 0}` : "Created after the first successful batch"}</small></span></div>
              </div>
            </section>
            <section className="dispatch-card dispatch-cutover">
              <div className="dispatch-card-head"><div><p>SAFE CUTOVER</p><h2>Before enabling ERP writes</h2></div></div>
              <ul><li>Confirm company identity and voucher types.</li><li>Validate cancelled and altered vouchers.</li><li>Compare a full day against the old dispatch register.</li><li>Confirm ERP lookup, duplicate-check, write and verification contracts.</li><li>Only then disable report-only mode.</li></ul>
            </section>
          </div>
        </> : null}
      </div>
    </main>
  </div>;
}
