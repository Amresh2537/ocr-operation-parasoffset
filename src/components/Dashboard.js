"use client";
import { canIgnoreEntry, isExcludedSource } from "@/lib/handled-source.mjs";
import IgnoreConfirmation from "@/components/IgnoreConfirmation";

// @refresh reset
// Remount during development edits so changed hook layouts/dependencies cannot
// reuse stale Fast Refresh state. Durable extraction progress lives on the server.

import { completedSummary, isCompletedWork, needsWork } from "@/lib/completed-work.mjs";
import { requestJson } from '@/lib/client-request.mjs';
import { createReadRequestDeduper, mergeQueueSnapshot, mergeWorkspaceSnapshot, workspaceUrlForView, queueRowsChanged, loadWorkspaceWithSummary } from '@/lib/workspace-refresh.mjs';

import { selectReviewCard, reviewSelectionIssue, suggestedReviewCardNumber } from "@/lib/erp-review-selection.mjs";
import { reviewerCardSuggestion } from "@/lib/reviewer-card-suggestion.mjs";
import { quantityUnitWarning } from "@/lib/quantity-unit.mjs";
import ErpRejectionPopup from "@/components/ErpRejectionPopup";
import ErpGroups from "@/components/ErpGroups";
import { prefetchLatestGroups } from '@/lib/group-prefetch.mjs';
import ErpJobCardSelect from "@/components/ErpJobCardSelect";
import GroupReview from "@/components/GroupReview";
import { groupReviewBlock, groupReviewGroups, groupReviewKey, groupConfirmationValid } from "@/lib/group-review.mjs";
import IssuePopup from '@/components/IssuePopup';
import { mappingWorkflow, workflowGroups, workflowCounts, workflowPriority } from "@/lib/mapping-workflow.mjs";
import { sourceReviewIssue, sourceReviewInputs } from '@/lib/review-flow.mjs';
import { rowIssues, warningIssues, issue, resolutionLines } from '@/lib/review-issues.mjs';

import { latestSaveResults, saveQueueMessage } from "@/lib/save-result-view.mjs";
import { jobNumberMatch, jobIdentityConflict } from "@/lib/job-number-review.mjs";
import { eligibleMachines, laminationSource, matchingMachineName, extractedQuantityWarning } from "@/lib/production-policy.mjs";
import { entryStatusFilters, entryMatchesStatus, savedHistory } from "@/lib/entry-history.mjs";
import { sourceOperationMissing, operationSelectionRequired, sourceProcessLabel, READINESS_VERSION } from "@/lib/source-operation.mjs";
import WorkflowFeedback from "@/components/WorkflowFeedback";
import { withWorkflowActivity, workflowActivity, documentWorkflow } from "@/lib/workflow-progress.mjs";
import Image from "next/image";
import AiConnections from "@/components/AiConnections";
import GroupAiCostSettings from "@/components/GroupAiCostSettings";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import { pdfViewPaths, pdfViewForPath } from "@/lib/pdf-navigation.mjs";
import { chooseMachine, chooseOperation, sourceJobNumber, repairExtractedJobName, repairExtractedProcess, repairKnownRegisterTerms } from "@/lib/production-auto-match";
import PdfPageViewer from "@/components/PdfPageViewer";
import PdfRowReference from "@/components/PdfRowReference";
import SidebarIcon from "@/components/SidebarIcon";
import LoginPage from "@/components/LoginPage";
import { rankOperationCandidates, suggestMissingSourceOperation } from "@/lib/operation-matcher.mjs";
import { dateFromEvidence, normalizeProductionDate, productionDateNeedsConfirmation } from "@/lib/production-date.mjs";
import { operationAvailability, hasJobNumber, matchesJobNumber } from "@/lib/job-card-match.mjs";
import { productionRowTitle, sourcePdfOptions, suppliedProductionFiles, suppliedSourceSpecs, jsonOnlySource } from "@/lib/production-view.mjs";
import { approvedSaveRows, saveBlock } from "@/lib/save-eligibility.mjs";
import { bulkReviewEligibility } from "@/lib/bulk-review.mjs";
import { headerShift, rankMachineCandidates, suggestProductionMachine } from "@/lib/machine-matcher.mjs";
import { scopedMatchingSkills } from "@/lib/learned-rules.mjs";
import { writeModeBadge, liveModeEnabled, LIVE_MODE_OFF } from "@/lib/write-mode.mjs";
import { uniqueErpOptions } from "@/lib/unique-erp-options.mjs";
import SaveReport from "@/components/SaveReport";
import LearnedRules from "@/components/LearnedRules";
import { canRetryExtraction } from "@/lib/extraction-policy";
import { driveFolderLink, scannedDriveFolders } from "@/lib/drive-folder-selection.mjs";
import { extractionStatus } from "@/lib/extraction-status.mjs";
import { extractionAttemptKey, nextAutomaticExtraction } from "@/lib/auto-extraction.mjs";
import { startAutomaticDriveScan } from "@/lib/automatic-drive-scan.mjs";

const emptySkills = { readingInstructions: "", matchingInstructions: "", machineAliases: "", operationAliases: "" };
const initial = { configured: {}, skills: emptySkills, files: [], entries: [], stats: { queued: 0, extracting: 0, extracted: 0, duplicate: 0, failed: 0 } };
const editableFields = [
  ["jobNumber", "PDF Job No.", "number"], ["clientName", "Client", "text"], ["jobName", "Job name", "text"],
  ["jobNameSearch", "ERP search name (Roman)", "text"],
  ["reference", "Reference / component", "text"], ["sourceMachineName", "PDF machine", "text"], ["shift", "Shift", "text"],
  ["processType", "Process", "text"], ["colour", "Colour", "text"], ["printSpec", "Print specification", "text"],
  ["workDate", "Work date", "date"], ["quantity", "Completed quantity", "number"], ["unit", "PDF unit", "text"],
  ["side", "Side", "text"], ["operator", "Operator", "text"],
];
const extractionFields = editableFields.filter(([key]) => !["quantity", "operator"].includes(key));

function reviewLookupMessage(error, target) {
  if (error?.code !== 'REQUEST_TIMEOUT') return error.message;
  if (target === 'Job Card search') return 'ERP Job Card search timed out. Use Find Job Card again or search for the exact JC number. No mapping was confirmed.';
  if (target === 'operation options') return 'ERP operation options timed out. Select the Job Card again to reload its operations. No mapping was confirmed.';
  return 'ERP machine list timed out. Reopen this review to reload the machines. No mapping was confirmed.';
}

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

const effectiveJobCard = (entry) => entry.jobCardNumber || entry.autoReadiness?.suggestedJobCardNumber || "";
const effectiveMachine = (entry) => entry.sourceMachineName || entry.machineName || "";
const displayMachine = (entry) => effectiveMachine(entry) || "Machine not captured";
const normalizedText = (value) => String(value || "").trim().toLocaleLowerCase();
const displayModel = (value) => value === "gpt-5.6-luna" ? "GPT-5.6 Luna" : String(value || "Not configured");
const entryFileName = (entry) => String(entry.fileName || "Unknown PDF");
const entryPageNumber = (entry) => Number(entry.page) || 0;
const entryRowNumber = (entry) => Number(String(entry.sourceRow || "").match(/\b(?:Row|Job)\s*(\d+)\b/i)?.[1]) || Number(entry.rowIndex ?? 0) + 1;

function matchesConfidence(entry, filter) {
  const confidence = Number(entry.extractionConfidence) || 0;
  if (filter === "high") return confidence >= 90;
  if (filter === "medium") return confidence >= 75 && confidence < 90;
  if (filter === "low") return confidence < 75;
  return true;
}
function saveWarningDialog(row) {
  const problems = warningIssues(row.pendingSaveWarnings || []);
  if (row.overQuantity?.excessQty > 0) problems.unshift(issue('qty_over_pending', 'Approve excess quantity', `Qty ${row.overQuantity.completedQty}, pending ${row.overQuantity.pendingQty}, excess ${row.overQuantity.excessQty}`, 'CONFIRM', { pendingQty: row.overQuantity.pendingQty, excessQty: row.overQuantity.excessQty }));
  return { mode: 'save_confirmation', row, problems };
}

export default function Dashboard({ session }) {
  const router = useRouter();
  const cardSearchSequence = useRef(0);
  const reviewSequence = useRef(0);
  const [data, setData] = useState(() => ({ ...initial, configured: { erpLoggedIn: Boolean(session), erpAdmin: Boolean(session?.admin) } }));
  const [fullWorkspaceLoaded, setFullWorkspaceLoaded] = useState(false);
  const [workspaceSummaryLoaded, setWorkspaceSummaryLoaded] = useState(false);
  const currentWorkspaceReady = useRef(false);
  const [sessionExpired, setSessionExpired] = useState(!session);
  const [signingOut, setSigningOut] = useState(false);
  const activeView = pdfViewForPath(usePathname());
  const [fullWorkspaceRequested, setFullWorkspaceRequested] = useState(() => workspaceUrlForView(activeView) === '/api/imports');
  const navigateView = view => window.history.pushState(null, '', pdfViewPaths[view]);
  const [menuSearch, setMenuSearch] = useState("");
  const [erpRejection, setErpRejection] = useState(null);
  const [ignoreTarget, setIgnoreTarget] = useState(null);
  const shownRejections = useRef(new Set());
  const rejectionOpen = useRef(false);
  const warningOpen = useRef(false);
  const shownSaveWarnings = useRef(new Set());
  const queueSnapshotSeen = useRef(false);
  const [queueRevision, setQueueRevision] = useState(0);
  const [selectedFileId, setSelectedFileId] = useState("");
  const [selectedBulkIds, setSelectedBulkIds] = useState([]);
  const [bulkReviewNote, setBulkReviewNote] = useState("");
  const [saveResults, setSaveResults] = useState([]);
  const [statusFilter, setStatusFilter] = useState("all");
  const loadSequence = useRef(0);
  const [importFileIds, setImportFileIds] = useState({});
  const [importPages, setImportPages] = useState({});
  const [importReport, setImportReport] = useState([]);
  const [issueDialog, setIssueDialog] = useState(null);
  const [annotationDraft, setAnnotationDraft] = useState({});
  const [driveLink, setDriveLink] = useState("");
  const [documentDriveLink, setDocumentDriveLink] = useState(null);
  const [busy, setBusy] = useState(false);
  const [activity, setActivity] = useState("");
  const [queueLoading, setQueueLoading] = useState(true);
  const initialQueueLoading = queueLoading && !workspaceSummaryLoaded;
  const foregroundLoad = useRef(0);
  const [documentBusy, setDocumentBusy] = useState(false);
  const [documentActivity, setDocumentActivity] = useState("");
  const [bulkProgress, setBulkProgress] = useState(null);
  const [message, setMessage] = useState("");
  const [loginOpen, setLoginOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [selected, setSelected] = useState(null);
  const [pageOperation, setPageOperation] = useState(null);
  const [draft, setDraft] = useState({});
  const [reviewError, setReviewError] = useState("");
  const [cardSearchMessage, setCardSearchMessage] = useState("");
  const [manualCardSearch, setManualCardSearch] = useState("");
  const [readinessBusy, setReadinessBusy] = useState(false);
  const [workflowFilter, setWorkflowFilter] = useState("all");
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
  const machineCatalog = useRef([]);
  const machineReadSequence = useRef(0);
  const [machinesLoading, setMachinesLoading] = useState(false);
  const [machinesError, setMachinesError] = useState('');
  const [skillsDraft, setSkillsDraft] = useState(null);
  const [workspaceRevision, setWorkspaceRevision] = useState(0);
  const extractionRequest = useRef(false);
  const automaticAttempts = useRef(new Set());
  const automaticRetryAfter = useRef(0);
  const [automaticFile, setAutomaticFile] = useState(null);
  const [extractionError, setExtractionError] = useState("");
  const latestFiles = useRef(data.files);
  useEffect(() => { latestFiles.current = data.files; }, [data.files]);
  const [driveScanStatus, setDriveScanStatus] = useState("");
  const driveScanRunning = useRef(false);
  const [sharedRead] = useState(() => createReadRequestDeduper(requestJson));
  const [workspaceLoadError, setWorkspaceLoadError] = useState('');
  const driveFolders = [...new Set([...(data.configured.driveFolders || []), ...scannedDriveFolders(data.files)])];
  const documentFetchLink = documentDriveLink ?? driveFolderLink(driveLink) ?? driveFolders[0] ?? "";
  const automaticDriveFolder = driveFolderLink(documentFetchLink);

  const jsonCall = useCallback(async (url, options) => {
    try {
      return await sharedRead(url, options);
    } catch (error) {
      if (error.status === 401) {
        setSessionExpired(true);
        setData(initial);
        window.location.replace("/");
      }
      throw error;
    }
  }, [sharedRead]);

  const workspaceUrl = workspaceUrlForView(activeView, fullWorkspaceRequested);
  const currentWorkspaceUrl = useRef(workspaceUrl);
  const refresh = useCallback(async ({ silent = false } = {}) => {
    if (currentWorkspaceUrl.current !== workspaceUrl) return;
    const ticket = ++loadSequence.current;
    if (!silent) setQueueLoading(true);
    const loadingTicket = silent ? null : ++foregroundLoad.current;
    try {
      const body = await jsonCall(workspaceUrl, { cache: "no-store", timeoutMs: 90_000 });
      if (ticket === loadSequence.current && currentWorkspaceUrl.current === workspaceUrl) {
        if (workspaceUrl === '/api/imports') setFullWorkspaceLoaded(true);
        setWorkspaceSummaryLoaded(true);
        setData(current => mergeWorkspaceSnapshot(current, body, workspaceUrl));
        setWorkspaceLoadError('');
      }
      return body;
    } catch (error) {
      if (ticket === loadSequence.current && currentWorkspaceUrl.current === workspaceUrl) setWorkspaceLoadError(error.message);
      throw error;
    } finally { if (loadingTicket !== null && loadingTicket === foregroundLoad.current) setQueueLoading(false); }
  }, [jsonCall, workspaceUrl]);
  const latestRefresh = useRef(refresh);
  useEffect(() => { latestRefresh.current = refresh; }, [refresh]);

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
      await refresh({ silent: true });
      if (!silent || totals.checked) setMessage(`ERP readiness complete: ${totals.checked} checked · ${totals.ready} ready · ${totals.warning} warnings · ${totals.review} review required${remaining ? ` · ${remaining} remaining` : ""}.`);
    } catch (error) {
      setMessage(`ERP readiness failed: ${error.message}`);
    } finally {
      readinessRunning.current = false;
      setReadinessBusy(false);
    }
  }, [refresh, jsonCall, setReadinessBusy, setMessage]);

  useEffect(() => {
    if (!session) return;
    const expire = () => {
      setSessionExpired(true);
      setData(initial);
    };
    // Long-lived sessions exceed the browser's maximum timeout duration.
    let timeout;
    const checkExpiry = () => {
      const remaining = session.expiresAt - Date.now();
      if (remaining <= 0) expire();
      else timeout = window.setTimeout(checkExpiry, Math.min(remaining, 2_147_483_647));
    };
    checkExpiry();
    return () => window.clearTimeout(timeout);
  }, [session]);

  useEffect(() => {
    let active = true;
    currentWorkspaceUrl.current = workspaceUrl;
    const controller = new AbortController();
    const ticket = ++loadSequence.current;
    const loadingTicket = ++foregroundLoad.current;
    queueMicrotask(() => {
      if (active) {
        // Navigation during the first full read must not abort it and restart
        // the same expensive query when the user returns to another tab.
        if (workspaceUrl === '/api/imports') setFullWorkspaceRequested(true);
        setQueueLoading(true);
        setWorkspaceLoadError('');
        setMessage("");
      }
    });
    const googleResult = new URLSearchParams(window.location.search).get("google");
    const googleMessages = {
      connected: "Google Drive is now connected for every device.", denied: "Google Drive permission was not granted.",
      "config-error": "Google OAuth configuration is incomplete.", "callback-error": "Google sign-in could not be completed.",
      "erp-required": "Sign in to Paras ERP before configuring Google Drive.",
      "admin-required": "Only a configured ERP administrator can manage the shared Google Drive connection.",
    };
    if (googleMessages[googleResult]) {
      queueMicrotask(() => { if (active) setMessage(googleMessages[googleResult]); });
      window.history.replaceState({}, "", window.location.pathname);
    }
    const loadInitialWorkspace = async () => {
      // Make documents, connection state and counts usable before transferring
      // the full review/audit history. Both reads share this navigation lifetime.
      if (!currentWorkspaceReady.current) {
        return loadWorkspaceWithSummary(
          url => requestJson(url, { cache: 'no-store', signal: controller.signal,
            timeoutMs: 90_000 }),
          summary => {
            if (active && ticket === loadSequence.current) {
              setData(current => mergeQueueSnapshot(current, summary));
              setWorkspaceSummaryLoaded(true);
              currentWorkspaceReady.current = true;
            }
          },
          workspaceUrl,
        );
      }
      return requestJson(workspaceUrl, { cache: "no-store", signal: controller.signal, timeoutMs: 90_000 });
    };
    loadInitialWorkspace()
      .then((body) => {
        if (active && ticket === loadSequence.current) {
          if (workspaceUrl === '/api/imports') setFullWorkspaceLoaded(true);
          setWorkspaceSummaryLoaded(true);
          setWorkspaceLoadError('');
          currentWorkspaceReady.current = true;
          setData(current => mergeWorkspaceSnapshot(current, body, workspaceUrl));
        }
      })
      .catch((error) => {
        if (!active || error.name === "AbortError") return;
        if (error.status === 401) {
          setSessionExpired(true);
          setData(initial);
          window.location.replace("/");
        } else { setWorkspaceLoadError(error.message); }
      }).finally(() => { if (active && loadingTicket === foregroundLoad.current) setQueueLoading(false); });
    return () => { active = false; controller.abort(); };
  }, [workspaceUrl]);

  useEffect(() => {
    const unchecked = data.entries.some((entry) => entry.status === "PENDING_REVIEW" && entry.autoReadiness?.version !== READINESS_VERSION);
    if (data.configured?.erpLoggedIn && unchecked) queueMicrotask(() => runReadiness(true));
  }, [data.configured?.erpLoggedIn, data.entries, runReadiness]);

  useEffect(() => {
    if (sessionExpired || busy || documentBusy || extractionRequest.current || Date.now() < automaticRetryAfter.current) return;
    const file = nextAutomaticExtraction(data.files, data.configured, automaticAttempts.current);
    if (!file) return;
    const key = extractionAttemptKey(file);
    extractionRequest.current = true;
    automaticAttempts.current.add(key);
    // Keep automatic extraction independent of blocking workflow overlays.
    Promise.resolve().then(async () => {
      setAutomaticFile(file);
      setExtractionError("");
      try {
        await jsonCall(`/api/imports/${file.id}/extract`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ automatic: true }),
        });
        setWorkspaceRevision(value => value + 1);
      } catch (error) {
        if (error.status === 409) {
          automaticAttempts.current.delete(key);
          automaticRetryAfter.current = Date.now() + 5000;
        } else if (error.status !== 401) setExtractionError(`${file.name}: ${error.message}`);
      } finally {
        // Refresh before releasing the client guard: stale QUEUED state must
        // never schedule a second request for a just-completed file.
        await refresh({ silent: true }).catch(() => {});
        extractionRequest.current = false;
        setAutomaticFile(null);
      }
    });
  }, [data.files, data.configured, busy, documentBusy, sessionExpired, jsonCall, refresh, automaticFile]);

  useEffect(() => {
    if (sessionExpired || !data.configured.erpLoggedIn) return;
    let stopped = false;
    let polling = false;
    let nextPollAt = 0;
    const poll = async () => {
      if (polling || stopped || Date.now() < nextPollAt) return;
      const activeWork = latestFiles.current.some(file => ['QUEUED', 'EXTRACTING'].includes(file.status));
      if (!activeWork && typeof document !== 'undefined' && document.hidden) return;
      polling = true;
      // Active extraction keeps its five-second progress cadence. An idle
      // workspace needs only one discovery read per minute.
      nextPollAt = Date.now() + (activeWork ? 5000 : 60000);
      try {
        const snapshot = await jsonCall("/api/imports?entries=queue", { cache: "no-store" });
        if (!stopped) {
          setData(current => mergeQueueSnapshot(current, snapshot));
          const finished = queueRowsChanged(latestFiles.current, snapshot.files);
          // Our worker refreshes its result in finally. Polls only need a full
          // reload for work completed by another tab/user.
          if (finished && !extractionRequest.current) { await refresh({ silent: true }); setWorkspaceRevision(value => value + 1); }
        }
      } catch { /* A transient poll failure leaves the current queue visible. */ }
      finally { polling = false; }
    };
    const interval = window.setInterval(poll, 5000);
    return () => { stopped = true; window.clearInterval(interval); };
  }, [sessionExpired, data.configured.erpLoggedIn, jsonCall, refresh]);

  useEffect(() => {
    if (sessionExpired || !data.configured.erpLoggedIn || !data.configured.mongodb || !(data.configured.googleConnected || data.configured.driveAuth) || !automaticDriveFolder) return;
    return startAutomaticDriveScan(async signal => {
      if (driveScanRunning.current) return;
      driveScanRunning.current = true;
      try {
        const body = await jsonCall("/api/drive/scan", { timeoutMs: 120_000, signal, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ driveLink: automaticDriveFolder }) });
        if (signal.aborted) return;
        setDriveScanStatus(`Last automatic check: ${new Date(body.checkedAt).toLocaleTimeString('en-IN')} · ${body.added} new PDFs.`);
        await latestRefresh.current({ silent: true }).catch(() => {});
      } finally { driveScanRunning.current = false; }
    }, { onError: error => setDriveScanStatus(`Automatic PDF check failed: ${error.message}. Next check in 5 minutes.`) });
  }, [sessionExpired, data.configured.erpLoggedIn, data.configured.mongodb, data.configured.googleConnected, data.configured.driveAuth, automaticDriveFolder, jsonCall]);

  async function run(url, options, closeReview = false, backgroundRefresh = false) {
    const isDocumentAction = documentWorkflow(url);
    const setActionBusy = isDocumentAction ? setDocumentBusy : setBusy;
    const setActionActivity = isDocumentAction ? setDocumentActivity : setActivity;
    setActionBusy(true);
    setMessage("");
    return withWorkflowActivity(workflowActivity(url), async () => {
      try {
        const body = await jsonCall(url, options);
        setMessage(body.message || "Done.");
        // Confirm & save immediately queues the approved row. A full listing
        // here races that request for Mongo connections and is repeated by
        // enqueueSave. The durable queue poll reconciles this row instead.
        if (!backgroundRefresh) {
          const update = refresh({ silent: true }).catch(() => {
            setMessage(`${body.message || 'Action completed.'} Queue refresh is delayed; background polling will update it.`);
          });
          if (url !== '/api/entries/save-queue') await update;
        }
        setWorkspaceRevision(value => value + 1);
        if (closeReview) setSelected(null);
        return body;
      } catch (error) {
        if (error.status === 401) {
          return;
        }
        if (/\/api\/entries\//.test(url)) {
          setMessage(error.message || 'This row is pending. Check the current values and try again.');
          if (selected) setReviewError(error.message);
        } else setMessage(error.message);
        throw error;
      } finally { setActionBusy(false); }
    }, setActionActivity);
  }

  async function saveRow(id) {
    if (!liveModeEnabled(configured.pdfWriteMode)) return setMessage(LIVE_MODE_OFF);
    const row = data.entries.find(entry => entry.id === id);
    if (row?.saveQueue?.status === 'CONFIRMATION_REQUIRED') {
      const detail = await jsonCall(`/api/entries/groups?rowId=${id}`, { cache: 'no-store' });
      warningOpen.current = true; setIssueDialog(saveWarningDialog(detail.row)); return;
    }
    if (row && isCompletedWork(row)) { await refresh({ silent: true }); return; }
    const blocked = saveBlock(row);
    if (blocked) { openReview(row); setReviewError(blocked.reason); return; }
    return enqueueSave(id);
  }

  async function enqueueSave(id) {
    setBusy(true);
    try {
      const result = await jsonCall("/api/entries/save-queue", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: [id], directSave: true }) });
      setSaveResults(previous => latestSaveResults([...result.results, ...previous]));
      if (result.queued) setQueueRevision(value => value + 1);
      setMessage(saveQueueMessage(result.results));
      setData(current => ({ ...current, entries: current.entries.map(entry => entry.id === id && result.queued ? { ...entry, saveQueue: { status: "QUEUED", jobId: result.results[0].jobId } } : entry) }));
      if (!result.queued) refresh({ silent: true }).catch(() => {});
    } catch (error) {
      setMessage(error.message || 'Save request could not complete. Check queue status before retrying.');
      throw error;
    } finally { setBusy(false); }
  }

  useEffect(() => {
    if (!session || !data.configured?.erpLoggedIn || !liveModeEnabled(data.configured?.pdfWriteMode)) return;
    let stopped = false;
    let polling = false;
    let hasActiveQueue = true;
    let hadActiveQueue = false;
    const poll = async () => {
      if (polling || stopped || !hasActiveQueue) return;
      polling = true;
      try {
        const snapshot = await jsonCall("/api/entries/save-queue", { cache: "no-store" });
        if (stopped) return;
        const latestResults = latestSaveResults(snapshot.results, snapshot.entries);
        // A reload restores durable status, not old modal notifications. New
        // outcomes during this session still prompt; existing holds stay visible
        // on their rows and open through the explicit Save/Fix action.
        if (!queueSnapshotSeen.current) {
          for (const result of snapshot.results) {
            if (result.status === 'ERP_REJECTED') shownRejections.current.add(result.jobId);
            if (result.status === 'CONFIRMATION_REQUIRED') shownSaveWarnings.current.add(result.jobId);
          }
          queueSnapshotSeen.current = true;
        }
        if (activeView !== 'by-group' && !rejectionOpen.current) {
          const rejected = latestResults.find(result => result.status === 'ERP_REJECTED' && !shownRejections.current.has(result.jobId));
          if (rejected) {
            shownRejections.current.add(rejected.jobId);
            const detail = await jsonCall(`/api/entries/groups?rowId=${rejected.id}`, { cache: 'no-store' });
            if (!stopped) { rejectionOpen.current = true; setErpRejection(detail.row); }
          }
        }
        if (!warningOpen.current && !rejectionOpen.current) {
          const waiting = latestResults.find(result => result.status === 'CONFIRMATION_REQUIRED' && !shownSaveWarnings.current.has(result.jobId));
          if (waiting) {
            const detail = await jsonCall(`/api/entries/groups?rowId=${waiting.id}`, { cache: 'no-store' });
            shownSaveWarnings.current.add(waiting.jobId);
            if (!stopped && !detail.row.attemptId && detail.row.pendingSaveWarningToken) { warningOpen.current = true; setIssueDialog(saveWarningDialog(detail.row)); }
          }
        }
        const finishedQueue = hadActiveQueue && snapshot.active === 0;
        hadActiveQueue = snapshot.active > 0;
        hasActiveQueue = snapshot.active > 0;
        setSaveResults(latestResults);
        const feedback = saveQueueMessage(latestResults);
        setMessage(current => latestResults.some(row => row.status === "CONFIRMATION_REQUIRED") || /^(Save queue recorded|Save queue:)/.test(current) ? feedback : current);
        const activeBatch = snapshot.batches.find(batch => batch.completed < batch.total);
        setBulkProgress(activeBatch ? { completed: activeBatch.completed, total: activeBatch.total } : null);
        setData(current => ({ ...current, entries: current.entries.map(entry => {
          const persisted = snapshot.entries.find(row => row.id === entry.id);
          return persisted ? { ...entry, ...persisted } : entry;
        }) }));
        if (finishedQueue) await refresh({ silent: true });
        if (snapshot.active) await jsonCall("/api/entries/save-queue", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "resume" }) });
      } catch (error) { if (!stopped) setMessage(`Save queue status unavailable: ${error.message}`); }
      finally { polling = false; }
    };
    poll();
    const interval = setInterval(poll, 2500);
    return () => { stopped = true; clearInterval(interval); };
  }, [session, data.configured?.erpLoggedIn, data.configured?.pdfWriteMode, jsonCall, activeView, queueRevision, refresh]);

  useEffect(() => {
    if (!/^(Already entered|Already saved|Saved and verified)/.test(message)) return;
    const timer = window.setTimeout(() => setMessage(""), 8000);
    return () => window.clearTimeout(timer);
  }, [message]);

  async function importSuppliedJson() {
    if (!window.confirm("I checked each selected source PDF and confirm the entered page counts. Protected rows will be listed and skipped; existing rows are backed up before replacement.")) return;
    const sourceChecks = Object.fromEntries(suppliedSourceSpecs.map(spec => [spec.document, { pageCount: Number(importPages[spec.document]), rowCount: spec.rows, confirmed: true }]));
    const body = await run("/api/imports/pre-extracted", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fileIds: importFileIds, sourceChecks }) });
    setImportReport(body?.results || []);
  }

  async function signOut() {
    setSigningOut(true);
    setMessage("");
    try {
      await jsonCall("/api/erp/auth/logout", { method: "POST" });
      // The authenticated dashboard and login screen share the `/` route.
      // A full replacement forces a fresh server render and prevents Back
      // from showing the previous authenticated client state.
      window.location.replace("/");
    } catch (error) {
      setMessage(`Sign out failed: ${error.message}`);
      setSigningOut(false);
    }
  }

  function scan(event) {
    event.preventDefault();
    run("/api/drive/scan", { timeoutMs: 30_000, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ driveLink }) }).catch(() => {});
  }

  function fetchNewPdfs() {
    const folder = driveFolderLink(documentFetchLink);
    if (!folder) return setMessage("Enter a valid Google Drive folder link to fetch new PDFs.");
    if (driveScanRunning.current) return setMessage("A PDF folder check is already running.");
    driveScanRunning.current = true;
    run("/api/drive/scan", { timeoutMs: 120_000, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ driveLink: folder }) }).catch(() => {}).finally(() => { driveScanRunning.current = false; });
  }

  function processNext() {
    const next = data.files.find((file) => file.status === "QUEUED" && !jsonOnlySource(file));
    if (!next) return setMessage("No queued PDF is available for extraction.");
    run(`/api/imports/${next.id}/extract`, { method: "POST" }).catch(() => {});
  }

  function ignoreSource(source, { document = false, closeReview = false } = {}) {
    setIgnoreTarget({ source, document, closeReview });
  }

  function reextractFile(file) {
    if (file.storageCompactedAt) return;
    if (jsonOnlySource(file)) return setMessage("Use supplied JSON for this PDF. AI extraction is disabled.");
    const confirmed = window.confirm(`Re-extract ${file.name}?\n\nThis will use the selected AI provider's tokens. Pending rows will be refreshed; ignored, cancelled, rejected, matched and ERP-progress rows will be preserved.`);
    if (!confirmed) return;
    run(`/api/imports/${file.id}/extract`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reextract: true }),
    }).catch(() => {});
  }

  function saveSkills(event) {
    event.preventDefault();
    run("/api/workspace-skills", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(skillsDraft || data.skills || emptySkills),
    }).then(() => setSkillsDraft(null)).catch(() => {});
  }

  async function sendOtp() {
    await run("/api/erp/auth/send-otp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone }) });
  }

  async function verifyOtp() {
    const needsGoogleSetup = configured.erpAdmin && configured.googleOAuth && !configured.googleConnected && !configured.driveAuth;
    await run("/api/erp/auth/verify-otp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ otp }) });
    setOtp("");
    setLoginOpen(false);
    if (needsGoogleSetup) router.push("/api/auth/google");
    else router.replace("/choose-mode");
  }

  function openReview(sourceEntry) {
    if (sourceEntry && isCompletedWork(sourceEntry)) { setMessage("Already saved. Open Save Report for history."); return; }
    if (sourceEntry && isExcludedSource(sourceEntry)) { setMessage(`This entry is ${sourceEntry.status.toLowerCase()} and already handled. Open Save Report for history.`); return; }
    reviewSequence.current += 1;
    cardSearchSequence.current += 1;
    // Repair older imported rows at review time too, so users do not need to
    // re-import a PDF just to recover a labelled Job Name split across fields.
    const entry = repairKnownRegisterTerms(repairExtractedProcess(repairExtractedJobName(sourceEntry)));
    const nextDraft = Object.fromEntries(editableFields.map(([key]) => [key, entry[key] ?? ""]).concat([
      ["jobCardKey", entry.jobCardKey ?? entry.autoReadiness?.suggestedJobCardKey ?? ""],
      ["jobCardNumber", entry.jobCardNumber ?? entry.learnedRuleSuggestions?.jobCardNumber ?? entry.autoReadiness?.suggestedJobCardNumber ?? ""],
      ["selectedOperationId", entry.selectedOperationId ?? entry.autoReadiness?.suggestedOperationId ?? ""],
      ["actualMachineId", entry.actualMachineId ?? entry.learnedRuleSuggestions?.machineId ?? entry.autoReadiness?.suggestedMachineId ?? ""], ["remarks", entry.remarks || defaultRemarks(entry)],
      ["reviewNote", entry.reviewNote || "PDF page and ERP mapping confirmed."],
      ["learnedRuleSuggestions", entry.learnedRuleSuggestions || {}],
      ["previousJobCardNumber", entry.jobCardNumber || entry.autoReadiness?.suggestedJobCardNumber || entry.learnedRuleSuggestions?.jobCardNumber || ""],
      ["previousJobCardKey", entry.jobCardKey || entry.autoReadiness?.suggestedJobCardKey || ""],
    ]));
    nextDraft.jobCardSelectionConfirmed = Boolean(entry.reviewed && entry.jobCardNumber);
    nextDraft.operationSelectionManual = Boolean(entry.reviewed && entry.selectedOperationId);
    nextDraft.jobNumberMatchConfirmed = false;
    nextDraft.conflictResolutionNote = entry.jobIdentityResolution?.note || '';
    nextDraft.sourceOperationMissing = sourceOperationMissing(entry);
    nextDraft.operationConfirmedByReviewer = entry.operationConfirmedByReviewer || false;
    if (nextDraft.sourceOperationMissing) {
      nextDraft.processType = entry.pageOperationReview?.operationName || entry.autoReadiness?.inferredOperation?.name || "";
      if (!nextDraft.operationConfirmedByReviewer && !entry.autoReadiness?.inferredOperation) nextDraft.selectedOperationId = "";
    }
    nextDraft.workDate = normalizeProductionDate(entry.workDate) || dateFromEvidence(entry.rawText) || "";
    nextDraft.shift = entry.shift || headerShift(entry.rawText) || "Day";
    const visibleJobNumber = sourceJobNumber(entry);
    if (visibleJobNumber && Number(nextDraft.jobNumber) !== visibleJobNumber) {
      nextDraft.jobNumber = visibleJobNumber;
      nextDraft.jobCardNumber = "";
      nextDraft.jobCardKey = "";
      nextDraft.jobCardSelectionConfirmed = false;
      nextDraft.selectedOperationId = "";
      nextDraft.actualMachineId = "";
    }
    if (!Number(nextDraft.jobNumber) && !entry.reviewed) {
      nextDraft.jobCardNumber = '';
      nextDraft.jobCardKey = '';
      nextDraft.jobCardSelectionConfirmed = false;
      nextDraft.selectedOperationId = '';
    }
    if (!entry.reviewed) {
      // Readiness is a cached suggestion, never a confirmed review selection.
      Object.assign(nextDraft, selectReviewCard(nextDraft, null));
    }
    // The visible page/header process is more specific than the document's
    // broad filename category (for example, FOLDING inside binding-2-v2.pdf).
    nextDraft.reviewSequence = reviewSequence.current;
    setSelected(entry);
    setDraft(nextDraft);
    setReviewError("");
    setCardSearchMessage("");
    setManualCardSearch("");
    setCards([]);
    machineReadSequence.current++;
    machineCatalog.current = [];
    setMachinesError('');
    setMachinesLoading(false);
    setOptions({ card: null, operations: [], machines: [] });
    if (configured.erpLoggedIn) loadMachines(nextDraft);
    if (configured.erpLoggedIn && (nextDraft.jobNumber || nextDraft.jobNameSearch || nextDraft.jobName)) findCards(nextDraft, entry.fileName);
  }

  async function findCards(source = draft, filename = selected?.fileName) {
    const requestSequence = ++cardSearchSequence.current;
    const currentReview = reviewSequence.current;
    const lookup = String(source.jobNumber || source.jobNameSearch || source.jobName || "").trim();
    if (!lookup) return setMessage("Enter a PDF Job No. or Job Name.");
    setBusy(true);
    setReviewError("");
    setCardSearchMessage(`Finding ERP Job Card recommendations for “${lookup}”…`);
    try {
      const params = new URLSearchParams({ search: lookup });
      if (source.jobName) params.set("jobName", source.jobName);
      if (source.jobNameSearch) params.set("jobNameSearch", source.jobNameSearch);
      if (source.clientName) params.set("clientName", source.clientName);
      if (source.previousJobCardNumber) params.set('previousJobCardNumber', source.previousJobCardNumber);
      if (source.previousJobCardKey) params.set('previousJobCardKey', source.previousJobCardKey);
      if (source.reference) params.set("reference", source.reference);
      if (source.processType) params.set("processType", source.processType);
      if (source.workDate) params.set("workDate", source.workDate);
      const body = await jsonCall(`/api/erp/job-cards?${params.toString()}`, { cache: "no-store", timeoutMs: 120_000 });
      if (requestSequence !== cardSearchSequence.current || currentReview !== reviewSequence.current) return;
      setOptions(value => ({ ...value, card: null, operations: [] }));
      setCards(body.cards);
      const match = reviewerCardSuggestion(body, source);
      const recommendation = match
        ? `JC ${match.jobCardNumber} selected by default${match.score != null ? ` · ${Math.round(Number(match.score) * 100)}% text match` : ''}. Check it against the PDF; you can change it before saving.`
        : 'Compare the suggestions below and choose the correct card.';
      const resultMessage = body.cards.length
        ? `${recommendation}${body.matchReason ? ` ${body.matchReason}` : ''}${body.aiNote ? ` ${body.aiNote}` : ''}`
        : `No ERP Job Card matches found.${body.matchReason ? ` ${body.matchReason}` : ''}${body.aiNote ? ` ${body.aiNote}` : ''}`;
      setMessage(resultMessage);
      setCardSearchMessage(resultMessage);
      if (match) {
        const next = selectReviewCard(source, match);
        setDraft(next);
        await loadOptions(match.jobCardNumber, next, filename);
      } else {
        setDraft(value => selectReviewCard(value, null));
      }
    } catch (error) { if (requestSequence === cardSearchSequence.current && currentReview === reviewSequence.current) { const message = reviewLookupMessage(error, 'Job Card search'); setMessage(message); setReviewError(message); setCardSearchMessage(message); } }
    finally { if (requestSequence === cardSearchSequence.current && currentReview === reviewSequence.current) setBusy(false); }
  }

  async function searchCardsManually(text) {
    const query = text.trim();
    if (!query || !configured.erpLoggedIn) return;
    const currentReview = ++reviewSequence.current;
    const requestSequence = ++cardSearchSequence.current;
    setDraft(value => ({ ...value, reviewSequence: currentReview }));
    setBusy(true);
    setReviewError("");
    setCardSearchMessage(`Searching ERP for “${query}”…`);
    try {
      const params = new URLSearchParams({ search: query, manual: '1' });
      for (const key of ['jobNumber', 'jobName', 'jobNameSearch', 'clientName', 'reference', 'processType']) {
        if (draft[key]) params.set(key, draft[key]);
      }
      const body = await jsonCall(`/api/erp/job-cards?${params}`, { cache: 'no-store', timeoutMs: 120_000 });
      if (requestSequence !== cardSearchSequence.current || currentReview !== reviewSequence.current) return;
      setCards(current => {
        const selectedCard = draft.jobCardSelectionConfirmed ? current.find(card => card.cardKey === draft.jobCardKey) : null;
        return selectedCard && !body.cards.some(card => card.cardKey === selectedCard.cardKey) ? [...body.cards, selectedCard] : body.cards;
      });
      if (!draft.jobCardSelectionConfirmed) {
        setDraft(value => ({ ...selectReviewCard(value, null), previousJobCardNumber: '', previousJobCardKey: '' }));
        setOptions(value => ({ ...value, card: null, operations: [] }));
      }
      setCardSearchMessage(body.cards.length
        ? `${body.total ?? body.cards.length} ERP Job Cards found for “${query}”.${body.total > body.cards.length ? ` Showing the first ${body.cards.length}; type more to narrow the search.` : ''} Choose a card from the dropdown to load its operations.`
        : `No ERP Job Cards found for “${query}”. Try another JC number, job name or party.`);
    } catch (error) {
      if (requestSequence === cardSearchSequence.current && currentReview === reviewSequence.current) {
        const message = reviewLookupMessage(error, 'Job Card search'); setCardSearchMessage(message); setReviewError(message);
      }
    } finally { if (requestSequence === cardSearchSequence.current && currentReview === reviewSequence.current) setBusy(false); }
  }

  function changeReviewField(key, value) {
    const identityChanged = ['jobNumber', 'jobName', 'jobNameSearch', 'clientName', 'reference', 'processType'].includes(key);
    if (identityChanged) {
      reviewSequence.current += 1;
      cardSearchSequence.current += 1;
      setCards([]);
      setOptions(current => ({ ...current, card: null, operations: [] }));
      setCardSearchMessage('Source changed. Find Job Card again to verify the mapping.');
      setBusy(false);
    }
    setDraft(current => ({ ...(identityChanged ? { ...selectReviewCard(current, null), previousJobCardNumber: '', previousJobCardKey: '' } : current), [key]: value, ...(key === 'jobNumber' ? { jobNumberCorrectionConfirmedFor: undefined, reviewNote: '' } : {}), reviewSequence: reviewSequence.current }));
    setReviewError('');
  }

  async function loadMachines(source) {
    const ticket = ++machineReadSequence.current;
    setMachinesLoading(true);
    setMachinesError('');
    try {
      const body = await jsonCall("/api/erp/machines", { cache: "no-store", timeoutMs: 20_000 });
      if (ticket !== machineReadSequence.current) return;
      const machines = uniqueErpOptions(body.machines, 'id');
      machineCatalog.current = machines;
      setOptions(value => ({ ...value, machines }));
      setDraft(value => {
        if (machines.some(item => String(item.id) === String(value.actualMachineId))) return value;
        const machine = machines.find(item => String(item.id) === String(source.learnedRuleSuggestions?.machineId)) || chooseMachine(machines, value.sourceMachineName, data.skills?.machineAliases, "", data.skills?.learnedMachineAliases);
        return machine ? { ...value, actualMachineId: String(machine.id) } : value;
      });
    } catch (error) {
      if (ticket === machineReadSequence.current) setMachinesError(`ERP machine list is unavailable. ${reviewLookupMessage(error, 'machines')}`);
    } finally { if (ticket === machineReadSequence.current) setMachinesLoading(false); }
  }

  function chooseReviewCard(card) {
    cardSearchSequence.current += 1;
    reviewSequence.current += 1;
    const next = { ...selectReviewCard(draft, card), reviewSequence: reviewSequence.current };
    if (!card) { next.previousJobCardNumber = ''; next.previousJobCardKey = ''; }
    setDraft(next); setReviewError(''); setManualCardSearch('');
    setOptions(value => ({ ...value, card: null, operations: [] }));
    if (card) loadOptions(card.jobCardNumber, next);
  }

  async function loadOptions(jobCardNumber, source = draft, filename = selected?.fileName) {
    if (!jobCardNumber) return setOptions({ card: null, operations: [], machines: [] });
    setBusy(true);
    try {
      const body = await jsonCall(`/api/erp/job-cards/${jobCardNumber}/options?${new URLSearchParams({ cardKey: source.jobCardKey || "", includeMachines: '0' })}`, { cache: "no-store", timeoutMs: 90_000 });
      if (source.reviewSequence != null && source.reviewSequence !== reviewSequence.current) return;
      const machines = body.machinesIncluded === false ? machineCatalog.current : body.machines;
      const uniqueBody = { ...body, operations: uniqueErpOptions(body.operations, 'operationId'), machines: uniqueErpOptions(eligibleMachines(machines, source), 'id') };
      setOptions(uniqueBody);
      setDraft((value) => {
        let machine = uniqueBody.machines.find(item => String(item.id) === String(source.learnedRuleSuggestions?.machineId)) || chooseMachine(uniqueBody.machines, source.sourceMachineName, data.skills?.machineAliases, "", data.skills?.learnedMachineAliases);
        const learnedOperation = uniqueBody.operations.filter(item => String(item.operationName).toLowerCase() === String(source.learnedRuleSuggestions?.operationName || '').toLowerCase());
        const missingSuggestion = source.sourceOperationMissing ? suggestMissingSourceOperation(uniqueBody.operations, { ...source, operationAliases: data.skills?.operationAliases, learnedOperationAliases: data.skills?.learnedOperationAliases }, machine) : null;
        const operation = learnedOperation.length === 1 ? learnedOperation[0] : source.sourceOperationMissing ? missingSuggestion?.operation : chooseOperation(uniqueBody.operations, { ...source, machineId: machine?.id, filename, operationAliases: data.skills?.operationAliases, machineAliases: data.skills?.machineAliases, learnedOperationAliases: data.skills?.learnedOperationAliases });
        const availability = operationAvailability(uniqueBody.operations, { ...source, ...data.skills });
        machine ||= suggestProductionMachine(uniqueBody.machines, source, uniqueBody.operations, data.skills).machine;
        return {
          ...value,
          operationSuggestionReason: missingSuggestion?.reason || "",
          jobCardKey: body.card.cardKey,
          jobCardNumber: String(jobCardNumber), jobNumberMatchConfirmed: false,
          selectedOperationId: availability.state === "operation_not_in_erp" ? "" : (value.operationSelectionManual ? value.selectedOperationId : operation ? String(operation.operationId) : ""),
          actualMachineId: machine ? String(machine.id) : value.actualMachineId || "",
        };
      });
    } catch (error) { if (source.reviewSequence == null || source.reviewSequence === reviewSequence.current) { const message = reviewLookupMessage(error, 'operation options'); setMessage(message); setReviewError(message); } }
    finally { if (source.reviewSequence == null || source.reviewSequence === reviewSequence.current) setBusy(false); }
  }

  async function openPageOperation(entry) {
    try {const result = await jsonCall('/api/entries/page-operation'); setIssueDialog(null); setPageOperation({ ...entry, names: result.operationNames || [], processType: '' });}
    catch (error) { setMessage(error.message); }
  }

  async function confirmMatch(warningAccepted = false, resolutions) {
    const failReview = text => setReviewError(text);
    resolutions ||= sourceReviewInputs({ ...selected, ...draft }, options.card, draft.reviewNote || '', selected).map(value => value.code === 'job_identity_conflict' && draft.conflictResolutionNote ? { ...value, remark: draft.conflictResolutionNote } : value);
    const confirmedNumber = resolutions.some(value => value.code === 'job_number_match' && value.confirmed);
    const conflictNote = resolutions.find(value => value.code === 'job_identity_conflict')?.remark || draft.conflictResolutionNote || '';
    setReviewError("");
    if (!configured.erpLoggedIn) return failReview("Paras ERP sign-in is required. Close this review and sign in to ERP.");
    const selectionIssue = reviewSelectionIssue(draft, { requireExplicit: true, card: options.card, operations: options.operations, machines: reviewMachines });
    if (selectionIssue) return failReview(selectionIssue.reason);
    if (!draft.quantity || Number(draft.quantity) <= 0) return failReview("Completed quantity must be greater than zero.");
    const pdfJobNumber = sourceJobNumber(selected);
    if (pdfJobNumber && Number(draft.jobNumber) !== pdfJobNumber && (!Number(draft.jobNumber) || draft.jobNumberCorrectionConfirmedFor !== Number(draft.jobNumber))) return failReview("Confirm the Job No. correction and explain the reason in the source verification note.");
    if ((draft.reviewNote || resolutions[0]?.remark || "").trim().length < 8) return failReview("Enter a source verification note of at least 8 characters.");
    if (jobIdentityConflict(draft, options.card) && conflictNote.trim().length < 3) return failReview("Needs resolution: enter a short note resolving the job name/party conflict.");
    if (jobNumberMatch(draft, options.card) && !confirmedNumber) return failReview("Explicitly confirm the PDF/ERP job-number match before approving.");
    const numberOrNull = (value) => value === "" || value == null ? null : Number(value);
    const payload = {
      ...Object.fromEntries(editableFields.map(([key, , type]) => [key, type === "number" ? numberOrNull(draft[key]) : (draft[key] || null)])),
      jobCardKey: draft.jobCardKey || undefined,
      jobNumberCorrectionConfirmedFor: draft.jobNumberCorrectionConfirmedFor || undefined,
      jobCardNumber: Number(draft.jobCardNumber), selectedOperationId: Number(draft.selectedOperationId),
      actualMachineId: Number(draft.actualMachineId), remarks: draft.remarks || "", reviewNote: draft.reviewNote || resolutions[0]?.remark || "", resolutions, warningAccepted, deferSaveWarnings: true, conflictResolutionNote: conflictNote, jobNumberMatchConfirmed: confirmedNumber,
    };
    try {
      const reviewed = await run(`/api/entries/${selected.id}/review`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }, true, true);
      setIssueDialog(null);
      if (reviewed?.status !== "ALREADY_SAVED" && liveModeEnabled(configured.pdfWriteMode)) await enqueueSave(selected.id);
    } catch (error) {
      setReviewError(error.message || 'Check the current values and retry.');
      await refresh().catch(() => {});
      throw error;
    }
  }

  async function approveSelectedRows() {
    const ids = selectedBulkIds.filter((id) => data.entries.some((entry) => entry.id === id && !bulkReviewEligibility(entry)));
    if (!ids.length || bulkReviewNote.trim().length < 8) return setMessage("Select ready rows and enter a source verification note of at least 8 characters.");
    if (!window.confirm(`Confirm that you checked the source PDF pages for all ${ids.length} selected rows and approve their ERP mappings?`)) return;
    try {
      const result = await run("/api/entries/bulk-review", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids, reviewNote: bulkReviewNote.trim() }) });
      setSelectedBulkIds([]);
      const skipped = result.results?.filter((item) => item.status === "SKIPPED") || [];
      if (skipped.length) {
        setSaveResults(latestSaveResults(skipped));
        setMessage(`${result.message} ${skipped.length} documents need review; see each result below.`);
      }
    } catch { /* run shows the request error */ }
  }

  async function saveAllApproved() {
    const ids = approvedSaveRows(data.entries).map((entry) => entry.id);
    if (!ids.length) return setMessage("No approved rows are ready to save.");
    const mode = configured.pdfWriteMode;
    if (!liveModeEnabled(mode)) return setMessage(LIVE_MODE_OFF);
    if (!window.confirm(`Save ${ids.length} approved rows in live Paras ERP? Each row is checked for duplicates first.`)) return;
    try {
      const result = await jsonCall("/api/entries/save-queue", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids, directSave: true }) });
      setSaveResults(latestSaveResults(result.results));
      setBulkProgress({ completed: 0, total: result.queued });
      setMessage(saveQueueMessage(result.results));
      setData(current => ({ ...current, entries: current.entries.map(entry => {
        const queued = result.results.find(row => row.id === entry.id && row.status === "QUEUED");
        return queued ? { ...entry, saveQueue: { status: "QUEUED", jobId: queued.jobId } } : entry;
      }) }));
      await refresh();
    } catch (error) { setMessage(`Could not enqueue rows: ${error.message}`); }
  }

  const configured = data.configured || {};
  const reviewSuggestionNumber = suggestedReviewCardNumber(draft);
  const extractionBanner = extractionStatus(data.files, { activeFile: automaticFile, error: extractionError, configured });
  const extractionActive = Boolean(automaticFile || data.files.some(file => file.status === "EXTRACTING"));
  const displayedSkills = skillsDraft || data.skills || emptySkills;
  const maxExtractionAttempts = Number(configured.maxExtractionAttempts) || 3;
  const workEntries = data.entries.filter(needsWork);
  const completed = data.completed || completedSummary(data.entries);
  const entryStats = {
    review: data.entryStats?.review ?? workEntries.filter((entry) => !entry.status || entry.status === "PENDING_REVIEW").length,
    matched: approvedSaveRows(data.entries).length,
    saved: completed.count,
    verify: data.entries.filter((entry) => ["SENDING", "VERIFICATION_REQUIRED"].includes(entry.status)).length,
  };
  const workflowStats = workflowCounts(workEntries);
  const jobCardOptions = [...new Set(data.entries.map(effectiveJobCard).filter(Boolean).map(String))]
    .sort((left, right) => Number(left) - Number(right));
  const machineOptions = [...new Set(data.entries.map(effectiveMachine).filter(Boolean).map(String))]
    .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
  const processOptions = [...new Set(data.entries.map(sourceProcessLabel).filter(Boolean).map(String))]
    .sort((left, right) => left.localeCompare(right));
  const fileOptions = sourcePdfOptions(data.files, data.entries);
  const normalizedSearch = normalizedText(entrySearch);
  const pendingGroups = groupReviewGroups(workEntries);
  const filteredEntries = workEntries.filter((entry) => {
    const searchable = [entry.jobNumber, effectiveJobCard(entry), entry.clientName, entry.jobName, entry.jobNameSearch, entry.reference, entry.fileName, entry.operator, entry.rawText]
      .map(normalizedText).join(" ");
    return (workflowFilter === "all" || mappingWorkflow(entry).key === workflowFilter) && entryMatchesStatus(entry, statusFilter)
      && (!jobCardFilter || String(effectiveJobCard(entry)) === jobCardFilter)
      && (!machineFilter || (machineFilter === "__missing__" ? !effectiveMachine(entry) : effectiveMachine(entry) === machineFilter))
      && (!processFilter || sourceProcessLabel(entry) === processFilter)
      && (!fileFilter || entry.fileName === fileFilter)
      && matchesConfidence(entry, confidenceFilter)
      && (!normalizedSearch || searchable.includes(normalizedSearch));
  }).sort((left, right) => {
    const pendingDifference = Number(right.status === "PENDING_REVIEW") - Number(left.status === "PENDING_REVIEW");
    if (pendingDifference) return pendingDifference;
    if (left.status === "PENDING_REVIEW" && right.status === "PENDING_REVIEW") {
      const leftKey = groupReviewKey(left);
      const rightKey = groupReviewKey(right);
      const sizeDifference = (pendingGroups.get(rightKey)?.length || 0) - (pendingGroups.get(leftKey)?.length || 0);
      if (sizeDifference) return sizeDifference;
      const groupDifference = String(leftKey || '').localeCompare(String(rightKey || ''), undefined, { numeric: true });
      if (groupDifference) return groupDifference;
    }
    if (entrySort === "confidence-asc") return (Number(left.extractionConfidence) || 0) - (Number(right.extractionConfidence) || 0);
    if (entrySort === "confidence-desc") return (Number(right.extractionConfidence) || 0) - (Number(left.extractionConfidence) || 0);
    if (entrySort === "job") return String(left.jobNumber || "").localeCompare(String(right.jobNumber || ""), undefined, { numeric: true });
    if (entrySort === "machine") return displayMachine(left).localeCompare(displayMachine(right), undefined, { numeric: true });
    if (entrySort === "priority") {
      const priorityDifference = workflowPriority(left) - workflowPriority(right);
      if (priorityDifference) return priorityDifference;
    }
    return entryFileName(left).localeCompare(entryFileName(right), undefined, { numeric: true })
      || entryPageNumber(left) - entryPageNumber(right)
      || String(left.shift || "").localeCompare(String(right.shift || ""))
      || entryRowNumber(left) - entryRowNumber(right);
  });
  const visibleGroupKeys = new Set();
  const firstGroupRows = new Set();
  for (const row of filteredEntries) {
    const key = groupReviewKey(row);
    if (row.status === 'PENDING_REVIEW' && pendingGroups.has(key) && !visibleGroupKeys.has(key)) {
      visibleGroupKeys.add(key); firstGroupRows.add(row.id);
    }
  }
  const filteredInsights = {
    machines: new Set(filteredEntries.map(effectiveMachine).filter(Boolean)).size,
    jobCards: new Set(filteredEntries.map(effectiveJobCard).filter(Boolean).map(String)).size,
    lowConfidence: filteredEntries.filter((entry) => (Number(entry.extractionConfidence) || 0) < 75).length,
  };
  const selectedQueueFile = data.files.find((file) => file.id === selectedFileId) || data.files[0] || null;
  const selectedQueueEntries = selectedQueueFile
    ? data.entries.filter((entry) => entry.fileId === selectedQueueFile.id)
    : [];
  const filtersActive = workflowFilter !== "all" || statusFilter !== "all" || jobCardFilter || machineFilter || processFilter || fileFilter || confidenceFilter !== "all" || entrySearch;
  const clearFilters = () => {
    setWorkflowFilter("all");
    setStatusFilter("all");
    setJobCardFilter("");
    setMachineFilter("");
    setProcessFilter("");
    setFileFilter("");
    setConfidenceFilter("all");
    setEntrySearch("");
  };
  const showMenuItem = (label) => label.toLowerCase().includes(menuSearch.trim().toLowerCase());
  const reviewSkills = scopedMatchingSkills(selected, selected?.appliedRules, data.skills);
  const operationMatch = selected && options.operations.length ? rankOperationCandidates(options.operations, {
    ...draft, machineId: draft.actualMachineId, filename: selected.fileName, operationAliases: reviewSkills.operationAliases,
    learnedOperationAliases: reviewSkills.learnedOperationAliases,
  }) : null;
  const availability = selected && options.card ? operationAvailability(options.operations, { ...draft, ...reviewSkills }) : null;
  const reviewOperation = options.operations.find(operation => String(operation.operationId) === String(draft.selectedOperationId));
  const unitWarning = quantityUnitWarning(draft, reviewOperation);
  const dateWarning = selected ? productionDateNeedsConfirmation({ ...selected, workDate: draft.workDate }) : false;
  const reviewMachines = eligibleMachines(options.machines, draft);
  const machineMatch = selected && reviewMachines.length ? rankMachineCandidates(reviewMachines, matchingMachineName(draft), reviewSkills) : null;


  if (sessionExpired) return <LoginPage />;
  if (signingOut) return <main className="auth-screen" role="status">Signing out…</main>;

  return (
    <div className="shell">
      <aside className="app-sidebar">
        <div className="sidebar-brand"><Image className="brand-mark" src="/paras-offset-logo.png" alt="Paras Offset" width={250} height={281} priority /><span><b>Paras Offset</b><small>Production desk</small></span></div>
        <button className="sidebar-workspace-card" type="button" onClick={() => router.push("/choose-mode")} aria-label="Change workspace">
          <span className="sidebar-workspace-icon"><SidebarIcon name="briefcase" /></span><span><strong>Production</strong><small>ERP workspace</small></span><SidebarIcon name="chevron" />
        </button>
        <label className="sidebar-menu-search"><SidebarIcon name="search" /><input value={menuSearch} onChange={(event) => setMenuSearch(event.target.value)} placeholder="Search menu" aria-label="Search menu" /></label>
        <nav className="sidebar-nav" aria-label="Workspace navigation">
          <p>Workspace</p>
          {showMenuItem("Overview") ? <button className={activeView === "overview" ? "active" : ""} onClick={() => navigateView("overview")}><span className="nav-icon"><SidebarIcon name="home" /></span><span>Overview</span></button> : null}
          {showMenuItem("Documents") ? <button className={activeView === "queue" ? "active" : ""} onClick={() => navigateView("queue")}><span className="nav-icon"><SidebarIcon name="document" /></span><span>Documents</span><b>{data.files.length}</b></button> : null}
          {showMenuItem("ERP mapping") ? <button className={activeView === "mapping" ? "active" : ""} onClick={() => navigateView("mapping")}><span className="nav-icon"><SidebarIcon name="mapping" /></span><span>ERP mapping</span><b>{data.entryStats || fullWorkspaceLoaded ? entryStats.review : "\u2014"}</b></button> : null}
          {showMenuItem("By group") ? <button className={activeView === "by-group" ? "active" : ""} onMouseEnter={() => { prefetchLatestGroups().catch(() => {}); }} onFocus={() => { prefetchLatestGroups().catch(() => {}); }} onClick={() => { prefetchLatestGroups().catch(() => {}); navigateView("by-group"); }}><span className="nav-icon"><SidebarIcon name="mapping" /></span><span>By group</span></button> : null}
          {showMenuItem("Save Report") ? <button className={activeView === "save-report" ? "active" : ""} onClick={() => navigateView("save-report")}><span className="nav-icon"><SidebarIcon name="document" /></span><span>Save Report</span></button> : null}
          <p>Manage</p>
          {configured.erpAdmin && showMenuItem('User access') ? <button onClick={() => router.push('/admin/access')}><span className="nav-icon"><SidebarIcon name="briefcase" /></span><span>User access</span></button> : null}
          {showMenuItem("Learned rules") ? <button className={activeView === "learned-rules" ? "active" : ""} onClick={() => navigateView("learned-rules")}><span className="nav-icon"><SidebarIcon name="sparkle" /></span><span>Learned rules</span></button> : null}
          {showMenuItem("Connections") ? <button className={activeView === "connections" ? "active" : ""} onClick={() => navigateView("connections")}><span className="nav-icon"><SidebarIcon name="settings" /></span><span>Connections</span></button> : null}
          {showMenuItem("Skills") ? <button className={activeView === "skills" ? "active" : ""} onClick={() => navigateView("skills")}><span className="nav-icon"><SidebarIcon name="sparkle" /></span><span>Skills</span></button> : null}
          {configured.erpAdmin && showMenuItem("Admin panel") ? <button onClick={() => setAdminOpen(true)}><span className="nav-icon"><SidebarIcon name="user" /></span><span>Admin panel</span></button> : null}
        </nav>
        <div className="sidebar-bottom">
          <button className="sidebar-switch" type="button" onClick={() => router.push("/choose-mode")}><SidebarIcon name="switch" /><span>Switch mode</span><SidebarIcon name="chevron" /></button>
          <div className="sidebar-connection"><i className={configured.erpLoggedIn ? "connected" : ""} />{configured.erpLoggedIn ? "ERP connected" : "ERP sign in required"}</div>
          <div className="sidebar-user"><span className="user-avatar">{configured.erpAdmin ? "A" : "P"}</span><span><b>{configured.erpAdmin ? "Workspace admin" : "Production user"}</b><small>{configured.erpAdmin ? "Administrator" : "ERP user"}</small></span></div>
          <button className="sidebar-signout" type="button" onClick={signOut}><SidebarIcon name="logout" />Sign out</button>
        </div>
      </aside>

      <div className="workspace-shell">
      <main className="main">
        {activeView === "queue" && extractionBanner.visible ? <div className="extraction-progress" role="status" aria-live="polite">
          <span className={`extraction-progress-dot ${extractionBanner.running ? "running" : ""}`} aria-hidden="true" />
          <div><strong>{extractionBanner.title}</strong><span>{extractionBanner.detail}</span>
            {extractionBanner.notice ? <span>{extractionBanner.notice}</span> : null}
            {extractionBanner.attention.length ? <details className="extraction-issues"><summary>View document issues ({extractionBanner.attention.length})</summary><ul tabIndex={0} aria-label="Document extraction issues">{extractionBanner.attention.map(file => <li key={file.id || file.name}><strong>{file.name}</strong><span>{file.status} · {file.rows} extracted rows{file.totalPages && file.completedPages != null ? ` · ${file.completedPages}/${file.totalPages} pages complete` : ''}</span>{file.error ? <p>{file.error}</p> : null}<p>{file.action}</p></li>)}</ul></details> : null}
          </div>
          <small>{extractionBanner.waiting} waiting · {extractionBanner.extracted} extracted · {extractionBanner.attention.length} need attention</small>
        </div> : null}
        <WorkflowFeedback activity={activity || documentActivity} queueLoading={initialQueueLoading && activeView !== 'by-group'} progress={bulkProgress} blocking={Boolean(activity)} />
        {workspaceLoadError ? <div className="document-alert" role="alert"><b>Production data could not be loaded.</b> Stored rows are preserved. {workspaceLoadError} <button type="button" className="btn secondary compact-btn" disabled={queueLoading} onClick={() => refresh().catch(() => {})}>Retry loading data</button></div> : null}
        <div className="write-mode-header" aria-label="Current PDF ERP write mode"><span>PDF save mode</span><strong className={`write-mode-badge ${liveModeEnabled(configured.pdfWriteMode) ? 'live' : 'off'}`}>{writeModeBadge(configured.pdfWriteMode).label}</strong><small>{writeModeBadge(configured.pdfWriteMode).description}</small></div>
        {message && !(activeView === "mapping" && /^Save queue/.test(message)) ? <div className="notice" role="status" aria-live="polite"><span className="notice-icon">i</span><span>{message}</span></div> : null}
        {activeView === "save-report" ? <SaveReport entries={data.entries} files={data.files} loading={queueLoading} onRefresh={refresh} onSaveRemark={(id, remark) => jsonCall(`/api/entries/${id}/annotations`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ remark, issueCode: "remark_update" }) })} /> : null}
        {activeView === "learned-rules" ? <LearnedRules active /> : null}
        {activeView === "overview" ? <><section className="overview-hero"><div><p className="section-kicker">Production operations</p><h1>Your production workspace</h1><p>Convert Drive PDFs into structured production rows, validate them against live ERP data, and save audited completion records.</p><div className="hero-actions"><button className="btn" onClick={() => navigateView("queue")}>Open documents</button><button className="btn secondary" onClick={() => navigateView("mapping")}>Review ERP mapping</button></div></div></section><section className="workflow-stats">
          <div><span>Needs review</span><b>{entryStats.review}</b><small>Awaiting confirmation</small></div><div><span>Matched</span><b>{entryStats.matched}</b><small>Ready for ERP</small></div>
          <div><span>Verify</span><b>{entryStats.verify}</b><small>Check write status</small></div><div><span>Saved in ERP</span><b>{entryStats.saved}</b><small>Completed records</small></div>
        </section><section className="overview-grid"><button onClick={() => navigateView("queue")}><span className="overview-icon">▤</span><span><strong>Document queue</strong><small>{data.files.length} source PDFs · {data.stats.queued} waiting</small></span><b>→</b></button><button onClick={() => navigateView("mapping")}><span className="overview-icon">✓</span><span><strong>ERP mapping</strong><small>{entryStats.review} rows need review</small></span><b>→</b></button><button onClick={() => navigateView("connections")}><span className="overview-icon">⚙</span><span><strong>Connections</strong><small>{configured.googleConnected || configured.driveAuth ? "Drive ready" : "Drive setup required"} · {configured.openai ? "AI ready" : "AI unavailable"}</small></span><b>→</b></button></section></> : null}

        {activeView === "connections" ? <div className="view-panel connections-view">
          <section className="card source-card"><div className="card-head"><div><p className="section-kicker">Step 01</p><h2>Source & connections</h2><p>Connect once, then scan a Drive PDF or folder.</p></div><span className="step-badge">01</span></div>
            <div className="body">
              <div className="access-panel">
                <div className="service-row">
                  <div className="service-identity"><span className="service-mark erp-mark">P</span><span><strong>Paras ERP</strong><small>{configured.erpLoggedIn ? "WhatsApp session verified" : "One login unlocks the complete production workspace"}</small></span></div>
                  {configured.erpLoggedIn
                    ? <div className="service-actions"><span className="connected-badge"><i className="dot on" />Verified</span>{configured.erpAdmin ? <button className="text-action admin-action" onClick={() => setAdminOpen(true)}>Admin panel</button> : null}<button className="text-action" disabled={busy} onClick={() => run("/api/erp/test", { cache: "no-store" }).catch(() => {})}>Test</button><button className="text-action" disabled={busy} onClick={signOut}>{busy ? "Signing out…" : "Sign out"}</button></div>
                    : <button className="btn compact-btn" disabled={busy || !configured.erpAuth} onClick={() => setLoginOpen(true)}>Sign in to ERP</button>}
                </div>
                <div className="linked-services" aria-label="Automatically connected services">
                  <div><span className="service-mark google-mark">G</span><span><small>Google Drive</small><b>{configured.googleConnected || configured.driveAuth ? "Shared by admin" : configured.erpAdmin ? "Connect your Drive once" : configured.erpLoggedIn ? "Waiting for admin" : "Available after ERP login"}</b></span>{configured.erpAdmin && !configured.googleConnected && !configured.driveAuth ? <a className="mini-setup-btn" href="/api/auth/google">Connect</a> : <i className={`dot ${configured.googleConnected || configured.driveAuth ? "on" : ""}`} />}</div>
                  <div><span className="service-mark openai-mark">AI</span><span><small>{configured.ai?.activeProvider === "anthropic" ? "Claude" : "OpenAI"}</small><b>{configured.openai ? displayModel(configured.model) : "Extraction disconnected"}</b></span><i className={`dot ${configured.ai?.connections?.[configured.ai.activeProvider]?.testStatus === "verified" && configured.openai ? "on" : ""}`} /></div>
                </div>
              </div>
              {!configured.erpAuth || !configured.erpSchedule ? <p className="warning">ERP keys are missing. Add ERP_AUTH_SERVICE_KEY and ERP_SCHEDULE_API_KEY to `.env.local`.</p> : null}
              {!configured.erpAdminConfigured ? <p className="warning">Administrator setup is pending. Add the administrator WhatsApp number, including country code, to ERP_ADMIN_PHONES in `.env.local`.</p> : null}
              {configured.erpAdmin && <div className="access-settings-link"><div><b>User access & administrators</b><p>Assign workspace permissions by mobile number.</p></div><a className="btn secondary" href="/admin/access">Manage user access →</a></div>}
              <AiConnections isAdmin={configured.erpAdmin} call={jsonCall} onChanged={refresh} />
              <GroupAiCostSettings isAdmin={configured.erpAdmin} call={jsonCall} />
              <form className="source-form" onSubmit={scan}><label className="label" htmlFor="driveLink">Google Drive link</label><div className="input-action"><input id="driveLink" className="input" value={driveLink} onChange={(event) => setDriveLink(event.target.value)} placeholder="Paste a PDF or folder link" required disabled={!configured.erpLoggedIn} /><button className="btn" disabled={busy || !configured.erpLoggedIn || !(configured.googleConnected || configured.driveAuth)}>{busy ? "Scanning…" : "Scan PDFs"}</button></div><p className="help">{configured.erpLoggedIn ? "Supports a single PDF or up to 500 PDFs inside one folder." : "Sign in to Paras ERP to unlock Drive scanning."}</p></form>
              <div className="steps"><div className="step"><span className="step-no">1</span><span><strong>Extract</strong>Read the PDF into a structured review queue.</span></div><div className="step"><span className="step-no">2</span><span><strong>Validate</strong>Confirm the Job Card, operation, quantity, and machine.</span></div><div className="step"><span className="step-no">3</span><span><strong>Save</strong>Write to ERP with verification and an audit trail.</span></div></div>
            </div>
          </section>
        </div> : null}

        {activeView === "skills" ? <section className="card view-panel skills-view">
          <div className="card-head"><div><p className="section-kicker">Workspace setup</p><h2>PDF and ERP matching skills</h2><p>Teach the workspace how to read recurring document layouts and match ERP terminology.</p></div><span className="step-badge">AI</span></div>
          <form className="skills-form" onSubmit={saveSkills}>
            <div className="skill-card">
              <div className="skill-heading"><span className="skill-number">01</span><div><h3>Document reading skill</h3><p>Applied to GPT-5.6 Luna during PDF extraction. Add stable rules about page headers, row boundaries, dates, machines, quantities, or handwriting.</p></div></div>
              <label>Reading instructions<textarea className="input textarea skill-textarea" value={displayedSkills.readingInstructions} disabled={!configured.erpAdmin} onChange={(event) => setSkillsDraft((value) => ({ ...(value || data.skills || emptySkills), readingInstructions: event.target.value }))} placeholder="Example: Read the machine from the top header and apply it to every row until the next machine header." /></label>
            </div>
            <div className="skill-card">
              <div className="skill-heading"><span className="skill-number">02</span><div><h3>ERP matching skill</h3><p>Applied to AI candidate comparison and human-review recommendations. Matching remains conservative and never bypasses final confirmation.</p></div></div>
              <label>Matching instructions<textarea className="input textarea skill-textarea" value={displayedSkills.matchingInstructions} disabled={!configured.erpAdmin} onChange={(event) => setSkillsDraft((value) => ({ ...(value || data.skills || emptySkills), matchingInstructions: event.target.value }))} placeholder="Example: Match the exact machine model first, then process, component, and reference." /></label>
            </div>
            <div className="skill-alias-grid">
              <div className="skill-card compact-skill"><div className="skill-heading"><span className="skill-number">M</span><div><h3>Machine aliases</h3><p>Map each PDF header spelling to an ERP machine name or stable ID.</p></div></div><label>PDF name = ERP name or #ID<textarea className="input textarea alias-textarea" value={displayedSkills.machineAliases} disabled={!configured.erpAdmin} onChange={(event) => setSkillsDraft((value) => ({ ...(value || data.skills || emptySkills), machineAliases: event.target.value }))} placeholder={"Bobst 102 = #11\nKomori GL-37 = GL 37"} /></label></div>
              <div className="skill-card compact-skill"><div className="skill-heading"><span className="skill-number">O</span><div><h3>Operation aliases</h3><p>Map the process written in the PDF to its ERP operation name.</p></div></div><label>PDF process = ERP operation<textarea className="input textarea alias-textarea" value={displayedSkills.operationAliases} disabled={!configured.erpAdmin} onChange={(event) => setSkillsDraft((value) => ({ ...(value || data.skills || emptySkills), operationAliases: event.target.value }))} placeholder={"Perfect Binding = Binding\nSpot U.V. = Spot UV"} /></label></div>
            </div>
            <div className="skills-footer"><div><strong>{configured.erpAdmin ? "Administrator editing enabled" : "Read-only workspace skill"}</strong><span>{configured.erpAdmin ? "New rules apply to future extraction and the next ERP readiness or review check." : "Only the configured workspace administrator can change shared production rules."}</span>{data.skills?.updatedAt ? <small>Last updated {new Date(data.skills.updatedAt).toLocaleString("en-IN")} by {data.skills.updatedBy || "workspace admin"}</small> : null}</div><button className="btn" type="submit" disabled={busy || !configured.erpAdmin}>Save and activate skills</button></div>
          </form>
        </section> : null}

        {activeView === "queue" ? <section className="card queue-card view-panel"><div className="card-head"><div><p className="section-kicker">Extraction</p><h2>PDF processing queue</h2><p>Select a document to inspect its data and available actions.</p></div><div className="toolbar"><button className="btn" type="button" disabled={busy || !configured.erpLoggedIn || !configured.mongodb || !(configured.googleConnected || configured.driveAuth) || !driveFolderLink(documentFetchLink)} onClick={fetchNewPdfs}>{activity === "Fetching new PDFs…" ? "Fetching…" : "Fetch new PDFs"}</button><button className="btn secondary" disabled={busy} onClick={() => refresh().catch((error) => setMessage(error.message))}>Refresh</button><button className="btn" disabled={busy || extractionActive || !configured.erpLoggedIn || !configured.mongodb || !configured.openai || !data.files.some(file => file.status === "QUEUED" && !jsonOnlySource(file))} onClick={processNext}>Process next</button></div></div>
            <div className="source-form"><label className="label" htmlFor="documentsDriveFolder">Drive folder to fetch from</label><input id="documentsDriveFolder" className="input" type="url" list="documentsDriveFolders" value={documentFetchLink} onChange={event => setDocumentDriveLink(event.target.value)} placeholder="Paste your Google Drive folder link" disabled={busy || !configured.erpLoggedIn} /><datalist id="documentsDriveFolders">{driveFolders.map(link => <option key={link} value={link} />)}</datalist><p className="help">{configured.pdfAutomationEnabled ? "Background triggers fetch new PDFs and process queued pages even when this app is closed. Save a folder with Fetch new PDFs once. Browser checks also run every 5 minutes while signed in." : "This folder is checked on opening the app and every 5 minutes while signed in. Background triggers are not enabled yet."} New PDFs use the active AI model. Subfolders are excluded.</p>{configured.pdfAutomation ? <p className="help" role="status">Background fetch: {configured.pdfAutomation.scan?.status || "Waiting for trigger"} · Processing: {configured.pdfAutomation.process?.status || "Waiting for trigger"}{configured.pdfAutomation.scan?.error || configured.pdfAutomation.process?.error ? ` · ${configured.pdfAutomation.scan?.error || configured.pdfAutomation.process?.error}` : ""}</p> : null}{driveScanStatus ? <p className="help" role="status">{driveScanStatus}</p> : null}{!configured.openai ? <p className="help">Automatic extraction is paused. Select an AI model in Connections to process new PDFs.</p> : null}</div>
            <div className="stats"><div className="stat"><span>Queued</span><b>{data.stats.queued}</b></div><div className="stat"><span>Running</span><b>{data.stats.extracting}</b></div><div className="stat"><span>Extracted</span><b>{data.stats.extracted}</b></div><div className="stat"><span>Duplicate</span><b>{data.stats.duplicate || 0}</b></div><div className="stat"><span>Partial</span><b>{data.stats.partial || 0}</b></div><div className="stat"><span>Failed</span><b>{data.stats.failed}</b></div></div>
            {data.files.length ? <div className="queue-workspace">
              <aside className="queue-master" aria-label="PDF files"><div className="queue-master-head"><span>Source PDFs</span><b>{data.files.length}</b></div><div className="queue-file-list">{data.files.map((file) => <button type="button" key={file.id} className={`queue-file ${selectedQueueFile?.id === file.id ? "active" : ""}`} onClick={() => setSelectedFileId(file.id)}><span className="queue-file-icon">PDF</span><span className="queue-file-copy"><strong>{file.name}</strong><small>{file.entryCount ?? 0} rows{file.totalPages ? ` · ${file.completedPages?.length || 0}/${file.totalPages} pages` : ""} · {file.status.toLowerCase().replaceAll("_", " ")}</small></span><span className={`queue-status-dot ${file.status}`} /></button>)}</div></aside>
              <section className="queue-detail">{selectedQueueFile ? <><div className="queue-detail-head"><div><span className="detail-kicker">Selected document</span><h3>{selectedQueueFile.name}</h3><p>{selectedQueueFile.driveFileId}</p></div><span className={`pill ${selectedQueueFile.status}`}>{selectedQueueFile.status}</span></div><div className="document-facts"><div><span>Extracted rows</span><b>{selectedQueueFile.entryCount ?? 0}</b></div><div><span>File size</span><b>{selectedQueueFile.size ? `${(Number(selectedQueueFile.size) / 1024 / 1024).toFixed(1)} MB` : "—"}</b></div><div><span>Last updated</span><b>{selectedQueueFile.updatedAt ? new Date(selectedQueueFile.updatedAt).toLocaleDateString("en-IN") : "—"}</b></div></div>{selectedQueueFile.totalPages && !selectedQueueFile.storageCompactedAt ? <p className="help">{selectedQueueFile.completedPages?.length || 0}/{selectedQueueFile.totalPages} pages complete · saved rows are available below. Resume processes unfinished pages only.</p> : null}{selectedQueueFile.error ? <div className="document-alert">{selectedQueueFile.error}</div> : null}{selectedQueueFile.storageCompactedAt ? <p className="help">ERP verified ? OCR data cleaned ? completion history retained. This document will not be extracted again.</p> : null}<div className="document-actions">{!selectedQueueFile.storageCompactedAt && !["EXTRACTING", "DUPLICATE", "IGNORED", "CANCELLED", "REJECTED"].includes(selectedQueueFile.status) ? <button className="btn secondary compact-btn" disabled={busy || !configured.erpLoggedIn} onClick={() => ignoreSource(selectedQueueFile, { document: true })}>Ignore document</button> : null}{selectedQueueFile.status === "IGNORED" ? <span className="help">Handled · ignored. This document will not be processed again.</span> : null}<a className="btn secondary compact-btn" href={`/api/imports/${selectedQueueFile.id}/pdf`} target="_blank" rel="noreferrer">Open PDF ↗</a>{jsonOnlySource(selectedQueueFile) ? <><button className="btn compact-btn" disabled>Process PDF</button><button className="btn compact-btn" disabled>Retry PDF</button><button className="btn secondary compact-btn" disabled>Re-extract</button><span className="retry-limit-note">Supplied JSON only</span></> : null}{selectedQueueFile.status === "QUEUED" && !jsonOnlySource(selectedQueueFile) ? <button className="btn compact-btn" disabled={busy || extractionActive || !configured.erpLoggedIn || !configured.openai} onClick={() => run(`/api/imports/${selectedQueueFile.id}/extract`, { method: "POST" }).catch(() => {})}>Process this PDF</button> : null}{canRetryExtraction(selectedQueueFile) && !jsonOnlySource(selectedQueueFile) ? <button className="btn compact-btn" disabled={busy || !configured.erpLoggedIn || !configured.openai} onClick={() => run(`/api/imports/${selectedQueueFile.id}/extract`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ queueRetry: true }) }).catch(() => {})}>{selectedQueueFile.entryCount || selectedQueueFile.extractionMode !== "page-checkpoint-v1" ? "Resume remaining pages" : `Retry page (${Number(selectedQueueFile.pageAttempts || 0)}/${maxExtractionAttempts})`}</button> : null}{["FAILED", "PARTIAL"].includes(selectedQueueFile.status) && !jsonOnlySource(selectedQueueFile) && !canRetryExtraction(selectedQueueFile) ? <button className="btn secondary compact-btn" disabled={busy || !configured.erpLoggedIn || !configured.openai} onClick={() => run(`/api/imports/${selectedQueueFile.id}/extract`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ queueRetry: true, resetRetries: true }) }).catch(() => {})}>Resume remaining pages · reset retries</button> : null}{selectedQueueFile.status === "EXTRACTED" && !selectedQueueFile.storageCompactedAt && !jsonOnlySource(selectedQueueFile) ? <button className="btn secondary compact-btn" disabled={busy || extractionActive || !configured.erpLoggedIn || !configured.openai} onClick={() => reextractFile(selectedQueueFile)}>Re-extract</button> : null}</div><div className="document-rows-head"><span>Extracted data</span><b>{selectedQueueEntries.length} visible rows</b></div>{selectedQueueEntries.length ? <div className="document-row-list">{selectedQueueEntries.slice(0, 8).map((entry) => <button type="button" key={entry.id} onClick={() => openReview(entry)}><span><strong>{entry.jobName || `Job ${entry.jobNumber || "—"}`}</strong><small>{entry.clientName || "Client not captured"} · {sourceProcessLabel(entry)}</small></span><span>{entry.quantity ?? "—"} {entry.unit || ""}</span></button>)}</div> : <div className="detail-empty" role="status">{workspaceLoadError ? "Extracted rows could not be loaded. Use Retry loading data above." : !fullWorkspaceLoaded ? "Loading extracted rows?" : "No extracted rows available for this document yet."}</div>}</> : null}</section>
            </div> : <div className="empty"><b>No PDFs in the queue</b>Paste a Drive link to add source documents.</div>}
            <div className="import-json-action"><div><strong>Import supplied JSON</strong><p className="sub">Select each source PDF explicitly and enter its page count after checking the original. AI extraction is disabled for these PDFs.</p>{suppliedSourceSpecs.map(spec => <label key={spec.document}>{spec.document} · {spec.rows} JSON rows<select className="input" aria-label={`Source PDF for ${spec.document}`} value={importFileIds[spec.document] || ""} onChange={event => setImportFileIds(current => ({ ...current, [spec.document]: event.target.value }))}><option value="">Select source PDF (required)</option>{data.files.map(file => <option key={file.id} value={file.id}>{file.name}</option>)}</select><input className="input" type="number" min="1" aria-label={`Confirmed page count for ${spec.document}`} placeholder="Original PDF page count" value={importPages[spec.document] || ""} onChange={event => setImportPages(current => ({ ...current, [spec.document]: event.target.value }))} />{importFileIds[spec.document] ? <a className="source-link" href={`/api/imports/${importFileIds[spec.document]}/pdf`} target="_blank" rel="noreferrer">Check selected Drive PDF ↗</a> : null}</label>)}</div><button className="btn secondary compact-btn" disabled={busy || !configured.erpLoggedIn || !configured.mongodb || suppliedProductionFiles.some(name => !importFileIds[name] || !importPages[name])} onClick={() => importSuppliedJson().catch(() => {})}>Import JSON</button></div>
            {importReport.length ? <div role="status">{importReport.map(result => <div key={result.sourceDocument}><b>{result.fileName}: {result.status}</b><p>Expected {result.expected} / stored {result.loaded} rows · {result.expectedPages} pages ({result.pageCountEvidence})</p><p>Processes: {Object.entries(result.storedProcesses).map(([name, count]) => `${name}: ${count}`).join(", ")}</p>{result.protectedRows.length ? <><p>Protected rows preserved; this file requires explicit approval before replacement.</p><ul>{result.protectedRows.map(row => <li key={row.id}>{row.id} · Page {row.page} · {row.sourceRow} · {row.jobName} · qty {row.quantity} · {row.status}</li>)}</ul></> : null}</div>)}</div> : null}
          </section> : null}

        {activeView === "by-group" ? <ErpGroups configured={configured} onReview={openReview} revision={workspaceRevision} onChanged={async () => { setQueueRevision(value => value + 1); await refresh({ silent: true }); }} /> : null}
        {activeView === "mapping" ? <section className="card entries view-panel">
          {completed.count > 0 ? <details className="completed-work-summary"><summary>Already saved by {completed.authors.join(', ')} · {completed.count} ERP completions · history in Save Report</summary><ul>{completed.records.map(row => <li key={`${row.id}:${row.completionId}`}>JC {row.jobCardNumber || '—'} · {row.fileName} · Qty {row.quantity} · Already saved by {row.savedBy} · Completion {row.completionId}</li>)}</ul><button className="row-secondary-action" onClick={() => navigateView('save-report')}>Open Save Report</button></details> : null}
          {queueLoading && !fullWorkspaceLoaded ? <p className="workspace-loading" role="status">Loading pending ERP rows…</p> : null}
<div className="card-head"><div><h2>Extracted rows → ERP mapping</h2><p>Follow the status below. Review once, save directly, and track the ERP result here.</p></div><div className="readiness-controls"><span className="pill EXTRACTED">REVIEW → SAVE</span><button className="btn secondary compact-btn" disabled={readinessBusy || !configured.erpLoggedIn} onClick={() => runReadiness()}>{readinessBusy ? "Checking…" : "Run ERP readiness"}</button></div></div>
          <div className="workflow-overview" aria-label="Row status overview">{workflowGroups.filter(group => !["saved", "closed"].includes(group.key)).map(group => <button type="button" key={group.key} className={`workflow-total ${group.tone} ${workflowFilter === group.key ? 'active' : ''}`} aria-pressed={workflowFilter === group.key} onClick={() => { setWorkflowFilter(value => value === group.key ? 'all' : group.key); setStatusFilter('all'); setEntrySort('priority'); }}><span>{group.label}</span><b>{workflowStats[group.key]}</b><small>{group.hint}</small></button>)}</div>
          <div className="mapping-filter-panel">
            <div className="workflow-toolbar"><label>Search rows<input className="input" type="search" value={entrySearch} onChange={event => setEntrySearch(event.target.value)} placeholder="Job, client, PDF…" /></label><label>Show<select className="input" value={workflowFilter} onChange={event => { setWorkflowFilter(event.target.value); setStatusFilter('all'); }}><option value="all">Pending work ({workEntries.length})</option>{workflowGroups.filter(group => !["saved", "closed"].includes(group.key)).map(group => <option key={group.key} value={group.key}>{group.label} ({workflowStats[group.key]})</option>)}</select></label><label>Order<select className="input" value={entrySort} onChange={event => setEntrySort(event.target.value)}><option value="priority">Status → PDF → page</option><option value="file-page">PDF → page order</option><option value="confidence-asc">Lowest confidence first</option><option value="confidence-desc">Highest confidence first</option><option value="job">Job number</option><option value="machine">Machine</option></select></label></div>
            <details className="workflow-extra-filters"><summary>More filters</summary><div className="mapping-filters">

              <label>Status<select className="input" value={statusFilter} onChange={event => { setStatusFilter(event.target.value); }}>{entryStatusFilters.filter(([value]) => value !== "saved").map(([value, label]) => <option key={value} value={value}>{label} ({value === "all" ? workEntries.length : workEntries.filter(entry => entryMatchesStatus(entry, value)).length})</option>)}</select></label>

              <label>Machine<select className="input" value={machineFilter} onChange={(event) => setMachineFilter(event.target.value)}><option value="">All machines</option>{machineOptions.map((machine) => <option key={machine} value={machine}>{machine}</option>)}<option value="__missing__">Machine not captured</option></select></label>
              <label>Process<select className="input" value={processFilter} onChange={(event) => setProcessFilter(event.target.value)}><option value="">All processes</option>{processOptions.map((process) => <option key={process} value={process}>{process}</option>)}</select></label>
              <label>Source PDF<select className="input" value={fileFilter} onChange={(event) => setFileFilter(event.target.value)}><option value="">All PDFs</option>{fileOptions.map((fileName) => <option key={fileName} value={fileName}>{fileName}</option>)}</select></label>
              <label>ERP Job Card<select className="input" value={jobCardFilter} onChange={(event) => setJobCardFilter(event.target.value)}><option value="">All Job Cards</option>{jobCardOptions.map((jobCard) => <option key={jobCard} value={jobCard}>JC {jobCard}</option>)}</select></label>
              <label>Confidence<select className="input" value={confidenceFilter} onChange={(event) => setConfidenceFilter(event.target.value)}><option value="all">All confidence</option><option value="low">Needs check · below 75%</option><option value="medium">Medium · 75–89%</option><option value="high">High · 90%+</option></select></label>

            </div></details>
            <div className="filter-footer">
              <div className="filter-result">Showing <b>{filteredEntries.length}</b> of {workEntries.length} pending rows</div>
              <div className="filtered-insights" aria-label="Filtered row insights"><span><b>{entryStats.saved}</b> done in ERP</span><span><b>{Math.round((entryStats.saved / Math.max(data.entries.length, 1)) * 100)}%</b> complete</span><span><b>{filteredInsights.machines}</b> machines</span><span><b>{filteredInsights.jobCards}</b> Job Cards</span><span className={filteredInsights.lowConfidence ? "needs-attention" : ""}><b>{filteredInsights.lowConfidence}</b> low confidence</span></div>
              {filtersActive ? <button type="button" className="btn secondary compact-btn" onClick={clearFilters}>Clear all filters</button> : null}
            </div>
          </div>
          {saveResults.some(result => !["SAVED", "ALREADY_SAVED"].includes(result.status)) ? <details className="save-activity"><summary>Recent save activity · {saveResults.length} rows</summary><ul className="save-result-list">{saveResults.filter(result => !["SAVED", "ALREADY_SAVED"].includes(result.status)).map(result => { const row = data.entries.find(entry => entry.id === result.id); const status = row ? mappingWorkflow(row) : null; return <li className="save-result-item" key={result.id}><div className="save-result-content"><strong>{row?.fileName || result.fileName || result.id} · Page {row?.page || result.page || '?'}</strong><p>{result.reason || result.message || status?.detail}{result.stage ? ` · ${result.stage}` : ''}{result.reasonCode ? ` (${result.reasonCode})` : ''}{result.recommendedAction ? ` — ${result.recommendedAction}` : ''}</p></div><span className={`save-result-status ${status?.key || result.status.toLowerCase()}`}>{status?.label || result.status.replaceAll('_', ' ')}</span></li>; })}</ul></details> : null}
          <details className="workflow-bulk"><summary>Bulk actions · {selectedBulkIds.length} selected</summary><div className="bulk-workflow"><div><strong>Bulk review</strong><small>Select high-confidence ready rows, inspect each source PDF, then approve with one note.</small></div><button className="btn secondary compact-btn" type="button" disabled={busy} onClick={() => setSelectedBulkIds(filteredEntries.filter((entry) => !bulkReviewEligibility(entry)).slice(0, 20).map((entry) => entry.id))}>Select ready rows</button><input className="input" value={bulkReviewNote} onChange={(event) => setBulkReviewNote(event.target.value)} placeholder="Source verification note (8+ characters)" aria-label="Bulk source verification note" /><button className="btn compact-btn" type="button" disabled={busy || !selectedBulkIds.length || bulkReviewNote.trim().length < 8} onClick={approveSelectedRows}>Approve selected ({selectedBulkIds.length})</button><button className="btn secondary compact-btn" type="button" disabled={busy || !configured.erpLoggedIn || !liveModeEnabled(configured.pdfWriteMode) || !entryStats.matched} onClick={saveAllApproved}>Save all approved ({entryStats.matched})</button><span className="bulk-mode">{writeModeBadge(configured.pdfWriteMode).label} MODE</span></div></details>
          {filteredEntries.length ? <div className="mapping-list">
            <div className="mapping-columns" aria-hidden="true"><span /><span>Extracted row</span><span>Status & next step</span><span>History</span><span>Actions</span></div>
            {filteredEntries.map((entry, index) => { const readiness = mappingWorkflow(entry); const previous = filteredEntries[index - 1]; const newPdf = entrySort === "file-page" && (!previous || entryFileName(previous) !== entryFileName(entry)); return <div className="mapping-file-group" key={entry.id}>
              {entry.status !== "PENDING_REVIEW" && entrySort === "priority" && (!previous || mappingWorkflow(previous).key !== readiness.key) ? <div className={`workflow-section ${readiness.tone}`}><div><h3>{readiness.label}</h3><p>{readiness.hint}</p></div><span>{filteredEntries.filter(row => mappingWorkflow(row).key === readiness.key).length} rows</span></div> : null}
              {newPdf ? <div className="mapping-file-heading"><span className="queue-file-icon">PDF</span><div><b>{entryFileName(entry)}</b><small>{filteredEntries.filter((item) => entryFileName(item) === entryFileName(entry)).length} rows · pages arranged in order</small>{(data.files.find(file => file.id === entry.fileId)?.warnings || entry.documentWarnings || []).length ? <details className="file-warnings"><summary>Document warnings</summary><ul>{[...new Set(data.files.find(file => file.id === entry.fileId)?.warnings || entry.documentWarnings || [])].map(warning => <li key={warning}>{warning}</li>)}</ul></details> : null}</div></div> : null}
              {firstGroupRows.has(entry.id) ? <GroupReview rows={pendingGroups.get(groupReviewKey(entry))} onReview={openReview} disabled={busy || !configured.erpLoggedIn} onCombine={body => run("/api/entries/section-total", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })} onConfirm={body => run("/api/entries/group-review", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })} /> : null}
              {entry.status === "PENDING_REVIEW" && groupReviewBlock(entry) ? <p className="group-review-row-note">{groupReviewBlock(entry)}</p> : null}
              {entry.groupConfirmation || entry.groupReviewHolds?.length ? <p className="group-review-row-note">{entry.groupConfirmation ? groupConfirmationValid(entry) ? 'Group confirmed' : 'Row edited — group confirmation invalid' : 'Group review: individual check required'}{entry.groupReviewHolds?.length ? ` · Separate row checks: ${entry.groupReviewHolds.map(hold => hold.reason).join(' · ')}` : ''}</p> : null}
              <article className={`mapping-row workflow-row ${readiness.key} ${entry.status === "DUPLICATE" ? "duplicate-row" : ""}`}>
              <div className="bulk-score-cell"><div className="score" style={{ "--score": entry.extractionConfidence || 0 }}><span>{entry.extractionConfidence || 0}%</span></div>{groupReviewKey(entry) !== null && !bulkReviewEligibility(entry) ? <label className="bulk-select"><input type="checkbox" checked={selectedBulkIds.includes(entry.id)} onChange={(event) => setSelectedBulkIds((current) => event.target.checked ? [...current, entry.id].slice(0, 20) : current.filter((id) => id !== entry.id))} aria-label={`Select ${entry.fileName} page ${entry.page} for bulk review`} /></label> : null}</div>
              <div><div className="entry-title">{productionRowTitle(entry)}</div><small className="row-source">{entryFileName(entry)} · Page {entry.page} · {entry.sourceRow || ""}</small><div className="entry-context"><span className="context-chip machine-chip">{displayMachine(entry)}</span><span className={`context-chip ${operationSelectionRequired(entry) ? "" : ""}`}>{sourceProcessLabel(entry)}</span>{effectiveJobCard(entry) ? <span className="context-chip">JC {effectiveJobCard(entry)}</span> : null}</div><div className="entry-fields">{entry.quantity ?? "?"} {entry.unit || "unit not written"} · {entry.reference || "reference missing"} · Page {entry.page} · <a href={`/api/imports/${entry.fileId}/pdf#page=${entry.page}`} target="_blank" rel="noreferrer">Check PDF ↗</a></div><details className="row-source-details"><summary>Source & mapping details</summary><div className="sub">{entry.pageOperationReview && !entry.operationConfirmedByReviewer ? `Page operation: ${entry.pageOperationReview.operationName} — confirm this row. ` : ""}{entry.operationName ? `ERP: ${entry.operationName} / ${entry.component || "—"}` : entry.rawText}</div>{entry.appliedRules?.length ? <div className="rule-applied">{entry.appliedRules.map(rule => <span key={rule.id}>Rule applied: {rule.pdf_text} → {rule.erp_target} ({rule.status})</span>)}</div> : null}{sourceOperationMissing(entry) ? <button className="btn secondary compact-btn" disabled={busy || !configured.erpLoggedIn} onClick={() => openPageOperation(entry)}>Set page operation</button> : null}</details></div>
              <div className={`readiness ${readiness.tone}`}><b>{readiness.label}</b><p>{readiness.detail}</p><span className="row-next-step">{readiness.next}</span></div>
              <div className="row-remark">{!resolutionLines(entry).length && entry.status !== "SAVED" ? <span className="row-history-empty">No save recorded</span> : null}{entry.shiftNote || (entry.shiftDefaultedToDay ? "Shift defaulted to Day" : "")}{entry.shiftDefaultedToDay ? <br /> : null}{resolutionLines(entry).length ? <details><summary>Resolution history</summary>{resolutionLines(entry).map((line, index) => <p key={index}>{line}</p>)}</details> : null}{entry.status === "SAVED" ? <div className="saved-history"><b>ERP completion {savedHistory(entry).completionId}</b><span>Saved: {savedHistory(entry).savedAt ? new Date(savedHistory(entry).savedAt).toLocaleString("en-IN") : "unverified"}</span><span>By: {savedHistory(entry).savedBy}</span></div> : null}</div>
              <div className="row-actions">{canIgnoreEntry(entry) ? <button className="btn secondary" disabled={busy || !configured.erpLoggedIn} onClick={() => ignoreSource(entry)}>Ignore</button> : null}{readiness.action === 'fix-rejection' ? <button className="btn" disabled={busy} onClick={() => { rejectionOpen.current = true; setErpRejection(entry); }}>Fix rejection</button> : readiness.action === 'save' ? <button className="btn" disabled={busy || !configured.erpLoggedIn || !liveModeEnabled(configured.pdfWriteMode)} onClick={() => saveRow(entry.id).catch(() => {})}>Save to ERP</button> : readiness.action === 'verify' ? <button className="btn" disabled={busy || !configured.erpLoggedIn} onClick={() => run(`/api/entries/${entry.id}/verify`, { method: 'POST' }).catch(() => {})}>Verify ERP</button> : readiness.action === 'live-review' ? <button className="btn secondary" disabled={busy || !configured.erpLoggedIn} onClick={() => run(`/api/entries/${entry.id}/re-review-live`, { method: 'POST' }).catch(() => {})}>Prepare live review</button> : readiness.action === 'review' ? <button className="btn" disabled={busy || !configured.erpLoggedIn} onClick={() => openReview(entry)}>{readiness.key === 'blocked' ? 'Fix & save' : 'Review & save'}</button> : <span className="row-action-state">{readiness.key === 'saving' ? 'Saving automatically…' : readiness.key === 'saved' ? '✓ Complete' : 'Excluded from save'}</span>}<button className="row-secondary-action" disabled={busy} onClick={() => { setAnnotationDraft({ ...entry, localJobNumber: entry.localJobNumber || '' }); setIssueDialog({ mode: 'annotation', row: entry, problems: [issue('remark_update', 'Update remark / Job No', 'Updates local history. Saved ERP completions keep their original payload.', 'CONFIRM')] }); }}>Edit remark / Job No</button></div>
              </article>
            </div>; })}
          </div> : <div className="empty"><b>{workspaceLoadError ? "Extracted rows could not be loaded" : !fullWorkspaceLoaded ? "Loading extracted rows…" : data.entries.length ? "No matching rows" : "No extracted rows"}</b>{workspaceLoadError ? "Retry loading data above. Your documents do not need to be re-extracted." : !fullWorkspaceLoaded ? "Fetching saved extraction data." : data.entries.length ? "Change or clear the filters." : "Process a queued PDF to see extracted rows here."}</div>}
        </section> : null}
      </main>
      </div>

      {ignoreTarget ? <IgnoreConfirmation source={ignoreTarget.source} document={ignoreTarget.document} onClose={() => setIgnoreTarget(null)} onConfirm={async () => {
        await run(`/api/${ignoreTarget.document ? "imports" : "entries"}/${ignoreTarget.source.id}/ignore`, { method: "POST" }, ignoreTarget.closeReview);
        setIgnoreTarget(null);
      }} /> : null}
      {erpRejection ? <ErpRejectionPopup key={erpRejection.id} row={erpRejection} onClose={() => { rejectionOpen.current = false; setErpRejection(null); }} onDone={async () => { rejectionOpen.current = false; setErpRejection(null); await refresh(); }} /> : null}
      {adminOpen && configured.erpAdmin ? <div className="modal-backdrop"><section className="modal small-modal admin-modal" role="dialog" aria-modal="true"><div className="modal-head"><div><h2>Workspace admin</h2><p>Manage shared integrations</p></div><button className="close" onClick={() => setAdminOpen(false)}>×</button></div><div className="modal-body"><div className="admin-service"><div className="service-identity"><span className="service-mark google-mark">G</span><span><strong>Shared Google Drive</strong><small>Every ERP user can use the Drive connection approved by an administrator.</small></span></div><span className={`connected-badge ${configured.googleConnected || configured.driveAuth ? "" : "muted"}`}><i className={`dot ${configured.googleConnected || configured.driveAuth ? "on" : ""}`} />{configured.googleConnected || configured.driveAuth ? "Connected" : "Setup required"}</span></div><a className="btn full" href="/api/auth/google">{configured.googleConnected ? "Replace Drive account" : "Connect shared Drive"}</a><div className="admin-service"><div className="service-identity"><span className="service-mark openai-mark">AI</span><span><strong>AI extraction</strong><small>{configured.ai?.activeProvider === "anthropic" ? "Claude" : "OpenAI"} · {displayModel(configured.model)} · manage in Connections</small></span></div><span className={`connected-badge ${configured.openai ? "" : "muted"}`}><i className={`dot ${configured.ai?.connections?.[configured.ai.activeProvider]?.testStatus === "verified" && configured.openai ? "on" : ""}`} />{configured.openai ? "Ready" : "Key required"}</span></div><p className="admin-footnote">After Drive is authorized once, its token is stored in encrypted form in MongoDB. Regular users do not need to sign in to Google.</p></div></section></div> : null}

      {loginOpen ? <div className="modal-backdrop"><section className="modal small-modal" role="dialog" aria-modal="true"><div className="modal-head"><div><h2>Production workspace login</h2><p>Verify your Paras ERP identity</p></div><button className="close" onClick={() => setLoginOpen(false)}>×</button></div><div className="modal-body"><div className="login-note"><b>One secure login</b><span>After ERP verification, the administrator-approved Google Drive connection and {displayModel(configured.model)} will be ready for the workspace automatically.</span></div><label className="label">WhatsApp number with country code</label><input className="input" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="919876543210" /><button className="btn full" disabled={busy} onClick={() => sendOtp().catch(() => {})}>Send OTP</button><label className="label spaced">OTP</label><input className="input" value={otp} onChange={(event) => setOtp(event.target.value)} inputMode="numeric" maxLength={8} /><button className="btn full" disabled={busy} onClick={() => verifyOtp().catch(() => {})}>Verify & open workspace</button></div></section></div> : null}

      {selected ? <div className="modal-backdrop"><section className="modal review-modal" role="dialog" aria-modal="true"><div className="modal-head"><div><h2>Compare PDF line with ERP</h2><p>{selected.fileName} · Page {selected.page} · {selected.sourceRow}</p></div><button className="close" onClick={() => setSelected(null)}>×</button></div>
        <div className="mapping-chips" aria-label="Mapping checks">{[
          ["Job Card", draft.jobCardNumber || reviewSuggestionNumber, options.card && (!hasJobNumber(draft) || matchesJobNumber(options.card, draft)) && !cards.find(card => card.cardKey === draft.jobCardKey)?.nameConflict],
          ["Operation", draft.selectedOperationId, availability?.state === "available"],
          ["Machine", draft.actualMachineId, Boolean(draft.actualMachineId)],
          ["Date", draft.workDate, !dateWarning],
        ].map(([label, value, valid]) => <span key={label} className={`mapping-chip ${!value ? "red" : valid ? "green" : "yellow"}`}>{label}: {value || "missing"}{value && label === "Job Card" && !draft.jobCardSelectionConfirmed ? " · suggested, confirm" : ""}</span>)}</div>
        <div className="review-grid">
          <section className="review-pane source-pane"><div className="pane-heading"><h3>Source PDF page</h3><a className="source-link" target="_blank" rel="noreferrer" href={`/api/imports/${selected.fileId}/pdf#page=${selected.page}`}>Open ↗</a></div><PdfRowReference entry={selected} /><PdfPageViewer url={`/api/imports/${selected.fileId}/pdf`} pageNumber={selected.page} title={`${selected.fileName} page ${selected.page}`} /><p className="page-hint">Showing PDF page {selected.page}. On mobile, the page is rendered inside the app; use Open to view the original PDF.</p></section>
          <section className="review-pane extraction-pane"><h3>1. Check PDF data</h3><PdfRowReference entry={selected} compact />{selected.rawHeaderText ? <pre className="evidence">Header crop: {selected.rawHeaderText}</pre> : null}{dateWarning ? <p className="field-help error">Check the production date against the PDF before confirming.</p> : null}<pre className="evidence">{selected.originalSource?.rawText || selected.rawText}</pre><div className="form-grid">{extractionFields.map(([key, label, type]) => <label key={key}>{label}<input className="input" type={type} step={type === "number" ? "any" : undefined} value={draft[key] ?? ""} onChange={(event) => changeReviewField(key, event.target.value)} />{key === "clientName" && draft.learnedRuleSuggestions?.partyName ? <span className="field-help">Party alias suggestion: {draft.learnedRuleSuggestions.partyName} — confirm against ERP.</span> : null}</label>)}</div></section>
          <section className="review-pane erp-pane"><div className="pane-heading"><h3>2. Match ERP & save</h3><button className="btn secondary compact-btn" disabled={busy || !configured.erpLoggedIn} onClick={() => findCards()}>Find Job Card</button></div><div className="erp-card-field"><label htmlFor="review-erp-card">ERP Job Card{draft.previousJobCardNumber ? <span className="field-help">Previously suggested: JC {draft.previousJobCardNumber}. Check the ERP party, title and FY before saving.</span> : null}</label><ErpJobCardSelect key={selected.id} id="review-erp-card" value={draft.jobCardSelectionConfirmed ? draft.jobCardKey || "" : reviewSuggestionNumber ? "__suggested__" : ""} query={manualCardSearch} onQueryChange={setManualCardSearch} onSearch={searchCardsManually} searchEnabled={configured.erpLoggedIn} loading={busy} onChange={(event) => { chooseReviewCard(cards.find(item => item.cardKey === event.target.value)); }}><option value="">Select Job Card</option>{reviewSuggestionNumber ? <option value="__suggested__" disabled>JC {reviewSuggestionNumber} · Suggested — choose below to confirm</option> : null}{cards.map((card) => <option key={card.cardKey} value={card.cardKey} data-search-text={[card.jobNumber, ...(card.references || [])].join(" ")}>{card.idMatch ? `PDF Job ${draft.jobNumber} → ` : "By name: "}JC {card.jobCardNumber} · FY {card.financialYear} · {card.closed ? "closed" : card.status} · {card.clientName} · {card.jobName}{card.nameConflict ? " · name does not match" : card.score != null ? ` · ${Math.round(Number(card.score) * 100)}% match` : ""}</option>)}</ErpJobCardSelect>{cardSearchMessage ? <span className={`field-help search-feedback ${cards.length ? "found" : ""}`}>{cardSearchMessage}</span> : null}</div>
            {cards.length ? <div className="job-card-recommendations"><strong>ERP Job Card candidates</strong><small>Exact Job No. matches appear first. Different numbers are manual alternatives. Select a candidate to load its operations. Final confirmation stays on the same save button.</small>{cards.filter(card => card.idMatch || card.previousSuggestion || !card.closed).slice(0, 3).map(card => <button type="button" key={card.cardKey} disabled={busy} className={draft.jobCardKey === card.cardKey ? 'selected' : ''} onClick={() => { chooseReviewCard(card); }}><span><b>JC {card.jobCardNumber}</b> · {card.financialYear}{card.previousSuggestion ? " · Previously suggested" : ""}<small>{card.clientName || 'Party not recorded'} · {card.jobName || 'Job name not recorded'}{card.nameConflict ? ' · NAME/PARTY CONFLICT' : ''}{card.closed ? ' · CLOSED' : ''}</small></span><span>{draft.jobCardKey === card.cardKey ? (draft.jobCardSelectionConfirmed ? `Selected${card.score != null ? ` · ${Math.round(Number(card.score) * 100)}% match` : ''}` : 'Suggested — confirm') : card.idMatch ? 'Job No. matches — review details' : `${Math.round(Number(card.score || 0) * 100)}% text match${hasJobNumber(draft) ? ' · manual alternative' : ' · by name, confirm'}`}</span></button>)}</div> : null}
            {options.card ? <div className="erp-summary">JC {options.card.jobCardNumber} · Job {options.card.jobNumber || "—"}<br />{options.card.clientName} · {options.card.jobName}{hasJobNumber(draft) && matchesJobNumber(options.card, draft) ? <><br /><strong>PDF Job No. matches — verify party, title and FY</strong></> : <><br /><strong>Selected by name/manual choice — verify against the source</strong></>}</div> : null}
            <label>ERP operation {draft.sourceOperationMissing ? <span className="field-help error">Operation not written on PDF — confirm ERP selection</span> : draft.processType ? <span className="auto-note">From PDF: {draft.processType}</span> : null}<select className="input" disabled={!draft.jobCardNumber || !options.operations.length || availability?.state === "operation_not_in_erp"} value={draft.selectedOperationId || ""} onChange={(event) => { setReviewError(""); setDraft((value) => ({ ...value, selectedOperationId: event.target.value, operationSelectionManual: true })); }}><option value="">{draft.jobCardNumber ? "Select exact operation" : "Select Job Card first"}</option>{options.operations.map((operation) => <option key={operation.operationId} value={operation.operationId}>{operation.operationName} · #{operation.operationId} · {operation.component || "—"} · {operation.machineName || "—"} · pending {operation.pendingQty ?? "?"} {operation.unit}{selected.status === "PENDING_REVIEW" && String(operation.operationId) === String(draft.selectedOperationId) ? " · suggested — confirm" : ""}</option>)}</select>{!draft.jobCardNumber ? <span className="field-help">Select a Job Card to see its operation options and suggestions.</span> : null}{draft.sourceOperationMissing && draft.operationSuggestionReason ? <span className="field-help">Auto suggestion: {draft.operationSuggestionReason}</span> : null}</label>
            {availability?.state === "operation_not_in_erp" ? <p className="field-help error">{availability.message}</p> : null}
            {!draft.sourceOperationMissing && availability?.state !== "operation_not_in_erp" && operationMatch && operationMatch.suggestions.length && (operationMatch.confidence !== "high" || operationMatch.ambiguous) ? <div className="operation-suggestions"><strong>{operationMatch.confidence === "low" ? "Check PDF operation" : "Suggested ERP operations"}</strong><small>{operationMatch.pdfTerm ? `PDF term: ${operationMatch.pdfTerm}` : "PDF process missing"} · {operationMatch.ambiguous ? operationMatch.itemMatchReason || "Multiple close matches" : `${operationMatch.confidence} confidence`}</small><div>{operationMatch.suggestions.map((item) => <button key={item.operation.operationId} type="button" onClick={() => setDraft((value) => ({ ...value, selectedOperationId: String(item.operation.operationId), operationSelectionManual: true }))}>{item.operation.operationName} · #{item.operation.operationId} · {item.operation.component || item.operation.jobName || "item unverified"} <b>{Math.round(item.score * 100)}%</b></button>)}</div></div> : null}
            <label>Actual machine <span className="auto-note">From PDF header: {draft.sourceMachineName || "not read"}</span><select className="input" value={draft.actualMachineId || ""} onChange={(event) => { setReviewError(""); setDraft((value) => ({ ...value, actualMachineId: event.target.value })); }}><option value="">Select machine used</option>{reviewMachines.map((machine) => <option key={machine.id} value={machine.id}>{machine.name} (#{machine.id}){selected.status === "PENDING_REVIEW" && String(machine.id) === String(draft.actualMachineId) ? " · suggested — confirm" : ""}</option>)}</select>{!draft.sourceMachineName && selected.rawHeaderText ? <span className="field-help">HEADER_MACHINE_MISSING: top crop “{selected.rawHeaderText}”. ERP options: {reviewMachines.map((machine) => `${machine.name} (#${machine.id})`).join(", ") || "load a Job Card to view machines"}.</span> : null}{!draft.sourceMachineName && draft.actualMachineId ? <span className="field-help">Source: unique machine for operation — confirm</span> : null}{machineMatch ? <span className="field-help">{machineMatch.autoSelected && String(machineMatch.autoSelected.id) === String(draft.actualMachineId) ? `Auto: ${draft.sourceMachineName} → #${machineMatch.autoSelected.id} (${machineMatch.suggestions[0]?.reason === "Saved reviewer correction" ? "learned" : "header alias"})` : machineMatch.ambiguous ? "Several machine matches need review" : "Check the PDF machine against ERP"} · {machineMatch.confidence} confidence</span> : null}</label>
            {machinesLoading ? <p role="status">Loading ERP machines… Operations can be reviewed while this loads.</p> : null}
            {machinesError ? <div role="alert"><p>{machinesError}</p><button type="button" className="btn secondary compact-btn" disabled={machinesLoading} onClick={() => loadMachines(draft)}>Retry machines</button></div> : null}
            <div className="completion-grid"><label>Completed Qty ({reviewOperation?.unit || draft.unit || "sheets"})<input className="input" type="number" step="any" value={draft.quantity ?? ""} onChange={(event) => setDraft((value) => ({ ...value, quantity: event.target.value }))} /></label><label>Operator<input className="input" value={draft.operator ?? ""} onChange={(event) => setDraft((value) => ({ ...value, operator: event.target.value }))} /></label></div>
            {unitWarning ? <p className="field-help error" role="status">{unitWarning} Enter the completed quantity in ERP units above; saving will ask you to confirm this difference.</p> : null}
            <label>Remarks<textarea className="input textarea remarks" value={draft.remarks || ""} onChange={(event) => setDraft((value) => ({ ...value, remarks: event.target.value }))} /></label>


            {draft.sourceOperationMissing ? <p className="field-help error">{draft.selectedOperationId ? "ERP operation suggested/selected — verify it against the PDF before confirming." : "No unique operation match — select the correct ERP operation above."}</p> : null}
            {laminationSource(draft) ? <div className="review-gaps" role="status">Lamination is treated as the prior AUTO step. Manual lamination machines are excluded.</div> : null}
            {extractedQuantityWarning({ ...draft, originalSource: selected.originalSource, extractedQuantity: selected.extractedQuantity }).map(note => <p className="field-help error" key={note}>{note}</p>)}
            {jobIdentityConflict(draft, options.card) ? <label>Job name/party conflict resolution note<textarea className="input textarea" maxLength={1000} value={draft.conflictResolutionNote || ""} onChange={event => setDraft(value => ({ ...value, conflictResolutionNote: event.target.value }))} /></label> : null}
            {sourceJobNumber(selected) && Number(draft.jobNumber) > 0 && Number(draft.jobNumber) !== sourceJobNumber(selected) ? <label className="issue-checkbox"><input type="checkbox" checked={draft.jobNumberCorrectionConfirmedFor === Number(draft.jobNumber)} onChange={event => setDraft(value => ({ ...value, jobNumberCorrectionConfirmedFor: event.target.checked ? Number(value.jobNumber) : undefined }))} /> I confirm Job No. {sourceJobNumber(selected)} is incorrect and should be {draft.jobNumber}. Explain the correction in the source verification note below.</label> : null}
            <div className="source-review-checks"><strong>Confirm these checks with your source note</strong><ul>{rowIssues({ ...selected, ...draft }, { card: options.card }).filter(sourceReviewIssue).map(problem => <li key={problem.code}>{problem.title}: {problem.reason}</li>)}</ul></div><label>Source verification note<textarea className="input textarea" value={draft.reviewNote || ""} onChange={(event) => setDraft((value) => ({ ...value, reviewNote: event.target.value }))} placeholder="Verify the PDF page and ERP selection; explain any Job No. correction (minimum 8 characters)" /></label>
            <div className="safety-note">Confirm once to save this quantity directly to ERP. Warnings and excess overrides are recorded in history.</div>
          </section>
        </div>
        <div className="modal-footer">{canIgnoreEntry(selected) ? <button className="btn secondary" disabled={busy} onClick={() => ignoreSource(selected, { closeReview: true })}>Ignore</button> : null}<button className="btn danger" disabled={busy || Boolean(selected.attemptId) || ["QUEUED", "RUNNING"].includes(selected.saveQueue?.status)} onClick={() => run(`/api/entries/${selected.id}/reject`, { method: "POST" }, true).catch(() => {})}>Reject row</button>{reviewError ? <p className="modal-notice" role="alert">{reviewError}</p> : null}<div className="toolbar"><button className="btn secondary" onClick={() => setSelected(null)}>Close</button><button className="btn" disabled={busy || Boolean(selected.attemptId) || ["QUEUED", "RUNNING"].includes(selected.saveQueue?.status)} onClick={() => confirmMatch().catch(() => {})}>{liveModeEnabled(configured.pdfWriteMode) ? "Confirm & save to ERP" : "Confirm ERP mapping"}</button></div></div>
      </section></div> : null}
      {pageOperation ? <IssuePopup key={`page:${pageOperation.fileId}:${pageOperation.page}`} mode="page_operation" row={pageOperation} issues={[issue('page_operation', 'Choose page operation', 'Operation is missing on this page. Set an existing ERP operation as a page suggestion; each row still needs confirmation.')]} operations={pageOperation.names.map(operationName => ({ operationName }))} onChange={patch => setPageOperation(value => ({ ...value, ...patch }))} onClose={() => setPageOperation(null)} onSubmit={async values => { await run('/api/entries/page-operation', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fileId: pageOperation.fileId, page: pageOperation.page, operationName: pageOperation.processType, note: values[0].remark }) }); if (selected?.fileId === pageOperation.fileId && selected.page === pageOperation.page) setDraft(value => ({ ...value, processType: pageOperation.processType, selectedOperationId: '', operationConfirmedByReviewer: false })); setPageOperation(null); }} /> : null}

      {issueDialog ? <IssuePopup key={`${issueDialog.mode}:${issueDialog.row?.id}`} loading={busy} sharedConfirmation={issueDialog.mode === 'save_confirmation'} mode={issueDialog.mode === 'annotation' ? 'annotation' : 'resolve'} row={issueDialog.mode === 'annotation' ? annotationDraft : ['save_error', 'save_confirmation'].includes(issueDialog.mode) ? issueDialog.row : { ...issueDialog.row, ...draft }} issues={issueDialog.problems.length ? issueDialog.problems : [issue('source_review', 'Confirm source review', 'Check this row against the source and ERP.', 'CONFIRM')]} cards={cards} operations={options.operations} machines={options.machines} onChange={patch => {
        if (issueDialog.mode === 'annotation') { setAnnotationDraft(value => ({ ...value, ...patch })); return; }
        if ('jobCardNumber' in patch) { chooseReviewCard(cards.find(card => card.cardKey === patch.jobCardKey)); return; }
        const next = { ...draft, ...patch };
        if (patch.selectedOperationId) { next.operationConfirmedByReviewer = true; next.operationSelectionManual = true; next.operationName = options.operations.find(value => String(value.operationId) === String(patch.selectedOperationId))?.operationName; }
        if (patch.actualMachineId) next.actualMachineName = options.machines.find(value => String(value.id) === String(patch.actualMachineId))?.name;
        setDraft(next);
        if (patch.jobCardNumber) loadOptions(patch.jobCardNumber, next);
      }} onFindCards={() => findCards()} onPageOperation={() => openPageOperation(issueDialog.row)} onVerify={async () => { await run(`/api/entries/${issueDialog.row.id}/verify`, { method: 'POST' }); setIssueDialog(null); setSelected(null); }} onReject={async () => { await run(`/api/entries/${issueDialog.row.id}/reject`, { method: 'POST' }); setIssueDialog(null); setSelected(null); }} onClose={() => { warningOpen.current = false; setIssueDialog(null); }} onSubmit={async values => {
        if (issueDialog.mode === 'save_confirmation') {
          await run('/api/entries/save-queue', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [issueDialog.row.id], directSave: false, warningConfirmationToken: issueDialog.row.pendingSaveWarningToken, overQuantityOverride: values.some(value => value.code === 'qty_over_pending' && value.override), resolutionRemark: values[0].remark, resolutionInputs: values }) });
          warningOpen.current = false; setIssueDialog(null);
        }
        else if (issueDialog.mode === 'annotation') { await run(`/api/entries/${issueDialog.row.id}/annotations`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ remark: values[0].remark, issueCode: annotationDraft.annotationIssueCode || 'remark_update', ...(annotationDraft.localJobNumber ? { jobNumber: Number(annotationDraft.localJobNumber) } : {}) }) }); setIssueDialog(null); }
        else if (issueDialog.mode === 'save_error') { await refresh(); setIssueDialog(null); }
        else await confirmMatch(true, values);
      }} /> : null}
    </div>
  );
}
