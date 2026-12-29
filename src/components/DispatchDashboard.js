"use client";

import Image from "next/image";
import DispatchForceClose from "@/components/DispatchForceClose";
import DispatchPreviousYearJob from "@/components/DispatchPreviousYearJob";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, usePathname, useSearchParams } from "next/navigation";
import { dispatchViewPaths, dispatchViewForPath, dispatchStatusUrl } from "@/lib/dispatch-navigation.mjs";
import DispatchManualSummary from "@/components/DispatchManualSummary";
import DispatchErpSaveDialog from "@/components/DispatchErpSaveDialog";
import DispatchSaveOutcomeDialog from "@/components/DispatchSaveOutcomeDialog";
import DispatchLoading from "@/components/DispatchLoading";
import DispatchReviewSummary from "@/components/DispatchReviewSummary";
import DispatchInvoiceOperations from "@/components/DispatchInvoiceOperations";
import DispatchRegisterAnalytics from "@/components/DispatchRegisterAnalytics";
import DispatchSource from "@/components/DispatchSource";
import DispatchMcpConnections from "@/components/DispatchMcpConnections";
import DispatchPartyFilter from "@/components/DispatchPartyFilter";
import DispatchEntryDownloads from "@/components/DispatchEntryDownloads";
import { defaultDispatchFinancialYear, dispatchFinancialYears } from '@/lib/dispatch-financial-year.mjs';
import DispatchPipeline from "@/components/DispatchPipeline";
import DispatchErpPreview from "@/components/DispatchErpPreview";
import DispatchReferenceUsage from "@/components/DispatchReferenceUsage";
import DispatchFetchHistory from "@/components/DispatchFetchHistory";
import DispatchAutomaticPosted from "@/components/DispatchAutomaticPosted";
import DispatchSyncHistory from "@/components/DispatchSyncHistory";
import DispatchMonthlySummary from "@/components/DispatchMonthlySummary";
import { needsDispatchReview } from "@/lib/dispatch-pipeline.mjs";
import { compareDispatchEntries, dispatchEntryGroups, dispatchItemTitle, dispatchJobMatches, dispatchJobs, dispatchPendingReason, dispatchStateMatches, dispatchTextMatches } from "@/lib/dispatch-entry-list.mjs";
import DispatchAmendment from "@/components/DispatchAmendment";
import DispatchEntryEditor from "@/components/DispatchEntryEditor";
import SidebarIcon from "@/components/SidebarIcon";

import { requestJson } from "@/lib/client-request.mjs";
import { dispatchMissingJob } from '@/lib/dispatch-missing-job.mjs';
import { dispatchHoldReason } from '@/lib/dispatch-hold-reason.mjs';
import { dispatchReviewFields } from '@/lib/dispatch-review.mjs';
import { dispatchActionResult } from '@/lib/dispatch-action-result.mjs';
import { dispatchOrderOptions } from '@/lib/dispatch-order-options.mjs';
import { dispatchHasMismatch, dispatchOrderLookupMessage } from '@/lib/dispatch-save-feedback.mjs';
import { dispatchUserMessage } from '@/lib/dispatch-user-message.mjs';
import { dispatchBuyerConfirmationOption } from '@/lib/dispatch-buyer-confirmation.mjs';
import { dispatchDocumentIdentity } from '@/lib/dispatch-document-identity.mjs';
import { dispatchAuditActorLabel } from '@/lib/dispatch-payload-contract.mjs';

function HoldReasonLabel({ row }) {
  const hold = dispatchHoldReason(row);
  return hold.label ? <small className="dispatch-row-action">{hold.label}{hold.missingFields.length ? `: ${hold.missingFields.join(', ')}` : ''}</small> : null;
}

function displayedChallan(row) {
  return row?.challanNo || (row?.processingState === 'ALREADY_RECORDED' ? row.existingDispatch?.challanNo : '') || '';
}

function missingJobSuggestion(row) {
  return row.suggestedMatch?.jobCardNo ? `JC ${row.suggestedMatch.jobCardNo}` : '';
}

const empty = {
  configured: {},
  stats: { documents: 0, lines: 0, review: 0, technical: 0, autoPostedToday: 0, posted: 0, states: {} },
  connections: [],
  lastRun: null,
  runs: [],
  documents: [],
  reviewRows: [],
  entryRows: [],
  auditRows: [],
  commands: [],
};

const views = [
  { id: "daily", label: "Daily dashboard", icon: "home" },
  { id: "entries", label: "Entries", icon: "document" },
  { id: "monthly-summary", label: "Monthly summary", icon: "document" },
  { id: "automatic-posted", label: "Automatically posted", icon: "activity" },
  { id: "gaps", label: "Sequential gaps", icon: "document" },
  { id: "runs", label: "Run history", icon: "activity" },
  { id: "activity", label: "Entry log", icon: "activity" },
  { id: "setup", label: "Connection settings", icon: "settings" },
  { id: "fetch-history", label: "Data fetch history", icon: "activity" },
  { id: "mcp-connectors", label: "MCP connections", icon: "settings" },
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
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
}

function stateLabel(value) {
  return String(value || "UNPROCESSED").replaceAll("_", " ");
}

function stateTone(value) {
  if (["POSTED", "ALREADY_RECORDED", "FORCE_CLOSED", "COMPLETED"].includes(value)) return "success";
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

function ErpSaveDialog({ result, onClose }) {
  const dialog = useRef(null);
  useEffect(() => {
    if (result) dialog.current?.showModal();
    else dialog.current?.close();
  }, [result]);
  return <dialog ref={dialog} className="dispatch-save-dialog" aria-labelledby="dispatch-save-title" onCancel={onClose}>
    <h2 id="dispatch-save-title">{result?.title}</h2>
    <p>{result?.voucher}</p>
    <ul>{result?.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>
    <button type="button" autoFocus onClick={onClose}>OK</button>
  </dialog>;
}

export default function DispatchDashboard({ user, admin = false }) {
  const router = useRouter();
  const activeView = dispatchViewForPath(usePathname());
  const missingJobView = activeView === 'missing-job';
  const searchParams = useSearchParams();
  const missingJobOnly = activeView === 'entries' && searchParams.get('missingJob') === '1';
  const [auditPage, setAuditPage] = useState(1);
  const [auditSearch, setAuditSearch] = useState("");
  const statusUrl = dispatchStatusUrl(activeView, { page: auditPage, search: auditSearch });
  const selfLoadingView = ['daily', 'gaps', 'entries', 'monthly-summary', 'missing-job', 'missing-entries', 'automatic-posted', 'fetch-history', 'mcp-connectors'].includes(activeView);
  const [menuSearch, setMenuSearch] = useState("");
  const [data, setData] = useState(empty);
  const [loading, setLoading] = useState(true);
  const [dataLoaded, setDataLoaded] = useState(false);
  const [loadedStatusUrl, setLoadedStatusUrl] = useState(statusUrl);
  const statusRequest = useRef(null);
  useEffect(() => () => {
    if (statusRequest.current) statusRequest.current.active = false;
    statusRequest.current = null;
  }, []);
  const statusReady = dataLoaded && loadedStatusUrl === statusUrl;
  const [reportRevision, setReportRevision] = useState(0);
  const [entryLoading, setEntryLoading] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [clientSearch, setClientSearch] = useState("");
  const [selectedParties, setSelectedParties] = useState([]);
  const [allPartiesSelected, setAllPartiesSelected] = useState(false);
  const [analyticsResult, setAnalyticsResult] = useState(null);
  const [analyticsError, setAnalyticsError] = useState("");
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [dateSort, setDateSort] = useState("desc");
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncMessage, setSyncMessage] = useState("");
  const [stateFilter, setStateFilter] = useState("ALL");
  const [showSuccessful, setShowSuccessful] = useState(false);
  const [holdFilter, setHoldFilter] = useState('ALL');
  const [selectedLineId, setSelectedLineId] = useState("");
  const [busyAction, setBusyAction] = useState(false);
  const lineActionPending = useRef(false);
  const [lineFeedback, setLineFeedback] = useState(null);
  const [erpSaveResult, setErpSaveResult] = useState(null);
  const [erpSaveOutcome, setErpSaveOutcome] = useState(null);
  const [manualSummary, setManualSummary] = useState(null);
  const [saveNotification, setSaveNotification] = useState(null);
  useEffect(() => {
    if (!saveNotification) return;
    const timer = setTimeout(() => setSaveNotification(null), 3000);
    return () => clearTimeout(timer);
  }, [saveNotification]);
  const savedReviewDraft = useRef(null);
  const [fix, setFix] = useState({ challanNo: "", jobCardNo: "", orderId: "", confirmQuantityException: false, note: "", reason: "" });
  const [jobLookup, setJobLookup] = useState(null);
  const [jobLookupRequest, setJobLookupRequest] = useState(null);
  const [splits, setSplits] = useState({});
  const showAllCorrections = true;
  const [actionMessage, setActionMessage] = useState("");
  const [resultNotice, setResultNotice] = useState(null);
  const resultDialog = useRef(null);
  useEffect(() => {
    const dialog = resultDialog.current;
    if ((!resultNotice && !actionMessage) || !dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, [resultNotice, actionMessage]);
  const [focusedRow, setFocusedRow] = useState(null);
  const [logSourceId, setLogSourceId] = useState("");
  const [jobSearch, setJobSearch] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [financialYear, setFinancialYear] = useState(defaultDispatchFinancialYear);
  const [groupBy, setGroupBy] = useState("voucher");
  const [entryPage, setEntryPage] = useState(1);
  const [entryResult, setEntryResult] = useState(null);
  const [entryError, setEntryError] = useState("");
  const [autoReview, setAutoReview] = useState("");
  const [busyMessage, setBusyMessage] = useState("");
  const setActiveView = view => { if (dispatchViewPaths[view]) { setEntryPage(1); setSelectedLineId(''); setFocusedRow(null); window.history.pushState(null, '', dispatchViewPaths[view]); } };
  const entryParams = new URLSearchParams({ view: 'entries', search, client: clientSearch, job: jobSearch, from: fromDate, to: toDate, state: stateFilter, hold: holdFilter, direction: dateSort, page: String(entryPage) });
  entryParams.set('fy', financialYear);
  if (!missingJobView) entryParams.set('showSuccessful', showSuccessful ? '1' : '0');
  if (missingJobView || missingJobOnly) entryParams.set('missingJob', '1');
  if (!allPartiesSelected) selectedParties.forEach(party => entryParams.append("party", party));
  const entryQuery = entryParams.toString();
  const analyticsParams = new URLSearchParams(entryParams);
  analyticsParams.delete("page"); analyticsParams.delete("direction");
  const analyticsQuery = analyticsParams.toString();
  const currentAnalytics = analyticsResult?.query === analyticsQuery ? analyticsResult : null;
  // A status refresh must not replace a loaded register with the short recent
  // snapshot while the same query is being fetched again.
  const currentEntries = entryResult?.query === entryQuery ? entryResult : null;
  const changeEntryFilter = (setter, value) => { setter(value); setEntryPage(1); setSelectedLineId(''); setFocusedRow(null); };
  const changeFinancialYear = value => {
    setFinancialYear(value); setFromDate(''); setToDate(''); setStateFilter('PENDING'); setShowSuccessful(false);
    setEntryPage(1); setSelectedLineId(''); setFocusedRow(null);
  };
  const clearEntryFilters = () => { if (missingJobOnly) window.history.replaceState(null, '', dispatchViewPaths.entries); setFinancialYear(defaultDispatchFinancialYear); setSearch(''); setClientSearch(''); setSelectedParties([]); setAllPartiesSelected(false); setJobSearch(''); setFromDate(''); setToDate(''); setStateFilter('ALL'); setShowSuccessful(false); setHoldFilter('ALL'); setDateSort('desc'); setGroupBy('voucher'); setEntryPage(1); setSelectedLineId(''); setFocusedRow(null); };

  useEffect(() => {
    if (!['entries', 'missing-job'].includes(activeView)) return;
    // Retire this view's result without aborting the browser transport. The
    // request helper still enforces the connection/body deadline. Aborting an
    // obsolete fetch here was surfacing AbortError in the development runtime.
    let active = true;
    const timer = setTimeout(async () => {
      setEntryError(''); setEntryLoading(true);
      try {
        const body = await requestJson(`/api/dispatch/entries?${entryQuery}`);
        if (active) {
          setEntryResult({ ...body, query: entryQuery, revision: data });
          // Background processing can shrink the final page while it is open.
          setEntryPage(current => Math.min(current, body.page));
        }
      } catch (error) {
        if (active) setEntryError(error.message || 'Could not load dispatch entries.');
      } finally {
        if (active) setEntryLoading(false);
      }
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [activeView, entryQuery, data]);

  useEffect(() => {
    if (activeView !== 'entries') return;
    let active = true;
    const timer = setTimeout(async () => {
      setAnalyticsError(''); setAnalyticsLoading(true);
      try {
        const body = await requestJson(`/api/dispatch/analytics?${analyticsQuery}`);
        if (active) setAnalyticsResult({ ...body, query: analyticsQuery });
      } catch (error) {
        if (active) setAnalyticsError(error.message || 'Could not load dispatch analytics.');
      } finally { if (active) setAnalyticsLoading(false); }
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [activeView, analyticsQuery, data]);

  const loadStatus = useCallback(async ({ quiet = false, isActive = () => true } = {}) => {
    if (!isActive()) return;
    if (statusRequest.current) statusRequest.current.active = false;
    const request = { active: true };
    statusRequest.current = request;
    setReportRevision(value => value + 1);
    if (!quiet) setLoading(true);
    setError("");
    try {
      const body = await requestJson(statusUrl);
      if (!request.active || !isActive()) return;
      const nextData = { ...empty, ...body, stats: { ...empty.stats, ...body.stats } };
      setData(nextData); setDataLoaded(true); setLoadedStatusUrl(statusUrl);
      return nextData;
    } catch (requestError) {
      if (!request.active || !isActive()) return;
      if (requestError.status === 401) { window.location.replace("/"); return; }
      setError(requestError instanceof Error ? requestError.message : "Dispatch status could not be loaded.");
    } finally {
      if (statusRequest.current === request) setLoading(false);
    }
  }, [statusUrl]);

  useEffect(() => {
    if (!['entries', 'missing-job'].includes(activeView) || busyAction) return;
    let active = true;
    let timer;
    let idleDelay = 30000;
    async function checkQueue() {
      if (!active) return;
      if (typeof document !== 'undefined' && document.hidden) {
        timer = setTimeout(checkQueue, 60000);
        return;
      }
      setAutoReview(current => current || 'Checking pending entries in the background.');
      try {
        const query = selectedLineId ? `?exclude=${encodeURIComponent(selectedLineId)}` : '';
        const result = await requestJson(`/api/dispatch/review${query}`, { method: 'POST', isActive: () => active });
        if (!active) return;
        // Keep the current list, source panel and typed corrections steady
        // while a reviewer is working. Other rows are still checked by ERP.
        if (result.results.length && !selectedLineId) await loadStatus({ quiet: true, isActive: () => active });
        if (!active) return;
        setAutoReview(result.results.length ? 'Background ERP checks are running. You can continue reviewing this entry.' : 'Background checks are up to date. New entries will be checked automatically.');
        // Drain active work promptly, then back off when the queue is empty.
        idleDelay = result.results.length ? 30000 : Math.min(idleDelay * 2, 120000);
        timer = setTimeout(checkQueue, result.results.length === 5 ? 2000 : idleDelay);
      } catch (error) {
        if (!active) return;
        setAutoReview(`Automatic checking paused: ${error.message}. You can use Save & recheck on an entry.`);
        idleDelay = Math.min(idleDelay * 2, 120000);
        timer = setTimeout(checkQueue, idleDelay);
      }
    }
    timer = setTimeout(checkQueue, 1000);
    return () => { active = false; clearTimeout(timer); };
  }, [activeView, selectedLineId, busyAction, loadStatus]);

  useEffect(() => {
    if (statusRequest.current) statusRequest.current.active = false;
    const request = { active: true };
    statusRequest.current = request;
    Promise.resolve().then(() => {
      if (!request.active) return;
      setLoading(true); setError('');
      return requestJson(statusUrl);
    })
      .then((body) => {
        if (request.active && body) { setData({ ...empty, ...body, stats: { ...empty.stats, ...body.stats } }); setDataLoaded(true); setLoadedStatusUrl(statusUrl); }
      })
      .catch((requestError) => {
        if (!request.active) return;
        if (requestError.status === 401) { window.location.replace("/"); return; }
        setError(requestError instanceof Error ? requestError.message : "Dispatch status could not be loaded.");
      })
      .finally(() => {
        if (request.active && statusRequest.current === request) setLoading(false);
      });
    return () => { request.active = false; if (statusRequest.current === request) statusRequest.current = null; };
  }, [statusUrl]);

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
    const rows = currentEntries?.rows || data.entryRows;
    const candidates = focusedRow ? rows.some(row => row.id === focusedRow.id) ? rows.map(row => row.id === focusedRow.id ? focusedRow : row) : [focusedRow, ...rows] : rows;
    return candidates.filter((row) => {
      const year = dispatchFinancialYears.find(year => year.value === financialYear);
      if (row.voucherDate && (row.voucherDate < year.from || row.voucherDate > year.to)) return false;
      if (financialYear === '2025-26' && !row.voucherDate) return false;
      if (!missingJobView && showSuccessful !== ['POSTED', 'ALREADY_RECORDED', 'FORCE_CLOSED'].includes(row.processingState)) return false;
      if ((missingJobView || missingJobOnly) && (row.quantityRole === 'charge_only' || !dispatchMissingJob(row))) return false;
      if ((missingJobView || missingJobOnly) && stateFilter === 'ALL' && !dispatchStateMatches(row, 'PENDING')) return false;
      if (holdFilter !== 'ALL' && dispatchHoldReason(row).category !== holdFilter) return false;
      // A freshly evaluated selected row can have changed status since the
      // server page was loaded. Keep the active status filter authoritative.
      // Other filters may match source fields omitted by the list projection.
      if (currentEntries) return dispatchStateMatches(row, stateFilter);
      if (!allPartiesSelected && selectedParties.length && !selectedParties.includes(row.partyName)) return false;
      if (!dispatchStateMatches(row, stateFilter)) return false;
      if (!dispatchJobMatches(row, jobSearch)) return false;
      if (fromDate && String(row.voucherDate || '') < fromDate) return false;
      if (toDate && String(row.voucherDate || '') > toDate) return false;
      if (clientSearch.trim() && !String(row.partyName || "").toLowerCase().includes(clientSearch.trim().toLowerCase())) return false;
      return dispatchTextMatches(row, search);
    }).sort((left, right) => compareDispatchEntries(left, right, { direction: dateSort, group: groupBy }));
  }, [data.entryRows, missingJobView, missingJobOnly, financialYear, showSuccessful, search, clientSearch, selectedParties, allPartiesSelected, stateFilter, holdFilter, dateSort, focusedRow, currentEntries, jobSearch, fromDate, toDate, groupBy]);
  const entryGroups = dispatchEntryGroups(filteredRows, groupBy);
  const changeEntryPage = page => {
    if (!currentEntries || entryLoading || busyAction) return;
    setEntryPage(Math.max(1, Math.min(currentEntries.pages, page)));
    setSelectedLineId(''); setFocusedRow(null);
  };
  const entryPagination = <nav className="dispatch-queue-pagination" aria-label="Entry pages" aria-busy={entryLoading}>
    <div className="dispatch-queue-count" aria-live="polite">{currentEntries ? <><strong>{filteredRows.length} entries on this page</strong><span>{currentEntries.total.toLocaleString('en-IN')} entries in total · current filters</span></> : <span>{entryError ? 'Page count unavailable' : `Loading page ${entryPage}…`}</span>}</div>
    <div className="dispatch-queue-page-controls"><button type="button" aria-label="Previous page" disabled={!currentEntries || entryPage <= 1 || entryLoading || busyAction} onClick={() => changeEntryPage(entryPage - 1)}>Previous page</button><span>{currentEntries ? <>Page <b>{currentEntries.page}</b> of <b>{currentEntries.pages}</b></> : 'Loading…'}</span><button type="button" aria-label="Next page" disabled={!currentEntries || entryPage >= currentEntries.pages || entryLoading || busyAction} onClick={() => changeEntryPage(entryPage + 1)}>Next page</button></div>
  </nav>;


  const filteredAudit = data.auditRows;

  const requestSync = async (mode) => {
    const bridgeId = data.connections[0]?.bridgeId;
    if (!bridgeId || syncBusy) return;
    setSyncBusy(true);
    setSyncMessage("");
    setError("");
    try {
      await requestJson("/api/dispatch/sync-request", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode, bridgeId }) });
      setSyncMessage(mode === "BACKFILL" ? "April backfill queued. Current-data sync continues independently." : mode === "RECONCILIATION" ? "Full report-only reconciliation queued on the Tally bridge." : "Sync requested. The Tally bridge will pick it up shortly.");
      await loadStatus({ quiet: true });
    } catch (requestError) { setError(requestError.message); }
    finally { setSyncBusy(false); }
  };

  const selectedRow = filteredRows.find((row) => row.id === selectedLineId) || null;
  const lookupDate = selectedRow?.voucherDate;
  const lookupParty = selectedRow?.partyName;
  const lookupItemCode = selectedRow?.description?.match(/item\s*code\s*[:#\s-]*([A-Za-z0-9._/-]+)/i)?.[1] || '';
  const lookupItemName = selectedRow?.itemName || '';
  const lookupDescription = selectedRow?.description || '';
  useEffect(() => {
    if (!selectedLineId) return;
    const jobNo = fix.jobCardNo.trim(), serialNumber = (fix.serialReference || '').trim();
    const scope = { lineId: selectedLineId, voucherDate: lookupDate, partyName: lookupParty };
    const valid = /^\d{1,10}$/.test(jobNo) && (!serialNumber || /^\d{1,10}$/.test(serialNumber));
    let active = true;
    const timer = setTimeout(async () => {
      if (!valid) {
        setJobLookup({ ...scope, jobCardNo: jobNo, serialNumber, cards: [], orders: [], error: 'Enter numeric JC and S.No references.' });
        return;
      }
      setJobLookup({ ...scope, jobCardNo: jobNo, serialNumber, loading: true, cards: [], orders: [] });
      const params = new URLSearchParams({ jobNo });
      if (serialNumber) { params.set('serialNumber', serialNumber); params.set('date', lookupDate || ''); params.set('partyName', lookupParty || ''); }
      if (serialNumber && lookupItemCode) params.set('itemCode', lookupItemCode);
      if (serialNumber && lookupItemName) params.set('itemName', lookupItemName);
      if (serialNumber && lookupDescription) params.set('description', lookupDescription.slice(0, 2000));
      if (serialNumber && fix.previousYearEntryId) params.set('previousYearEntryId', String(fix.previousYearEntryId));
      try {
        const body = await requestJson(`/api/dispatch/job-lookup?${params}`);
        if (!active) return;
        setJobLookup({ ...body, ...scope, jobCardNo: jobNo, serialNumber });
        if (serialNumber) setFix(current => {
          if (current.jobCardNo.trim() !== jobNo || (current.serialReference || '').trim() !== serialNumber) return current;
          const orderId = body.status === 'matched' ? String(body.matchedOrderId)
            : body.orders.some(order => String(order.id) === String(current.orderId)) ? current.orderId : '';
          return orderId === current.orderId ? current : { ...current, orderId };
        });
      } catch (error) {
        if (active) setJobLookup({ ...scope, jobCardNo: jobNo, serialNumber, cards: [], orders: [], error: error.message });
      }
    }, jobLookupRequest?.immediate ? 0 : 400);
    return () => { active = false; clearTimeout(timer); };
  }, [selectedLineId, fix.jobCardNo, fix.serialReference, fix.previousYearEntryId, lookupDate, lookupParty, lookupItemCode, lookupItemName, lookupDescription, jobLookupRequest]);
  const reviewFields = selectedRow ? dispatchReviewFields(selectedRow) : {};
  const orderOptions = dispatchOrderOptions(selectedRow, fix, jobLookup);
  const chooseRow = (row) => {
    setSelectedLineId(row.id);
    const nextFix = { quantity: String(row.overrides?.values?.quantity ?? row.quantity ?? ""), challanNo: row.overrides?.values?.challanNo || displayedChallan(row), jobCardNo: String(row.overrides?.values?.jobCardNo || row.jobReference || row.automaticMatch?.jobCardNo || row.suggestedMatch?.jobCardNo || ""), orderId: String(row.overrides?.values?.orderId ?? row.suggestedMatch?.orderId ?? ""), confirmQuantityException: false, confirmSourceReview: false, note: row.overrides?.note || "", reason: "", serialReference: row.overrides?.values?.serialReference ?? (row.serialReference || (!row.automaticMatch && row.suggestedMatch?.serialReference) || ""), linkedDnNos: row.overrides?.values?.linkedDnNos ?? row.linkedDnNos ?? "" };
    nextFix.previousYearEntryId = row.overrides?.previousYearJob?.entryId || null;
    setFix(nextFix);
    setJobLookup(null);
    setJobLookupRequest(null);
    const nextSplits = Object.fromEntries((row.overrides?.quantitySplits || []).map((item) => [String(item.orderId), String(item.quantity)]));
    setSplits(nextSplits);
    savedReviewDraft.current = JSON.stringify({ fix: nextFix, splits: nextSplits });
  };

  const openReview = async (id, { keepView = false, includeCompleted = false } = {}) => {
    if (!keepView) { setActiveView("entries"); clearEntryFilters(); setStateFilter(includeCompleted ? "ALL" : "PENDING"); }
    setSelectedLineId(""); setFocusedRow(null);
    if (!id) return;
    const known = [...filteredRows, ...data.reviewRows, ...data.entryRows].find(row => row.id === id);
    if (known) {
      if (includeCompleted) setShowSuccessful(['POSTED', 'ALREADY_RECORDED', 'FORCE_CLOSED'].includes(known.processingState));
      setFocusedRow(known); chooseRow(known);
    }
    // Request suggestions for an unprocessed/missing-reference row only when
    // it is opened. Evaluation checks duplicates and never posts to the ERP.
    const suggest = known && (!known.challanNo || (!known.suggestedMatch && (!known.jobReference || !known.serialReference)))
      && ['UNPROCESSED', 'REVIEW_REQUIRED', 'ERROR'].includes(known.processingState);
    if (known && !suggest) return;
    setBusyAction(true); setBusyMessage('Checking existing dispatch, job and order details in ERP…'); setError("");
    try {
      if (suggest) await requestJson(`/api/dispatch/lines/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'evaluate' }) });
      let body = await requestJson(`/api/dispatch/lines/${id}`);
      if (!known && (!body.challanNo || (!body.suggestedMatch && (!body.jobReference || !body.serialReference)))
        && ['UNPROCESSED', 'REVIEW_REQUIRED', 'ERROR'].includes(body.processingState)) {
        await requestJson(`/api/dispatch/lines/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'evaluate' }) });
        body = await requestJson(`/api/dispatch/lines/${id}`);
      }
      setData(current => ({ ...current,
        reviewRows: needsDispatchReview(body) ? [...current.reviewRows.filter(row => row.id !== body.id), body] : current.reviewRows.filter(row => row.id !== body.id),
        entryRows: current.entryRows.map(row => row.id === body.id ? body : row),
      }));
      if (includeCompleted) setShowSuccessful(['POSTED', 'ALREADY_RECORDED', 'FORCE_CLOSED'].includes(body.processingState));
      setFocusedRow(includeCompleted || needsDispatchReview(body) ? body : null); chooseRow(body);
    } catch (error) { setError(error.message); }
    finally { setBusyAction(false); }
  };

  const skipNext = () => {
    setResultNotice(null);
    const index = filteredRows.findIndex(row => row.id === selectedLineId);
    const next = filteredRows[(index + 1) % filteredRows.length];
    if (next && next.id !== selectedLineId) chooseRow(next);
    setActionMessage("Skipped for now. This entry remains in Entries for review.");
  };

  const searchJob = (value, immediate = false) => {
    const jobNo = value.trim();
    const valid = /^\d{1,10}$/.test(jobNo);
    setJobLookup({ jobCardNo: jobNo, loading: valid, cards: [], orders: [], error: jobNo && !valid ? 'Enter a numeric job card number.' : '' });
    setJobLookupRequest(valid ? { jobNo, immediate } : null);
    setFix(current => ({ ...current, jobCardNo: value, orderId: '' }));
    setSplits({});
  };

  const lookupJob = () => searchJob(fix.jobCardNo, true);

  const openTypoEditor = () => {
    if (!selectedRow || busyAction) return;
    setErpSaveOutcome(null);
    const reasons = jobLookup?.status === 'serial_mismatch' ? [dispatchOrderLookupMessage(jobLookup)]
      : (selectedRow.flags || []).filter(flag => flag.severity !== 'visibility').map(flag => dispatchUserMessage(flag.reason)).filter(Boolean);
    setErpSaveResult({ title: 'Correct Tally details', row: selectedRow, voucher: selectedRow.voucherNumber, canEdit: true,
      issues: reasons.length ? reasons : ['Correct the typo below, then save details and recheck against ERP.'] });
  };

  const forceCloseReview = async comment => {
    if (!selectedRow || busyAction || lineActionPending.current) return;
    lineActionPending.current = true;
    setBusyAction(true); setBusyMessage('Saving closure remarks…'); setError(''); setLineFeedback(null);
    try {
      const result = await requestJson(`/api/dispatch/lines/${selectedRow.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'force_close', version: Number(selectedRow.version || 0), comment }) });
      const latest = { ...selectedRow, processingState: result.state, version: result.version, forceClosure: result.forceClosure, postingStatus: result.postingStatus };
      if (missingJobView) setActiveView('entries');
      setShowSuccessful(true); setStateFilter('ALL'); setHoldFilter('ALL'); setEntryPage(1);
      setFocusedRow(latest); chooseRow(latest);
      setActionMessage('Entry force closed with remarks. Moved from Pending to Posted.');
      await loadStatus({ quiet: true });
    } catch (error) {
      setLineFeedback({ id: selectedRow.id, error: error.message || 'Could not close this entry.' });
    } finally { lineActionPending.current = false; setBusyAction(false); }
  };

  const showErpSaveResult = result => {
    setErpSaveResult(result);
    setErpSaveOutcome(result.success ? null : result);
  };

  const checkAgainstNewRule = async () => {
    if (!selectedRow || busyAction || lineActionPending.current) return;
    const { id, partyName } = selectedRow;
    lineActionPending.current = true;
    setBusyAction(true); setError(''); setActionMessage(''); setResultNotice(null);
    const totals = { checked: 0, posted: 0, recorded: 0, pending: 0, errors: 0, skipped: 0, aliasesUnavailable: 0, reportOnly: 0 };
    const blockers = new Map();
    let cursor = { phase: 'deliveries' };
    try {
      for (;;) {
        setBusyMessage(`Checking latest saved MCP rules for ${partyName}: ${totals.checked} items checked. ${cursor.phase === 'invoices' ? 'Checking invoices after deliveries' : 'Checking delivery notes first'}…`);
        const batch = await requestJson('/api/dispatch/recheck-rules', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, ...cursor }),
        });
        for (const result of batch.results) {
          totals.checked++;
          if (result.aliasesUnavailable) totals.aliasesUnavailable++;
          if (result.reportOnly) totals.reportOnly++;
          for (const reason of result.blockers || []) blockers.set(reason, (blockers.get(reason) || 0) + 1);
          if (result.skipped) totals.skipped++;
          else if (result.state === 'POSTED') totals.posted++;
          else if (result.state === 'ALREADY_RECORDED') totals.recorded++;
          else if (result.state === 'ERROR') totals.errors++;
          else totals.pending++;
        }
        if (batch.done) break;
        cursor = { after: batch.after, through: batch.through, phase: batch.phase };
      }
      const reasons = [...blockers].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([reason, count]) => `${count} items: ${reason}`).join(' ');
      setResultNotice({ title: 'Client rule check finished', tone: totals.pending || totals.errors || totals.skipped || totals.aliasesUnavailable ? 'warning' : 'success',
        message: `${partyName}: ${totals.checked} pending items checked. ${totals.posted} posted, ${totals.recorded} already recorded, ${totals.pending} still pending, ${totals.errors} errors, ${totals.skipped} requiring source or existing-write review.`,
        issues: [
          ...(totals.aliasesUnavailable ? [`Client aliases could not be verified for ${totals.aliasesUnavailable} items. Check ERP_DISPATCH_API_KEY and the aliases API connection.`] : []),
          ...(totals.reportOnly ? [`${totals.reportOnly} items have report-only or historical posting restrictions.`] : []),
          ...(reasons ? [`Main blockers: ${reasons}`] : []),
          'Current executable MCP rules were used. Guidance-only instructions require assistant review.',
        ],
      });
    } catch (error) {
      setActionMessage(`${partyName}: checking stopped after ${totals.checked} confirmed results (${totals.posted} posted). ${error.message} Refresh to check the latest item statuses before retrying.`);
    } finally {
      try {
        const [latest, status] = await Promise.allSettled([
          requestJson(`/api/dispatch/lines/${id}`), loadStatus({ quiet: true }),
        ]);
        if (latest.status === 'fulfilled') setFocusedRow(current => current?.id === id ? latest.value : current);
        if (latest.status === 'rejected' || status.status === 'rejected')
          setActionMessage(current => `${current ? `${current} ` : ''}The latest screen status could not be refreshed. Refresh before starting another rule check.`);
      }
      finally { lineActionPending.current = false; setBusyAction(false); setBusyMessage(''); }
    }
  };

  const lineAction = async (action, { fromDialog = false, sameCustomer, manualApproval = false, confirmedManual } = {}) => {
    if (!selectedRow || busyAction || lineActionPending.current) return;
    lineActionPending.current = true;
    setLineFeedback(null); setActionMessage(''); setResultNotice(null);
    setBusyAction(true);
    setBusyMessage(action === 'save_to_erp' ? confirmedManual ? 'Saving the confirmed entry and verifying ERP quantities…' : 'Checking existing ERP entries and preparing the quantity summary…' : action === 'evaluate' ? 'Rechecking Tally data against live ERP…' : 'Saving your review and verifying the result…');
    setError("");
    let saveRequested = false;
    let savingCorrections = false;
    let verifiedSave = false;
    try {
      const draftChanged = savedReviewDraft.current && savedReviewDraft.current !== JSON.stringify({ fix, splits });
      const values = manualApproval ? {
        quantity: fix.quantity ?? selectedRow.quantity ?? null,
        challanNo: fix.challanNo ?? selectedRow.challanNo ?? '',
        jobCardNo: fix.jobCardNo ?? selectedRow.jobReference ?? '',
        orderId: fix.orderId || null,
        serialReference: fix.serialReference ?? selectedRow.serialReference ?? '',
        linkedDnNos: fix.linkedDnNos ?? selectedRow.linkedDnNos ?? '',
      } : {};
      if (!manualApproval) {
        if (fix.quantity !== undefined && Number(fix.quantity) !== Number(selectedRow.overrides?.values?.quantity ?? selectedRow.quantity)) {
          const quantity = Number(fix.quantity);
          if (!Number.isFinite(quantity) || quantity <= 0) throw new Error("Enter a physical dispatch quantity greater than zero.");
          values.quantity = quantity;
        }
        if (fix.challanNo.trim() && fix.challanNo.trim() !== (selectedRow.challanNo || "")) values.challanNo = fix.challanNo.trim();
        if ((action !== "save_to_erp" || draftChanged) && fix.jobCardNo.trim() && fix.jobCardNo.trim() !== String(selectedRow.overrides?.values?.jobCardNo || selectedRow.jobReference || selectedRow.automaticMatch?.jobCardNo || "")) {
          // Saving verifies corrections against live ERP on the server. The
          // background preview must not require a separate Check ERP click.
          if (!/^\d{1,10}$/.test(fix.jobCardNo.trim())) throw new Error("Enter a numeric job card number.");
          values.jobCardNo = fix.jobCardNo.trim();
        }
        for (const field of ["serialReference", "linkedDnNos"]) {
          if (fix[field]?.trim() !== String(selectedRow.overrides?.values?.[field] ?? selectedRow[field] ?? "")) values[field] = fix[field]?.trim() || "";
        }
        if (fix.orderId) { if (String(fix.orderId) !== String(selectedRow.automaticMatch?.orderId || '')) values.orderId = Number(fix.orderId); }
        else if (selectedRow.overrides?.values?.orderId) values.orderId = null;
      }
      const quantitySplits = manualApproval
        ? Object.entries(splits).filter(([, quantity]) => quantity !== '').map(([orderId, quantity]) => ({ orderId, quantity }))
        : Object.entries(splits).filter(([, quantity]) => quantity !== "" && Number(quantity) > 0).map(([orderId, quantity]) => ({ orderId: Number(orderId), quantity: Number(quantity) }));
      if (!manualApproval && quantitySplits.length && Math.abs(quantitySplits.reduce((sum, item) => sum + item.quantity, 0) - Number(selectedRow.quantity)) > 0.000001) throw new Error(`Split quantities must total ${selectedRow.quantity}.`);
      const uploadEnabled = !fromDialog && !selectedRow.reportOnly && selectedRow.syncMode === "LIVE" && data.configured.writesEnabled;
      const recheckOnly = action === "override" && !Object.keys(values).length && !quantitySplits.length && !fix.confirmQuantityException && !fix.confirmSourceReview;
      let payload = recheckOnly ? { action: "evaluate" } : action === "override" ? { action, version: Number(selectedRow.version || 0), values, quantitySplits, confirmQuantityException: fix.confirmQuantityException, confirmSourceReview: Boolean(fix.confirmSourceReview), note: fix.note, processWithUpload: !fromDialog && !fix.confirmSourceReview && !selectedRow.reportOnly && selectedRow.syncMode === "LIVE" && data.configured.writesEnabled } :
        action === "post" || action === "save_to_erp" || action === "reject" ? { action, version: Number(selectedRow.version || 0), ...(action === "reject" ? { reason: fix.reason } : {}) } : { action };
      if (action === 'save_to_erp' && draftChanged && (Object.keys(values).length || quantitySplits.length || fix.confirmQuantityException || fix.confirmSourceReview)) {
        savingCorrections = true;
        payload.corrections = { values, quantitySplits, confirmQuantityException: fix.confirmQuantityException, confirmSourceReview: Boolean(fix.confirmSourceReview), note: fix.note };
      }
      if (action === 'save_to_erp' && sameCustomer) {
        savingCorrections = true;
        payload.corrections = { ...(payload.corrections || { values, quantitySplits, note: fix.note }), sameCustomer };
      }
      if (action === 'save_to_erp' && manualApproval) {
        payload.manualApproval = true;
        payload.corrections = { values, quantitySplits };
      }
      const previousYearChanged = (fix.previousYearEntryId || null) !== (selectedRow.overrides?.previousYearJob?.entryId || null);
      if (['override', 'save_to_erp'].includes(action) && previousYearChanged) {
        if (action === 'override') Object.assign(payload, { action: 'override', version: Number(selectedRow.version || 0), values, quantitySplits,
          previousYearEntryId: fix.previousYearEntryId || null, note: fix.note });
        else {
          savingCorrections = true;
          payload.corrections = { ...(payload.corrections || { values, quantitySplits, note: fix.note }), previousYearEntryId: fix.previousYearEntryId || null };
        }
      }
      if (action === 'save_to_erp') {
        if (!confirmedManual) {
          const previewPayload = { ...payload, action: 'preview_manual', manualApproval: true,
            corrections: payload.corrections || { values, quantitySplits } };
          const preview = await requestJson(`/api/dispatch/lines/${selectedRow.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(previewPayload), timeoutMs: 90_000 });
          setErpSaveOutcome(null); setErpSaveResult(null);
          setManualSummary({ ...preview.summary, rowId: selectedRow.id, draft: JSON.stringify({ fix, splits }), payload: { ...payload, corrections: previewPayload.corrections }, fromDialog });
          return;
        }
        if (confirmedManual.rowId !== selectedRow.id || confirmedManual.draft !== JSON.stringify({ fix, splits })) {
          setManualSummary(null);
          throw new Error('The entry details changed. Review a fresh quantity summary before saving.');
        }
        payload = { ...confirmedManual.payload, version: confirmedManual.version, summaryToken: confirmedManual.token };
        setManualSummary(null);
      }
      saveRequested = action === 'save_to_erp';
      let body = await requestJson(`/api/dispatch/lines/${selectedRow.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), ...(payload.action === 'evaluate' ? { timeoutMs: 90_000 } : {}) });
      if (action === 'save_to_erp') {
        const complete = ['POSTED', 'ALREADY_RECORDED'].includes(body.state);
        const uncertain = ['POSTING', 'VERIFICATION_REQUIRED'].includes(body.state);
        verifiedSave = complete;
        if (complete) setSaveNotification({ title: body.state === 'POSTED' ? 'Successfully saved in ERP' : 'Already saved in ERP - verified', voucher: selectedRow.voucherNumber, transactionId: body.erpTransactionId });
        const reasons = body.manualSubmission && !complete ? [body.manualSubmission.error || 'Manual approval recorded. ERP confirmation is pending.'] : (body.flags || []).map(flag => dispatchUserMessage(flag.reason)).filter(Boolean);
        showErpSaveResult({ success: complete, title: body.manualSubmission && !complete ? body.manualSubmission.status === 'REJECTED' ? 'Manually approved - ERP rejected' : 'Manually approved - ERP confirmation pending' : fromDialog && body.state === 'READY_TO_POST' ? 'Details checked - ready to save' : complete ? body.state === 'POSTED' ? 'Successfully saved in ERP' : 'Already recorded in ERP' : uncertain ? 'ERP verification required' : 'Resolve these issues before saving',
          row: { ...selectedRow, processingState: body.state }, canEdit: !complete && !uncertain, voucher: selectedRow.voucherNumber, issues: fromDialog && body.state === 'READY_TO_POST' ? ['Required checks passed. Click Save in ERP to post this selected item.'] : complete ? [`ERP transaction ${body.erpTransactionId || 'verified'}.`, ...(body.flags || []).filter(flag => flag.code === 'challan_reused_other_invoice').map(flag => flag.reason)] : uncertain ? ['The save result needs verification. Do not send this entry again.', ...reasons] : reasons.length ? reasons : [body.message || body.reason || `The entry is ${stateLabel(body.state || 'UNPROCESSED')}. Open its details and recheck the required information and ERP connection.`] });
      }
      if (recheckOnly && uploadEnabled && body.state === "READY_TO_POST") {
        body = await requestJson(`/api/dispatch/lines/${selectedRow.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "post", version: body.version }) });
      }
      if (action === 'save_to_erp' && verifiedSave) {
        const savedRow = { ...selectedRow, processingState: body.state, version: body.version,
          flags: body.flags || [], erpTransactionId: body.erpTransactionId };
        setData(current => ({ ...current,
          reviewRows: current.reviewRows.filter(row => row.id !== selectedRow.id),
          entryRows: current.entryRows.map(row => row.id === selectedRow.id ? savedRow : row),
        }));
        // The paginated register takes precedence over the recent snapshot.
        // Update it too, so the saved item cannot remain pending until refresh.
        setEntryResult(current => current ? { ...current,
          rows: current.rows.map(row => row.id === selectedRow.id ? savedRow : row),
        } : current);
        setFocusedRow(null);
        if (fromDialog) {
          setErpSaveResult(current => current ? { ...current, row: savedRow } : current);
          setSelectedLineId('');
        } else {
          const nextRow = filteredRows.find(row => row.id !== selectedRow.id && needsDispatchReview(row));
          if (nextRow) { setFocusedRow(nextRow); chooseRow(nextRow); } else setSelectedLineId('');
        }
        // ERP success is already verified. Refresh lists/counts independently
        // so a slow dashboard request does not keep the final Save button busy.
        void loadStatus({ quiet: true });
        return;
      }
      const next = await loadStatus({ quiet: true });
      let updatedRow = [...(next?.reviewRows || []), ...(next?.entryRows || [])].find(row => row.id === selectedRow.id);
      if ((fromDialog || action === 'evaluate' || !updatedRow) && !["POSTED", "ALREADY_RECORDED", "REJECTED"].includes(body.state)) {
        try { updatedRow = await requestJson(`/api/dispatch/lines/${selectedRow.id}`); }
        catch { throw new Error("Action saved. Refresh to load the latest entry before continuing."); }
      }
      setFocusedRow(updatedRow || null);
      if (fromDialog && updatedRow) setErpSaveResult(current => current ? { ...current, row: updatedRow } : current);
      const finished = ["POSTED", "ALREADY_RECORDED", "REJECTED"].includes(body.state);
      if (action !== 'save_to_erp') setResultNotice(dispatchActionResult(body, selectedRow));
      if (!fromDialog && (finished || ((missingJobView || missingJobOnly) && updatedRow && !dispatchMissingJob(updatedRow))) && ["entries", "missing-job"].includes(activeView)) {
        const nextRow = filteredRows.map(row => next?.reviewRows.find(item => item.id === row.id) || row).find(row => row.id !== selectedRow.id && needsDispatchReview(row));
        if (nextRow) chooseRow(nextRow); else setSelectedLineId("");
      } else if (updatedRow) chooseRow(updatedRow);
      else setSelectedLineId("");
    } catch (requestError) {
      setError(verifiedSave ? 'ERP save is verified. Refresh data to update the entry list.' : requestError.message);
      if (action !== 'save_to_erp') { setLineFeedback({ id: selectedRow.id, error: requestError.message }); setResultNotice({ tone: 'error', title: 'Action could not complete', message: requestError.message, voucherNumber: selectedRow.voucherNumber }); }
      if (action === 'save_to_erp' && !verifiedSave) {
        const messages = requestError.issues?.length ? requestError.issues.map(issue => typeof issue === 'string' ? issue : issue.message || issue.reason) : [requestError.message];
        const uncertainSave = saveRequested && (['REQUEST_TIMEOUT', 'INVALID_RESPONSE'].includes(requestError.code) || requestError.name === 'TypeError' || requestError.status >= 500);
        const reasons = messages.filter(Boolean).map(message => /<!doctype|<html/i.test(message) ? 'ERP returned a webpage instead of API data. Check the ERP connection and base URL.' : message);
        showErpSaveResult({ title: uncertainSave ? 'ERP verification required' : fromDialog ? 'Details need correction' : 'Could not complete ERP save', row: selectedRow, canEdit: !uncertainSave, voucher: selectedRow.voucherNumber,
          issues: [...new Set([...(uncertainSave ? ['The save result could not be confirmed. Check the latest ERP status before sending this entry again.'] : []), ...(reasons.length ? reasons : [requestError.message || 'ERP save could not complete. Check the entry details.'])])] });
        if (saveRequested || fromDialog) {
          try {
            const latest = await requestJson(`/api/dispatch/lines/${selectedRow.id}`);
            setFocusedRow(latest);
            if (saveRequested && !savingCorrections) chooseRow(latest);
          } catch { /* Keep the save error visible if refreshing the entry also fails. */ }
        }
      }
    }
    finally { lineActionPending.current = false; setBusyAction(false); }
  };
  const connection = data.connections[0];
  const lastRunFailed = connection?.bridgeHealth === "FAILED" || connection?.stale || data.lastRun?.status === "FAILED";
  const healthy = Boolean(connection?.lastSuccessfulSyncAt) && !lastRunFailed;
  const setupReady = Boolean(data.configured.enabled && data.configured.token && data.configured.company);
  const title = views.find((view) => view.id === activeView)?.label || "Dispatch";
  const visibleViews = views.filter((view) => view.label.toLowerCase().includes(menuSearch.trim().toLowerCase()));
  const reviewCanSave = selectedRow && ['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR', 'SOURCE_OPTIONAL'].includes(selectedRow.processingState);
  const reviewNeedsVerification = selectedRow && ['VERIFICATION_REQUIRED', 'POSTING'].includes(selectedRow.processingState);
  const reviewPostsToErp = Boolean(data.configured.writesEnabled) && !fix.confirmSourceReview;
  const reviewSaveHelp = fix.confirmSourceReview ? 'Saves your source review and checks ERP. This step does not post.'
    : reviewPostsToErp ? 'Saves corrections, checks ERP and posts this item when all checks pass.'
    : 'Saves corrections and checks ERP. Posting is disabled on this server.';
  const saveReview = () => lineAction(reviewPostsToErp ? 'save_to_erp' : 'override');
  const approveReview = () => lineAction('save_to_erp', { manualApproval: true });
  const buyerConfirmation = dispatchBuyerConfirmationOption(selectedRow, fix);
  const confirmSameCustomer = () => {
    if (buyerConfirmation) return lineAction('save_to_erp', { sameCustomer: buyerConfirmation });
  };

  return <div className={`dispatch-app-shell dispatch-icon-navigation${['entries', 'missing-job'].includes(activeView) ? ' dispatch-readable' : ''}${missingJobView ? ' dispatch-missing-workspace' : ''}`}>
    {saveNotification && <div className="dispatch-save-notification" role="status" aria-live="polite"><span className="dispatch-save-notification-icon" aria-hidden="true">✓</span><div><strong>{saveNotification.title}</strong><p>{saveNotification.voucher}{saveNotification.transactionId ? ` · ERP transaction #${saveNotification.transactionId}` : ' · ERP readback verified'}</p></div><button type="button" onClick={() => setSaveNotification(null)} aria-label="Dismiss save notification">×</button></div>}
    <DispatchManualSummary summary={manualSummary} busy={busyAction} onClose={() => setManualSummary(null)} onConfirm={() => lineAction('save_to_erp', { manualApproval: Boolean(manualSummary?.payload.manualApproval), fromDialog: Boolean(manualSummary?.fromDialog), confirmedManual: manualSummary })} />
    <DispatchErpSaveDialog result={erpSaveOutcome ? null : erpSaveResult} onClose={() => setErpSaveResult(null)} fix={fix} setFix={setFix} lookup={jobLookup} orders={orderOptions} searchJob={searchJob} checkJob={lookupJob} busy={busyAction} onRecheck={() => lineAction("override", { fromDialog: true })} onSave={saveReview} onApprove={approveReview} postingEnabled={reviewPostsToErp} approvalEnabled={Boolean(data.configured.writesEnabled)} buyerConfirmation={buyerConfirmation} onConfirmSameCustomer={confirmSameCustomer} />
    <DispatchSaveOutcomeDialog result={erpSaveOutcome} buyerConfirmation={buyerConfirmation} onConfirmSameCustomer={confirmSameCustomer} busy={busyAction} onFix={() => setErpSaveOutcome(null)} onClose={() => { setErpSaveOutcome(null); setErpSaveResult(null); }} />
    <aside id="dispatch-navigation" className="dispatch-sidebar" aria-label="Main navigation">
      <div className="dispatch-side-brand">
        <Image src="/paras-offset-logo.png" alt="Paras Offset" width={250} height={281} priority />
        <span><b>Paras Offset</b><small>Dispatch reconciliation</small></span>
      </div>
      <button className="sidebar-workspace-card" type="button" onClick={() => router.push("/choose-mode")} aria-label="Change workspace">
        <span className="sidebar-workspace-icon"><SidebarIcon name="briefcase" /></span><span><strong>Dispatch</strong><small>ERP workspace</small></span><SidebarIcon name="chevron" />
      </button>
      <label className="sidebar-menu-search"><SidebarIcon name="search" /><input value={menuSearch} onChange={(event) => setMenuSearch(event.target.value)} placeholder="Search menu" aria-label="Search menu" /></label>

      <nav className="dispatch-nav" aria-label="Dispatch workspace">
        <p>Workspace</p>
        {visibleViews.filter((view) => !["setup", "fetch-history", "mcp-connectors"].includes(view.id)).map((view) => <button key={view.id} type="button" aria-label={view.label} title={view.label} className={activeView === view.id ? "active" : ""} onClick={() => { setActiveView(view.id); setStateFilter("ALL"); }}>
          <span><AppIcon name={view.icon} /></span>
          <b>{view.label}</b>
          {view.id === "entries" && data.stats.review > 0 ? <em>{data.stats.review}</em> : null}
        </button>)}
        {admin && <p>Manage</p>}
        {admin && <button type="button" aria-label="User access" title="User access" onClick={() => router.push('/admin/access')}><span><AppIcon name="settings" /></span><b>User access</b></button>}
        {visibleViews.filter((view) => admin && ["setup", "fetch-history", "mcp-connectors"].includes(view.id)).map((view) => <button key={view.id} type="button" aria-label={view.label} title={view.label} className={activeView === view.id ? "active" : ""} onClick={() => { setActiveView(view.id); setStateFilter("ALL"); }}><span><AppIcon name={view.icon} /></span><b>{view.label}</b></button>)}
      </nav>

      <div className="sidebar-bottom">
        <button className="sidebar-switch" type="button" aria-label="Switch mode" title="Switch mode" onClick={() => router.push("/choose-mode")}><SidebarIcon name="switch" /><span>Switch mode</span><SidebarIcon name="chevron" /></button>
        <div className="sidebar-connection"><i className="connected" /><span>ERP connected</span></div>
        <div className="dispatch-side-user">
          <div className="dispatch-user-avatar">{String(user?.userId || "U").slice(0, 1).toUpperCase()}</div>
          <span><b>ERP user</b><small>{maskedPhone(user?.phone)}</small></span>
        </div>
        <button className="sidebar-signout" type="button" onClick={signOut} disabled={signingOut} aria-label="Sign out"><AppIcon name="logout" /><span>{signingOut ? "Signing out…" : "Sign out"}</span></button>
      </div>
    </aside>

    <main className="dispatch-workspace">
      <header className="dispatch-workspace-head">
        <div className="dispatch-page-title"><div><p>DISPATCH</p><h1>{title}</h1></div></div>
        <button type="button" onClick={() => loadStatus()} disabled={loading}><AppIcon name="refresh" />{loading ? "Refreshing…" : "Refresh data"}</button>
      </header>

      <div className="dispatch-content" aria-busy={loading || (['entries', 'missing-job'].includes(activeView) && entryLoading)}>
        {error ? <div role="alert" className="dispatch-error">{error}{selfLoadingView ? ' Connection status is unavailable. Screen data loads separately.' : ''}</div> : null}
        {syncMessage ? <div className="dispatch-contract-note"><span>{syncMessage}</span></div> : null}


        {loading || (!statusReady && !selfLoadingView && !error) ? <DispatchLoading label={selfLoadingView ? 'Checking Tally connection...' : statusReady ? 'Refreshing dispatch data...' : `Loading ${title.toLowerCase()}...`} compact={statusReady || selfLoadingView} /> : null}
        {["daily", "gaps"].includes(activeView) && <DispatchPipeline admin={admin} view={activeView} revision={reportRevision} onReview={openReview} onSync={() => requestSync("LIVE")} syncDisabled={syncBusy || !connection} />}
        {statusReady || selfLoadingView ? <>
        {statusReady && !["entries", "missing-job", "automatic-posted", "runs"].includes(activeView) && <section className={`dispatch-health-banner dispatch-health-compact ${healthy ? "healthy" : lastRunFailed ? "failed" : "waiting"}`}>
            <div className="dispatch-health-copy"><p>LIVE OPERATIONS</p><h2>{healthy ? "Tally bridge is connected" : lastRunFailed ? "Latest sync needs attention" : connection ? "Waiting for the first Tally sync" : "Tally bridge not connected"}</h2><span>{healthy ? `Last successful upload from ${connection?.company || "Tally"} at ${dateTime(connection?.lastSuccessfulSyncAt)}. Last attempt: ${dateTime(connection?.lastAttemptAt)}.` : connection?.stale ? `The bridge has not reported recently. Last attempt: ${dateTime(connection?.lastAttemptAt)}; last successful sync: ${dateTime(connection?.lastSuccessfulSyncAt)}.` : lastRunFailed ? connection?.lastBridgeError || data.lastRun?.error || "Open Entry log to inspect the failed bridge run." : connection ? "The bridge is registered. Run a report-only sync from the Tally computer." : "Start the bridge on the Tally computer, connect it to this app, then run a report-only sync."}</span></div>
            <div className="dispatch-health-state"><i /><span><small>SYNC HEALTH</small><b>{healthy ? "Connected" : lastRunFailed ? "Action required" : "Waiting"}</b></span></div>
        </section>}
        {activeView === "mcp-connectors" && admin && <DispatchMcpConnections />}
        {activeView === "fetch-history" && admin && <DispatchFetchHistory onReview={openReview} onRefresh={() => loadStatus({ quiet: true })} />}
        {activeView === "automatic-posted" && <DispatchAutomaticPosted revision={reportRevision} />}
        {activeView === "monthly-summary" && <DispatchMonthlySummary revision={reportRevision} />}
        {activeView === "runs" && <DispatchSyncHistory health={data.syncHealth} runs={data.runs} />}
        {activeView === "entries" && <div className="dispatch-actions dispatch-entry-actions"><button type="button" onClick={() => requestSync("LIVE")} disabled={syncBusy || !connection}>{syncBusy ? "Requesting…" : "Sync now"}</button><span>Get the latest Tally entries, or search the list below.</span></div>}
        {missingJobView && <section className="dispatch-missing-hero" aria-label="JC assignment queue">
          <div className="dispatch-missing-intro"><span className="dispatch-missing-kicker"><AppIcon name="review" />JC ASSIGNMENT DESK</span><h2>Match the remaining jobs.</h2><p>Review an ERP suggestion or assign a JC yourself.<br />Once resolved, the item leaves this queue.</p><div className="dispatch-missing-hero-actions"><button type="button" disabled={busyAction || !filteredRows.length} onClick={() => openReview(filteredRows[0].id, { keepView: true })}>Review first item <span aria-hidden="true">→</span></button><span>Other matched jobs continue automatically.</span></div></div>
          <div className="dispatch-missing-total" aria-live="polite"><span>{currentEntries ? currentEntries.total.toLocaleString('en-IN') : '—'}</span><strong>{['ALL', 'PENDING'].includes(stateFilter) ? 'items awaiting a JC' : 'items in selected status'}</strong><small>{entryError ? 'Queue count unavailable' : currentEntries ? 'Across all matching pages' : 'Loading queue…'}</small></div>
        </section>}
        {["entries", "missing-job"].includes(activeView) ? <section className={`dispatch-card dispatch-wide-card dispatch-entry-workspace${missingJobView ? ' dispatch-missing-desk' : ''}`}>
          <DispatchEntryDownloads query={entryQuery} disabled={busyAction} financialYear={financialYear} onFinancialYearChange={changeFinancialYear} />
          <p role="status" aria-live="polite" className={`dispatch-review-busy${busyAction ? '' : ' idle'}`}><span className="dispatch-loading-dot" aria-hidden="true" />{busyAction ? busyMessage || 'Processing entry…' : autoReview || 'Checking pending entries in the background.'}</p>
          <div className="dispatch-card-head"><div><p>{missingJobView ? 'YOUR REVIEW QUEUE' : 'DISPATCH ENTRIES'}</p><h2>{missingJobView ? "Find a match. Confirm. Move on." : "Dispatch entries"}</h2></div><span>{currentEntries ? missingJobView ? `Page ${currentEntries.page} of ${currentEntries.pages}` : `${currentEntries.total} matching entries · Page ${currentEntries.page} of ${currentEntries.pages}` : missingJobView ? 'Loading assignment queue…' : 'Loading full register — recent snapshot shown'}</span></div>
          {!missingJobView && <p className="dispatch-register-help">Search an invoice or item to review.</p>}
        {!missingJobView && <DispatchRegisterAnalytics analytics={currentAnalytics?.analytics} recorded={currentAnalytics?.recorded} loading={analyticsLoading || (!currentAnalytics && !analyticsError)} error={analyticsError} buyers={allPartiesSelected ? [] : selectedParties} filtered={Boolean(search || clientSearch || (!allPartiesSelected && selectedParties.length) || jobSearch || fromDate || toDate || stateFilter !== 'ALL' || !showSuccessful || holdFilter !== 'ALL')} />}
          <div className="dispatch-filterbar dispatch-register-filters">
            <div className="dispatch-search-filters">
            <label className="dispatch-date-filter">Invoice, delivery note or item<input value={search} onChange={(event) => changeEntryFilter(setSearch, event.target.value)} placeholder="Invoice / DN / challan / item" aria-label="Search document or item" maxLength={150} /></label>
            <DispatchPartyFilter key={financialYear} financialYear={financialYear} selected={selectedParties} onChange={(value, { all = false } = {}) => { setAllPartiesSelected(all); changeEntryFilter(setSelectedParties, value); }} />
            <label className="dispatch-date-filter">Client<input value={clientSearch} onChange={(event) => changeEntryFilter(setClientSearch, event.target.value)} placeholder="Search client" aria-label="Search client" maxLength={150} /></label>
            </div>
            <details className="dispatch-more-filters" open={false}><summary>More filters <span>Date, status and sorting</span></summary><div className="dispatch-advanced-filters">
            <label className="dispatch-date-filter">Job card number<input value={jobSearch} onChange={(event) => changeEntryFilter(setJobSearch, event.target.value)} placeholder="e.g. 900" aria-label="Filter by job number" maxLength={150} /></label>
            <label className="dispatch-date-filter">From date<input type="date" value={fromDate} onChange={event => changeEntryFilter(setFromDate, event.target.value)} /></label>
            <label className="dispatch-date-filter">To date<input type="date" value={toDate} onChange={event => changeEntryFilter(setToDate, event.target.value)} /></label>
            <label className="dispatch-date-filter">Date order<select value={dateSort} onChange={(event) => changeEntryFilter(setDateSort, event.target.value)} aria-label="Sort entries by date"><option value="desc">Date, newest first</option><option value="asc">Date, oldest first</option></select></label>
            <label className="dispatch-date-filter">Group items<select value={groupBy} onChange={event => setGroupBy(event.target.value)} aria-label="Group entries"><option value="voucher">Group by invoice / DN</option><option value="job">Group by Job No. (this page)</option></select></label>
            <label className="dispatch-date-filter">Entry status<select value={stateFilter} onChange={(event) => { setShowSuccessful(['COMPLETED', 'POSTED', 'ALREADY_RECORDED', 'FORCE_CLOSED'].includes(event.target.value)); changeEntryFilter(setStateFilter, event.target.value); }} aria-label="Filter by state">
              <option value="ALL">{missingJobView ? "Pending JC assignments" : "All statuses"}</option>
              <option value="PENDING">All pending work</option>
              <option value="COMPLETED">Completed / force closed</option>
              <option value="NEEDS_VERIFICATION">ERP verification / in progress</option>
              <option value="UNPROCESSED">Unprocessed</option>
              <option value="REVIEW_REQUIRED">Review required</option>
              <option value="ERROR">Error</option>
              <option value="READY_TO_POST">Ready to post</option>
              <option value="VERIFICATION_REQUIRED">Verification required</option>
              <option value="POSTED">Posted / force closed</option>
              <option value="FORCE_CLOSED">Force closed with remarks</option>
              <option value="ALREADY_RECORDED">Already recorded</option>
              <option value="REJECTED">Rejected</option>
              <option value="SOURCE_CANCELLED">Source cancelled</option>
              <option value="SOURCE_REMOVED">Source removed</option>
              <option value="SOURCE_CHANGED_AFTER_POST">Source changed after posting</option>
              <option value="POSTING">ERP write in progress</option>
              <option value="SOURCE_OPTIONAL">Optional / draft</option>
            </select></label>
            <label className="dispatch-date-filter">Needs attention<select value={holdFilter} onChange={event => changeEntryFilter(setHoldFilter, event.target.value)} aria-label="Filter by hold reason"><option value="ALL">All reasons</option><option value="TALLY_MISSING">Tally fields missing</option><option value="ERP_HELD">Held by ERP</option></select></label>
            </div></details>
            {!missingJobView ? <div className="dispatch-register-filter-actions">
              <label className="dispatch-successful-filter"><input type="checkbox" checked={missingJobOnly} onChange={event => {
                window.history.replaceState(null, '', `${dispatchViewPaths.entries}${event.target.checked ? '?missingJob=1' : ''}`);
                setStateFilter('ALL'); setShowSuccessful(false); setEntryPage(1); setSelectedLineId(''); setFocusedRow(null);
              }} /> Missing JC only</label>
              <label className="dispatch-successful-filter"><input type="checkbox" checked={showSuccessful} onChange={event => { setStateFilter('ALL'); setHoldFilter('ALL'); changeEntryFilter(setShowSuccessful, event.target.checked); }} /> Show Successful Entries</label>
              <button type="button" onClick={clearEntryFilters}>Clear filters</button>
            </div> : <button type="button" onClick={clearEntryFilters}>Clear filters</button>}
          </div>
          {entryLoading || (!currentEntries && !entryError) ? <DispatchLoading label="Loading dispatch entries..." compact={Boolean(currentEntries)} /> : null}
          {entryError && <p role="alert" className="dispatch-inline-error">{entryError} <button type="button" onClick={() => loadStatus({ quiet: true })}>Retry</button></p>}
          {filteredRows.length ? <div className="dispatch-review-layout">
            <aside className="dispatch-item-queue" aria-label="Dispatch item list"><div key={entryPage} className="dispatch-review-list" aria-label="Dispatch items"><div className="dispatch-item-list-heading"><strong>{missingJobView ? 'Waiting for assignment' : 'Choose an item'}</strong><span>{missingJobView ? `${filteredRows.filter(row => missingJobSuggestion(row)).length} with ERP suggestions · on this page` : 'Select a row to open its details.'}</span></div>{entryGroups.map(group => <section key={group.key} className="dispatch-entry-group"><header><strong>{group.title}</strong><span>{group.rows.length} items · {group.rows.filter(needsDispatchReview).length} pending on this page</span></header>{group.rows.map((row) => <button type="button" key={row.id} aria-pressed={selectedRow?.id === row.id} disabled={busyAction} className={`${selectedRow?.id === row.id ? "active" : ""}${missingJobView ? ' dispatch-missing-item' : ''}`} onClick={() => openReview(row.id, { keepView: true })}>
              {missingJobView ? <><span className="dispatch-missing-item-top"><span className={`dispatch-assignment-badge ${missingJobSuggestion(row) ? 'suggested' : 'manual'}`}>{missingJobSuggestion(row) ? 'ERP suggestion available' : 'Manual match needed'}</span><small>{row.voucherDate || 'Date missing'}</small></span><span className="dispatch-missing-item-title">{row.description?.split(/\r?\n/)[0] || row.itemName || 'Item details not supplied'}</span><span className="dispatch-missing-item-buyer">{row.partyName || 'Buyer not supplied'}</span><span className="dispatch-missing-item-facts"><span>{row.voucherNumber || 'No document number'}</span><strong>{row.quantityText || [row.quantity, row.unit].filter(value => value !== undefined && value !== null && value !== '').join(' ') || '—'}</strong></span><span className="dispatch-missing-item-next">{missingJobSuggestion(row) ? <><span>Suggested <b>{missingJobSuggestion(row)}</b> · confirm in ERP</span><b aria-hidden="true">↗</b></> : <><span>Find the correct JC <b>in ERP</b></span><b aria-hidden="true">→</b></>}</span></> : <>
              <i className={stateTone(row.processingState)} aria-hidden="true">{["POSTED", "ALREADY_RECORDED"].includes(row.processingState) ? "✓" : ["ERROR", "VERIFICATION_REQUIRED"].includes(row.processingState) ? "!" : "?"}</i>
              <span><b>{dispatchItemTitle(row)}</b><small>{row.partyName || "Unknown party"} · {row.voucherNumber || "No voucher no."}</small><small>{row.voucherDate || 'Date missing'} · {dispatchJobs(row).length ? `Job ${dispatchJobs(row).join(', ')}` : 'Job No. missing'}{row.serialReference ? ` · S.No ${row.serialReference}` : ''}</small><small className={`dispatch-row-state ${stateTone(row.processingState)}`}>{stateLabel(row.processingState)}</small><HoldReasonLabel row={row} /><small className="dispatch-row-reason" title={dispatchPendingReason(row)}>{dispatchPendingReason(row)}</small>{row.postingStatus?.state === "BLOCKED" && <small className="dispatch-row-action">Fix: {row.postingStatus.action}</small>}</span>
              <em>{row.quantityText || [row.quantity, row.unit].filter(Boolean).join(" ") || "—"}</em>
              </>}
            </button>)}</section>)}</div>{entryPagination}</aside>
            {selectedRow ? <div className="dispatch-bill-review">
            <header className="dispatch-selected-entry">
              <div><p className="dispatch-eyebrow">{missingJobView ? 'ASSIGN THIS JOB' : 'SELECTED ITEM'}</p><h2>{dispatchItemTitle(selectedRow)}</h2><p>{selectedRow.partyName || 'Client not supplied'} · {selectedRow.voucherTypeName} {selectedRow.voucherNumber} · {selectedRow.voucherDate || 'Date not supplied'}</p></div>
              <div className="dispatch-selected-facts"><strong>{selectedRow.quantityText || [selectedRow.quantity, selectedRow.unit].filter(value => value !== undefined && value !== null && value !== '').join(' ')}</strong><span className={`dispatch-status ${stateTone(selectedRow.processingState)}`}>{stateLabel(selectedRow.processingState)}</span><span className={`dispatch-mode-label ${selectedRow.reportOnly || selectedRow.syncMode !== 'LIVE' || !data.configured.writesEnabled ? '' : 'live'}`}>{selectedRow.reportOnly || selectedRow.syncMode !== 'LIVE' || !data.configured.writesEnabled ? selectedRow.reviewHold ? 'Missing source details / allocation — see reasons below' : !data.configured.writesEnabled ? 'Server ERP posting disabled' : 'Historical source · automatic matching queue' : 'Live · ERP posting enabled'}</span></div>
            </header>
            <div className="dispatch-actions"><button type="button" disabled={busyAction || !selectedRow.companyKey || !selectedRow.partyName?.trim()} onClick={checkAgainstNewRule}>Check against new rule</button><span>Apply the latest rules saved through Claude MCP to all pending items for {selectedRow.partyName || 'this client'}, across all pages. Delivery notes first, then invoices. Eligible live items will post automatically.</span></div>
            {missingJobView && <div className={`dispatch-assignment-focus ${missingJobSuggestion(selectedRow) ? 'suggested' : 'manual'}`}><span className="dispatch-assignment-focus-icon"><AppIcon name={missingJobSuggestion(selectedRow) ? 'review' : 'document'} /></span><div><strong>{missingJobSuggestion(selectedRow) ? `ERP suggests ${missingJobSuggestion(selectedRow)}` : 'This item needs a manual JC match'}</strong><p>{missingJobSuggestion(selectedRow) ? 'Check the suggested JC and choose its ERP order below.' : 'Enter the JC number below and check ERP to load its orders.'}</p></div></div>}
            {(selectedRow.processingState === 'SOURCE_CHANGED_AFTER_POST' || selectedRow.amendment?.status === 'VERIFICATION_REQUIRED') && <DispatchAmendment key={`${selectedRow.id}:${selectedRow.version}`} row={selectedRow} writesEnabled={!selectedRow.reportOnly && selectedRow.syncMode === 'LIVE' && data.configured.writesEnabled} onComplete={async () => {
              await loadStatus({ quiet: true });
              const latest = await requestJson(`/api/dispatch/lines/${selectedRow.id}`);
              if (['POSTED', 'ALREADY_RECORDED'].includes(latest.processingState)) { setShowSuccessful(true); setStateFilter('ALL'); setHoldFilter('ALL'); setEntryPage(1); }
              setFocusedRow(latest); chooseRow(latest);
              setActionMessage(['POSTED', 'ALREADY_RECORDED'].includes(latest.processingState) ? 'Existing ERP entry verified. No duplicate was created.' : latest.processingState === 'REJECTED' ? 'Change rejected. The existing ERP entry was retained.' : 'The update remains held. Review its verification status before continuing.');
            }} />}
            <DispatchSource key={`${selectedRow.id}:${selectedRow.sourceAlterId}:${displayedChallan(selectedRow)}`} lineId={selectedRow.id} itemHeading={dispatchItemTitle(selectedRow)} />
            <div className="dispatch-line-detail dispatch-resolution-panel">
              <p className="dispatch-eyebrow">{missingJobView ? 'CONFIRM THE ASSIGNMENT' : 'ERP MATCH & CORRECTIONS'}</p>
              <h3>{selectedRow.processingState === 'FORCE_CLOSED' ? 'Force closed with remarks' : ['POSTED', 'ALREADY_RECORDED'].includes(selectedRow.processingState) ? 'Complete — no manual entry needed' : selectedRow.processingState === 'READY_TO_POST' ? 'Matched — ready for posting' : selectedRow.processingState === 'SOURCE_CHANGED_AFTER_POST' ? 'Recorded in ERP — source change needs checking' : missingJobView ? 'Which JC does this item belong to?' : 'Missing details & ERP match'}</h3>
              <div className="dispatch-line-title">{reviewCanSave && <button type="button" disabled={busyAction} onClick={openTypoEditor}>Edit quantity or other details</button>}{selectedRow.erpTransactionId && <span>ERP transaction #{selectedRow.erpTransactionId}</span>}<button type="button" onClick={() => { setAuditSearch(selectedRow.voucherNumber || ""); setActiveView("activity"); }}>View entry log</button></div>
              <p className="dispatch-resolution-help">{selectedRow.processingState === 'FORCE_CLOSED' ? 'This entry was closed by a reviewer. See the saved closure comment below.' : ['POSTED', 'ALREADY_RECORDED'].includes(selectedRow.processingState) ? 'This item is already recorded. Open the entry log or ERP evidence below to check its history.' : selectedRow.processingState === 'SOURCE_CHANGED_AFTER_POST' ? 'The existing ERP entry is retained. Use Recheck existing ERP entry above to verify the current source details.' : 'Compare the Tally data on the left with ERP. Correct the fields below, then use Save & check.'}</p>
              {reviewCanSave && dispatchHasMismatch(selectedRow, jobLookup) && <p className="dispatch-correction-notice" role="alert">This entry cannot be posted because its details do not match ERP. Correct the fields below, then save again.</p>}
              {selectedRow.automaticMatch && <p className="dispatch-auto-confirmed">Job {selectedRow.automaticMatch.jobCardNo} and ERP order matched automatically. No need to type them again.</p>}
              {selectedRow.ruleResult === 'same_physical_delivery' && selectedRow.processingState === 'READY_TO_POST' && <p role="status">Existing ERP delivery verified. Saving will update its invoice/reference without adding physical quantity.</p>}
              {!['POSTED', 'ALREADY_RECORDED', 'FORCE_CLOSED'].includes(selectedRow.processingState) && !selectedRow.automaticMatch && !selectedRow.deliveryReconciliation && <div className="dispatch-match-overview" role="status">
                <span>ERP MATCH</span>
                <strong>{jobLookup?.loading ? 'Checking job & orders…' : jobLookup?.error ? 'Lookup needs a retry' : jobLookup?.confirmed ? orderOptions.length ? 'Job found · choose an order below' : jobLookup.fmsItem ? 'FMS item verified' : 'Job found · verify JC/S.No' : selectedRow.suggestedMatch ? `Suggested JC ${selectedRow.suggestedMatch.jobCardNo} · confirmation needed` : orderOptions.length ? `${orderOptions.length} possible orders · confirmation needed` : 'No confirmed ERP match yet'}</strong>
              </div>}
              <DispatchReviewSummary row={selectedRow} writesEnabled={data.configured.writesEnabled} busy={busyAction} onCheckBilling={() => lineAction('evaluate')} />
              <DispatchInvoiceOperations key={`operations:${selectedRow.id}:${selectedRow.version}`} row={selectedRow} disabled={busyAction}
                onBusyChange={value => { setBusyAction(value); if (value) setBusyMessage('Saving invoice operations and billing…'); }}
                onComplete={async result => { const targetId = result?.primaryLineId || selectedRow.id; const latest = await requestJson(`/api/dispatch/lines/${targetId}`); if (targetId !== selectedRow.id) chooseRow(latest); setFocusedRow(latest); setStateFilter('ALL'); setHoldFilter('ALL'); await loadStatus({ quiet: true }); }} />
              {selectedRow.flags?.filter(flag => flag.code === 'challan_reused_other_invoice').map(flag => <p key={flag.code} className="dispatch-correction-notice" role="status">{flag.reason}</p>)}
              {selectedRow?.flags?.some(flag => flag.severity === 'visibility') ? <details><summary>Matching notes</summary><ul>{selectedRow.flags.filter(flag => flag.severity === 'visibility').map((flag, index) => <li key={index}>{flag.reason}</li>)}</ul></details> : null}
              {['POSTED', 'ALREADY_RECORDED'].includes(selectedRow.processingState) && displayedChallan(selectedRow) && <p>Challan: {displayedChallan(selectedRow)}{!selectedRow.challanNo ? ' (ERP history)' : ''}</p>}
              {reviewCanSave ? <div className="dispatch-fix-form">
                <label>Challan number <span className="dispatch-field-tag">{!fix.challanNo ? "Needed" : fix.challanNo !== selectedRow.challanNo ? "Entered" : "From document"}</span><input value={fix.challanNo} onChange={(event) => setFix((current) => ({ ...current, challanNo: event.target.value }))} placeholder="Enter missing challan" /></label>
                {selectedRow.suggestedMatch && !selectedRow.automaticMatch && <p role="status">Suggested from ERP: Job {selectedRow.suggestedMatch.jobCardNo}{selectedRow.suggestedMatch.serialReference ? ` / S.No. ${selectedRow.suggestedMatch.serialReference}` : ""}. Confirm the suggested match before saving.</p>}
                {(reviewFields.job || missingJobView || showAllCorrections) && <label>Job card number<span className="dispatch-inline-field"><input value={fix.jobCardNo} onChange={(event) => searchJob(event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); lookupJob(); } }} placeholder="JOB number" /><button type="button" onClick={lookupJob} disabled={busyAction || !fix.jobCardNo}>Check ERP</button></span></label>}
                {jobLookup ? <p role="status">{jobLookup.loading ? `Searching ERP for Job ${jobLookup.jobCardNo}…` : jobLookup.error ? jobLookup.error : jobLookup.confirmed ? `Confirmed in ERP: ${[...new Set([...jobLookup.orders.map((order) => order.itemName), ...jobLookup.cards.flatMap((card) => card.jobNames || []).map((name) => typeof name === "string" ? name : name?.itemName || name?.name)].filter(Boolean))].slice(0, 5).join(", ") || `${jobLookup.orders.length} dispatch order(s)`}.` : `No exact job card found in ERP for ${jobLookup.jobCardNo || "this number"}.`}</p> : null}
                {(reviewFields.job || missingJobView || showAllCorrections) && (orderOptions.length ? <fieldset className="dispatch-candidates" disabled={busyAction}><legend>Dispatch against - choose an ERP order</legend>{orderOptions.map(order => <label key={order.id} className={fix.orderId === String(order.id) ? "selected" : ""}><input type="radio" name="dispatch-order" checked={fix.orderId === String(order.id)} onChange={() => setFix(current => ({ ...current, orderId: String(order.id) }))} /><span><b>{order.itemName}</b><small>Job {order.jobCardNo || "-"} / PO {order.poNo || "-"}</small><small>Ordered {order.orderQty ?? "-"} / Pending {order.pendingQty ?? "-"}</small></span></label>)}<label><input type="radio" name="dispatch-order" checked={!fix.orderId} onChange={() => setFix(current => ({ ...current, orderId: "" }))} /><span>Use validated rule match</span></label></fieldset> : <p>{jobLookup?.loading ? "Checking ERP item..." : jobLookup?.fmsItem || selectedRow.erpOrderEvidence?.fmsItem ? "FMS item found. Dispatch order is optional; resolve the listed quantity, DN or duplicate conflicts before posting." : jobLookup ? `No verified allocation loaded for Job ${jobLookup.jobCardNo || "number entered"}. Check JC, S.No and buyer.` : "Check ERP to verify the JC, S.No, buyer and product. A dispatch order is optional."}</p>)}
                {(reviewFields.serial || showAllCorrections) && <label>Serial / S.No <span className="dispatch-field-tag">{!fix.serialReference ? "Missing" : fix.serialReference !== selectedRow.serialReference ? "Entered" : "From document"}</span><input value={fix.serialReference || ""} onChange={event => { setFix(current => ({ ...current, serialReference: event.target.value, orderId: '' })); setSplits({}); }} /></label>}
                {dispatchDocumentIdentity(selectedRow).delivery ? <label>Delivery note number<input value={dispatchDocumentIdentity(selectedRow).dnNo} readOnly /><span>Captured from this delivery document. No earlier delivery note is required.</span></label> : (reviewFields.dn || showAllCorrections) && <label>Against delivery note<input value={fix.linkedDnNos || ""} onChange={event => setFix(current => ({ ...current, linkedDnNos: event.target.value }))} placeholder="DN reference from invoice" /></label>}
                {selectedRow?.flags?.some((flag) => flag.code === "ambiguous_split") && orderOptions.length ? <fieldset className="dispatch-split-fields"><legend>Quantity split by ERP order</legend>{orderOptions.map((order) => <label key={order.id}>{order.itemName} · PO {order.poNo || "—"}<input type="number" min="0" step="any" value={splits[String(order.id)] || ""} onChange={(event) => setSplits((current) => ({ ...current, [String(order.id)]: event.target.value }))} /></label>)}<p>Total {Object.values(splits).reduce((sum, value) => sum + (Number(value) || 0), 0)} / {selectedRow.quantity}</p></fieldset> : null}
                {selectedRow?.flags?.some((flag) => ["qty_exceeds_pending", "qty_exceeds_order"].includes(flag.code)) ? <p className="dispatch-quantity-confirm">Resolve the quantity difference or update the approved client tolerance before saving. Manual approval cannot override the quantity limit.</p> : null}
                {buyerConfirmation && <div className="dispatch-actions"><button type="button" disabled={busyAction} onClick={confirmSameCustomer}>Yes, same customer - save it</button><span>Use ERP customer: {buyerConfirmation.partyName}</span></div>}
                {selectedRow.reviewHold && <label className="dispatch-quantity-confirm"><input type="checkbox" checked={Boolean(fix.confirmSourceReview)} onChange={event => setFix(current => ({ ...current, confirmSourceReview: event.target.checked }))} /><span>I reviewed the imported source details and corrections. Confirm source review and recheck ERP without posting.</span></label>}
                <DispatchPreviousYearJob row={selectedRow} lookup={jobLookup} fix={fix} setFix={setFix} busy={busyAction} onCheck={lookupJob} />
                <label className="dispatch-review-note">Review note (optional for Approve & submit)<input value={fix.note} onChange={(event) => setFix((current) => ({ ...current, note: event.target.value }))} placeholder="Why this override is correct" /></label>
                {busyAction && <p role="status">{busyMessage || 'Processing entry…'}</p>}
                {lineFeedback?.id === selectedRow.id && <p role="alert" className="dispatch-inline-error">{lineFeedback.error}</p>}

                <details className="dispatch-reject-details"><summary>Wrong source item? Reject it</summary><p>Use this only when the source item should not be processed. Enter a reason for the entry log.</p><label>Reject reason<input value={fix.reason} onChange={(event) => setFix((current) => ({ ...current, reason: event.target.value }))} placeholder="Wrong source document or other reason" /></label>
                <div className="dispatch-actions"><button type="button" onClick={() => lineAction("reject")} disabled={busyAction || !fix.reason.trim()}>Reject source line</button></div></details>
              </div> : null}
            </div>

            <DispatchForceClose key={selectedRow.id} row={selectedRow} busy={busyAction} onClose={forceCloseReview} />
            <DispatchReferenceUsage key={`${selectedRow.id}:${selectedRow.version}:${selectedRow.processingState}`} challanNo={fix.challanNo || ''} dnNo={dispatchDocumentIdentity(selectedRow).dnNo} linkedDnNos={fix.linkedDnNos || ''} />
            <details className={missingJobView ? "dispatch-missing-evidence dispatch-review-evidence" : "dispatch-review-evidence"}><summary>Detailed ERP evidence</summary><DispatchErpPreview row={selectedRow} lookup={jobLookup} /></details>
              {(['POSTED', 'ALREADY_RECORDED'].includes(selectedRow.processingState) || selectedRow.entryEdit?.status === 'VERIFICATION_REQUIRED') && <footer className="dispatch-review-actionbar" aria-label="Edit selected entry"><DispatchEntryEditor key={`${selectedRow.id}:${selectedRow.version}`} row={selectedRow} onComplete={async () => { const latest = await requestJson(`/api/dispatch/lines/${selectedRow.id}`); setFocusedRow(latest); await loadStatus({ quiet: true }); }} /></footer>}
            {(reviewCanSave || reviewNeedsVerification) && <footer className="dispatch-review-actionbar" aria-label="Selected item actions" aria-busy={busyAction}>
              <div className="dispatch-review-action-copy"><span>{busyAction ? 'PROCESSING THIS ITEM' : reviewNeedsVerification ? 'VERIFY BEFORE CONTINUING' : 'NEXT STEP'}{selectedRow.voucherNumber ? ` · ${selectedRow.voucherNumber}` : ''}</span><strong>{busyAction ? busyMessage || 'Checking entry…' : reviewNeedsVerification ? 'Check the previous ERP result' : reviewPostsToErp ? 'Check & save this item in ERP' : 'Save this review and check ERP'}</strong><p id="dispatch-review-save-help">{reviewNeedsVerification ? 'Verify the previous request before sending this item again.' : reviewSaveHelp}</p></div>
              <div className="dispatch-review-action-buttons"><button type="button" className="dispatch-review-skip" onClick={skipNext} disabled={busyAction || filteredRows.length < 2}>Skip for now</button><button type="button" className="dispatch-review-save" aria-describedby="dispatch-review-save-help" onClick={reviewNeedsVerification ? () => lineAction('verify') : saveReview} disabled={busyAction}>{busyAction ? 'Please wait…' : reviewNeedsVerification ? 'Verify ERP outcome' : fix.confirmSourceReview ? 'Confirm source & check' : 'Save & check'}<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M4 10h12m-5-5 5 5-5 5" /></svg></button>{reviewCanSave && data.configured.writesEnabled && <button type="button" className="dispatch-review-approve" disabled={busyAction} onClick={approveReview}>Approve &amp; submit</button>}</div>
            </footer>}
            </div> : missingJobView ? <div className="dispatch-assignment-placeholder"><span className="dispatch-assignment-placeholder-icon"><AppIcon name="review" /></span><p>ONE JOB AT A TIME</p><h3>Let’s find the right match.</h3><span>Select a card from the queue to bring its source details and ERP orders together.</span><ol><li><b>01</b><span>Check the item and buyer</span></li><li><b>02</b><span>Confirm a suggestion or look up a JC</span></li><li><b>03</b><span>Save the assignment and continue</span></li></ol><small>Suggestions stay unconfirmed until you review them.</small></div> : <EmptyState title="Select an entry" copy="Choose an entry to compare Tally data with the proposed ERP entry, resolve the issue and continue." />}
          </div> : currentEntries ? <EmptyState title={missingJobView ? "No missing JOB / JC assignments" : "Nothing matches this filter"} copy={missingJobView ? "No unresolved JC assignments match these filters. Other dispatch entries remain in Entries." : "Change or clear the filters to see other entries."} /> : null}
          {!filteredRows.length && entryPagination}
        </section> : null}

        {activeView === "activity" ? <section className="dispatch-card dispatch-wide-card">
          <div className="dispatch-card-head"><div><p>ENTRY HISTORY</p><h2>What was entered and when</h2></div><span>{data.auditTotal ?? data.auditRows.length} matching log entries</span></div>
          <div className="dispatch-filterbar"><input value={auditSearch} maxLength={150} onChange={(event) => { setAuditSearch(event.target.value); setAuditPage(1); }} placeholder="Search log by voucher, client, result or transaction" aria-label="Search processing log" /></div>
          <div className="dispatch-actions"><button type="button" disabled={loading || auditPage <= 1} onClick={() => setAuditPage(value => value - 1)}>Previous log page</button><span>Page {data.auditPage || auditPage} of {data.auditPages || 1}</span><button type="button" disabled={loading || auditPage >= (data.auditPages || 1)} onClick={() => setAuditPage(value => value + 1)}>Next log page</button></div>
          {filteredAudit.length ? <div className="dispatch-audit-list">{filteredAudit.map((entry) => <article key={entry.id}>
            <time>{dateTime(entry.timestamp)}</time><b>{entry.docNo || "Voucher"} · {entry.lineItemRef || "Line"}</b><span className={`dispatch-status ${stateTone(entry.outcome)}`}>{stateLabel(entry.outcome)}</span>
            <p>{entry.message || entry.ruleResult}{entry.transactionId ? ` · ERP txn ${entry.transactionId}` : ""}</p>
            <p>Posting actor: <strong>{dispatchAuditActorLabel(entry)}</strong></p>
            <details className="dispatch-audit-detail"><summary>View entry details</summary>{entry.lineId && <button type="button" onClick={() => setLogSourceId(String(entry.lineId))}>View current source bill</button>}<dl><div><dt>Sync ID</dt><dd>{entry.syncId || "—"}</dd></div><div><dt>Source GUID</dt><dd>{entry.sourceDoc || "—"}</dd></div><div><dt>Document</dt><dd>{entry.docType || "—"} · {entry.date || "—"} · {entry.client || "—"}</dd></div><div><dt>Rule</dt><dd>{entry.ruleResult || "—"}</dd></div><div><dt>Flags</dt><dd>{entry.flags?.map((flag) => `${flag.code}: ${flag.reason}`).join("; ") || "None"}</dd></div><div><dt>Override</dt><dd>{entry.overrideApplied ? `${entry.overrideField || "quantitySplits"} by ${entry.overriddenBy?.phone || entry.overriddenBy?.userId || entry.overriddenBy?.type || "reviewer"} at ${dateTime(entry.overrideAt)}` : "None"}</dd></div><div><dt>Resolved</dt><dd>{entry.resolved ? "Yes" : "No"}</dd></div><div><dt>ERP transaction</dt><dd>{entry.transactionId || "—"}</dd></div></dl>
              <pre>{JSON.stringify({ postingProvenance: entry.postingProvenance, actor: entry.actor, extractedFields: entry.extractedFields, overrideValue: entry.overrideValue, apiCall: entry.apiCall, apiResponse: entry.apiResponse }, null, 2)}</pre>
            </details></article>)}</div> : <EmptyState title="No matching processing log" copy="Try a different search or run a Tally sync." />}
          <details className="dispatch-sync-details"><summary>Sync details</summary>
          <div className="dispatch-card-head"><div><p>AUDIT TRAIL</p><h2>Bridge sync runs</h2></div><span>{data.runs.length} recent</span></div>
          {data.runs.length ? <div className="dispatch-activity-list">{data.runs.map((run) => <article key={run.id}>
            <i className={stateTone(run.status)} />
            <span><b>{run.status || "UNKNOWN"}</b><small>{run.syncId || "No sync ID"} · {dateTime(run.startedAt)}</small>{run.error ? <p>{run.error}</p> : null}</span>
            <dl><div><dt>Documents</dt><dd>{run.documentsRecorded ?? 0}</dd></div><div><dt>Lines</dt><dd>{run.linesRecorded ?? 0}</dd></div><div><dt>Max ALTERID</dt><dd>{run.maxAlterId ?? "—"}</dd></div></dl>
          </article>)}</div> : <EmptyState title="No sync activity yet" copy="Runs uploaded by the Windows bridge will be recorded here." />}
          <div className="dispatch-card-head"><div><p>REQUESTS</p><h2>Dashboard sync requests</h2></div></div>
          {data.commands.length ? <div className="dispatch-audit-list">{data.commands.map((command) => <article key={command.id}><time>{dateTime(command.requestedAt)}</time><b>{command.mode === "BACKFILL" ? "April backfill" : command.mode === "RECONCILIATION" ? "Full reconciliation" : "Incremental sync"}</b><span className={`dispatch-status ${stateTone(command.status)}`}>{stateLabel(command.status)}</span>{command.error ? <p>{command.error}</p> : null}</article>)}</div> : null}
          </details>
        </section> : null}

        {logSourceId && activeView === "activity" && <section className="dispatch-card"><div className="dispatch-card-head"><h2>Current source bill</h2><button type="button" onClick={() => setLogSourceId("")}>Close source bill</button></div><DispatchSource key={logSourceId} lineId={logSourceId} /></section>}

        {activeView === "setup" && admin ? <>
          <div className="dispatch-actions dispatch-entry-actions"><button type="button" onClick={() => requestSync("BACKFILL")} disabled={syncBusy || !connection}>Backfill from 1 April</button><button type="button" onClick={() => requestSync("RECONCILIATION")} disabled={syncBusy || !connection}>Full report-only reconciliation</button></div>
          <section className="dispatch-card dispatch-wide-card">
            <div className="dispatch-card-head"><div><p>WINDOWS CONNECTOR</p><h2>Connect the accounts computer</h2></div><span className={`dispatch-status ${connection && !connection.stale ? "success" : "warning"}`}>{connection && !connection.stale ? "BRIDGE CONNECTED" : setupReady ? "WAITING FOR BRIDGE" : "SETUP NEEDED"}</span></div>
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
        </> : null}
      </div>
    </main>
    {(resultNotice || actionMessage) && <dialog ref={resultDialog} className={`dispatch-result-dialog ${resultNotice?.tone || 'info'}`} aria-modal="true" aria-labelledby="dispatch-result-title" aria-describedby="dispatch-result-description" onCancel={() => { setResultNotice(null); setActionMessage(''); }}>
      <div className="dispatch-result-dialog-head"><span className="dispatch-result-symbol" aria-hidden="true">{resultNotice?.tone === 'success' ? '✓' : ['warning', 'error'].includes(resultNotice?.tone) ? '!' : 'i'}</span><button type="button" aria-label="Close result" onClick={() => { setResultNotice(null); setActionMessage(''); }}>×</button></div>
      <h2 id="dispatch-result-title">{resultNotice?.title || 'Entry updated'}</h2>
      {resultNotice?.voucherNumber && <p className="dispatch-result-document">{resultNotice.voucherNumber}{resultNotice.itemName ? ` · ${resultNotice.itemName}` : ''}</p>}
      <p id="dispatch-result-description">{resultNotice?.message || actionMessage}</p>
      {resultNotice?.issues?.length > 0 && <div className="dispatch-result-issues"><h3>What needs attention</h3><ul>{resultNotice.issues.map(issue => <li key={issue}>{issue}</li>)}</ul></div>}
      <div className="dispatch-result-dialog-actions"><button type="button" onClick={() => { setResultNotice(null); setActionMessage(''); }}>{['warning', 'error'].includes(resultNotice?.tone) ? 'Continue reviewing' : 'Done'}</button></div>
    </dialog>}
  </div>;
}
