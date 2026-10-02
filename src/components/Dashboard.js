"use client";

import Image from "next/image";
import AiConnections from "@/components/AiConnections";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { chooseMachine, chooseOperation, jobNumberFromText, processFromFilename, repairExtractedJobName, repairExtractedProcess, repairKnownRegisterTerms } from "@/lib/production-auto-match";
import PdfPageViewer from "@/components/PdfPageViewer";
import SidebarIcon from "@/components/SidebarIcon";
import LoginPage from "@/components/LoginPage";
import { rankOperationCandidates } from "@/lib/operation-matcher.mjs";
import { dateFromEvidence, normalizeProductionDate, productionDateNeedsConfirmation } from "@/lib/production-date.mjs";
import { operationAvailability } from "@/lib/job-card-match.mjs";
import { bulkReviewEligibility } from "@/lib/bulk-review.mjs";
import { headerShift, rankMachineCandidates, suggestProductionMachine } from "@/lib/machine-matcher.mjs";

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
  if (entry.status === "TRIAL_SAVED") return { label: "Saved in trial", tone: "saved", detail: entry.trialCompletionId ? `Trial ID ${entry.trialCompletionId} · no live ERP write` : "No live ERP write." };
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
  if (entry.autoReadiness?.state === "operation_not_in_erp") return { label: "Operation not in ERP", tone: "blocked", detail: entry.autoReadiness.remarks?.join(" ") };
  if (entry.autoReadiness?.state === "READY") return { label: "Ready to entry", tone: "ready", detail: entry.autoReadiness.remarks?.join(" ") || "Automatic ERP check passed." };
  if (entry.autoReadiness?.state === "WARNING") return { label: "Warning", tone: "verify", detail: entry.autoReadiness.remarks?.join(" ") || "Check the ERP caution before continuing." };
  if (entry.autoReadiness?.state === "REVIEW_REQUIRED") return { label: "Review required", tone: "review", detail: entry.autoReadiness.remarks?.join(" ") || "Automatic match needs human review." };
  return { label: "Review required", tone: "review", detail: "Confirm Job Card, operation, quantity and machine." };
}

function readinessBucket(entry) {
  if (entry.status === "SAVED") return "saved";
  if (entry.status === "TRIAL_SAVED") return "trial";
  if (entry.status === "MATCHED" && !entry.acceptedWarnings?.length) return "ready";
  if (entry.autoReadiness?.state === "READY") return "ready";
  if (entry.autoReadiness?.state === "WARNING" || entry.pendingWarnings?.length || entry.acceptedWarnings?.length) return "warning";
  if (entry.lastValidationError?.includes("pending quantity")) return "warning";
  if (entry.status === "PENDING_REVIEW" && entry.autoReadiness?.state === "operation_not_in_erp") return "operation_not_in_erp";
  if (entry.status === "PENDING_REVIEW") return "review";
  return "other";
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

async function requestJson(url, options) {
  const { timeoutMs, ...fetchOptions } = options || {};
  const controller = new AbortController();
  const timeout = timeoutMs ? window.setTimeout(() => controller.abort(), timeoutMs) : null;
  let response;
  try {
    response = await fetch(url, { ...fetchOptions, signal: fetchOptions.signal || controller.signal });
  } catch (error) {
    if (error.name === "AbortError") throw new Error("Request timed out. Check the Google Drive connection and try again.");
    throw error;
  } finally {
    if (timeout) window.clearTimeout(timeout);
  }
  const body = await response.json();
  if (!response.ok) {
    const error = new Error(body.error || "Request failed.");
    error.status = response.status;
    error.details = body;
    throw error;
  }
  return body;
}

export default function Dashboard({ session }) {
  const router = useRouter();
  const [data, setData] = useState(() => ({ ...initial, configured: { erpLoggedIn: Boolean(session), erpAdmin: Boolean(session?.admin) } }));
  const [sessionExpired, setSessionExpired] = useState(!session);
  const [signingOut, setSigningOut] = useState(false);
  const [activeView, setActiveView] = useState("overview");
  const [menuSearch, setMenuSearch] = useState("");
  const [selectedFileId, setSelectedFileId] = useState("");
  const [selectedBulkIds, setSelectedBulkIds] = useState([]);
  const [bulkReviewNote, setBulkReviewNote] = useState("");
  const [driveLink, setDriveLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [loginOpen, setLoginOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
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
  const [entrySort, setEntrySort] = useState("file-page");
  const readinessRunning = useRef(false);
  const [cards, setCards] = useState([]);
  const [options, setOptions] = useState({ card: null, operations: [], machines: [] });
  const [skillsDraft, setSkillsDraft] = useState(null);

  const jsonCall = useCallback(async (url, options) => {
    try {
      return await requestJson(url, options);
    } catch (error) {
      if (error.status === 401) {
        setSessionExpired(true);
        setData(initial);
        window.location.replace("/");
      }
      throw error;
    }
  }, []);

  const refresh = useCallback(async () => {
    const body = await jsonCall("/api/imports", { cache: "no-store" });
    setData(body);
    return body;
  }, [jsonCall]);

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
  }, [refresh, jsonCall]);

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
    requestJson("/api/imports", { cache: "no-store" })
      .then((body) => { if (active) setData(body); })
      .catch((error) => {
        if (!active) return;
        if (error.status === 401) {
          setSessionExpired(true);
          setData(initial);
          window.location.replace("/");
        } else setMessage(error.message);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const unchecked = data.entries.some((entry) => entry.status === "PENDING_REVIEW" && entry.autoReadiness?.version !== 8);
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
      if (error.status === 401) {
        return;
      }
      setMessage(error.message);
      throw error;
    } finally { setBusy(false); }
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

  function processNext() {
    const next = data.files.find((file) => file.status === "QUEUED");
    if (!next) return setMessage("No queued PDF is available for extraction.");
    run(`/api/imports/${next.id}/extract`, { method: "POST" }).catch(() => {});
  }

  function reextractFile(file) {
    const confirmed = window.confirm(`Re-extract ${file.name}?\n\nThis will use OpenAI tokens. Pending and rejected rows will be replaced; matched, sending, verification-required, and saved ERP rows will be preserved.`);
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
    // Repair older imported rows at review time too, so users do not need to
    // re-import a PDF just to recover a labelled Job Name split across fields.
    const entry = repairKnownRegisterTerms(repairExtractedProcess(repairExtractedJobName(sourceEntry)));
    const nextDraft = Object.fromEntries(editableFields.map(([key]) => [key, entry[key] ?? ""]).concat([
      ["jobCardKey", entry.jobCardKey ?? entry.autoReadiness?.suggestedJobCardKey ?? ""],
      ["jobCardNumber", entry.jobCardNumber ?? entry.autoReadiness?.suggestedJobCardNumber ?? ""],
      ["selectedOperationId", entry.selectedOperationId ?? entry.autoReadiness?.suggestedOperationId ?? ""],
      ["actualMachineId", entry.actualMachineId ?? entry.autoReadiness?.suggestedMachineId ?? ""], ["remarks", entry.remarks || defaultRemarks(entry)],
      ["reviewNote", entry.reviewNote || "PDF page and ERP mapping confirmed."],
    ]));
    nextDraft.workDate = normalizeProductionDate(entry.workDate) || dateFromEvidence(entry.rawText) || "";
    nextDraft.shift ||= headerShift(entry.rawText) || "";
    const visibleJobNumber = jobNumberFromText(entry.rawText);
    if (visibleJobNumber && Number(nextDraft.jobNumber) !== visibleJobNumber) {
      nextDraft.jobNumber = visibleJobNumber;
      nextDraft.jobCardNumber = "";
      nextDraft.selectedOperationId = "";
      nextDraft.actualMachineId = "";
    }
    // The visible page/header process is more specific than the document's
    // broad filename category (for example, FOLDING inside binding-2-v2.pdf).
    setSelected(entry);
    setDraft(nextDraft);
    setReviewError("");
    setCardSearchMessage("");
    setCards([]);
    setOptions({ card: null, operations: [], machines: [] });
    if (configured.erpLoggedIn) loadMachines(nextDraft);
    if (configured.erpLoggedIn && (nextDraft.jobNumber || nextDraft.jobNameSearch || nextDraft.jobName)) findCards(nextDraft, entry.fileName);
  }

  async function findCards(source = draft, filename = selected?.fileName) {
    const lookup = String(source.jobNumber || source.jobNameSearch || source.jobName || "").trim();
    if (!lookup) return setMessage("Enter a PDF Job No. or Job Name.");
    setBusy(true);
    setCardSearchMessage(`Searching ERP for Job Cards closest to “${lookup}”…`);
    try {
      const params = new URLSearchParams({ search: lookup });
      if (source.jobName) params.set("jobName", source.jobName);
      if (source.jobNameSearch) params.set("jobNameSearch", source.jobNameSearch);
      if (source.clientName) params.set("clientName", source.clientName);
      if (source.reference) params.set("reference", source.reference);
      if (source.processType) params.set("processType", source.processType);
      if (source.workDate) params.set("workDate", source.workDate);
      const body = await jsonCall(`/api/erp/job-cards?${params.toString()}`, { cache: "no-store" });
      setOptions(value => ({ ...value, card: null, operations: [] }));
      setCards(body.cards);
      const resultMessage = body.jobNameMatchScore
        ? `${body.cards.length} ERP candidates were compared using ${body.matchMethod?.startsWith("ai") ? "OpenAI" : "backend text matching"}. The closest Job Name match is ${body.jobNameMatchScore}%${body.autoSelected ? " and was selected for review" : "—confidence was too low for automatic selection"}.${body.matchReason ? ` ${body.matchReason}` : ""}`
        : body.cards.length
          ? `${body.cards.length} ERP Job Card candidates were found, but no strong unique match was available. Select one manually.`
          : `No ERP Job Card candidate was found${body.searchedTerms?.length ? ` (searched: ${body.searchedTerms.join(", ")})` : ""}.${body.aiNote ? ` ${body.aiNote}` : ""}`;
      setMessage(resultMessage);
      setCardSearchMessage(resultMessage);
      const match = body.cards.find(card => card.cardKey === source.jobCardKey)
        || body.cards.find(card => card.cardKey === body.suggestedJobCardKey) || body.cards[0];
      if (match && !match.nameConflict) {
        const next = { ...source, jobCardNumber: String(match.jobCardNumber), jobCardKey: match.cardKey, selectedOperationId: "" };
        setDraft(value => ({ ...value, ...next, actualMachineId: value.actualMachineId || next.actualMachineId }));
        await loadOptions(match.jobCardNumber, next, filename);
      } else if (match?.nameConflict) {
        setDraft(value => ({ ...value, jobCardNumber: "", jobCardKey: "", selectedOperationId: "" }));
      }
    } catch (error) { setMessage(error.message); setReviewError(error.message); setCardSearchMessage(error.message); }
    finally { setBusy(false); }
  }

  async function loadMachines(source) {
    try {
      const body = await jsonCall("/api/erp/machines", { cache: "no-store" });
      const machine = chooseMachine(body.machines, source.sourceMachineName, data.skills?.machineAliases, "", data.skills?.learnedMachineAliases);
      setOptions(value => ({ ...value, machines: body.machines }));
      if (machine) setDraft(value => ({ ...value, actualMachineId: String(machine.id) }));
    } catch (error) { setReviewError(error.message); }
  }

  async function loadOptions(jobCardNumber, source = draft, filename = selected?.fileName) {
    if (!jobCardNumber) return setOptions({ card: null, operations: [], machines: [] });
    setBusy(true);
    try {
      const body = await jsonCall(`/api/erp/job-cards/${jobCardNumber}/options?${new URLSearchParams({ cardKey: source.jobCardKey || "" })}`, { cache: "no-store" });
      setOptions(body);
      setDraft((value) => {
        let machine = chooseMachine(body.machines, source.sourceMachineName, data.skills?.machineAliases, "", data.skills?.learnedMachineAliases);
        const operation = chooseOperation(body.operations, { ...source, machineId: machine?.id, filename, operationAliases: data.skills?.operationAliases, machineAliases: data.skills?.machineAliases, learnedOperationAliases: data.skills?.learnedOperationAliases }) || (!source.processType && body.operations.length === 1 ? body.operations[0] : null);
        const availability = operationAvailability(body.operations, { ...source, ...data.skills });
        machine ||= suggestProductionMachine(body.machines, source, body.operations, data.skills).machine;
        return {
          ...value,
          jobCardKey: body.card.cardKey,
          jobCardNumber: String(jobCardNumber),
          selectedOperationId: availability.state === "operation_not_in_erp" ? "" : value.selectedOperationId || (operation ? String(operation.operationId) : ""),
          actualMachineId: machine ? String(machine.id) : value.actualMachineId || "",
        };
      });
    } catch (error) { setMessage(error.message); setReviewError(error.message); }
    finally { setBusy(false); }
  }

  async function confirmMatch(warningAccepted = false) {
    const failReview = (text) => { setMessage(text); setReviewError(text); };
    setReviewError("");
    if (!configured.erpLoggedIn) return failReview("Paras ERP sign-in is required. Close this review and sign in to ERP.");
    if (!draft.jobCardNumber) return failReview("Select an ERP Job Card.");
    if (!draft.selectedOperationId) return failReview("Select an ERP operation.");
    if (!draft.actualMachineId) return failReview("Select the actual machine.");
    if (!draft.quantity || Number(draft.quantity) <= 0) return failReview("Completed quantity must be greater than zero.");
    if ((draft.reviewNote || "").trim().length < 8) return failReview("Enter a source verification note of at least 8 characters.");
    const numberOrNull = (value) => value === "" || value == null ? null : Number(value);
    const payload = {
      ...Object.fromEntries(editableFields.map(([key, , type]) => [key, type === "number" ? numberOrNull(draft[key]) : (draft[key] || null)])),
      jobCardKey: draft.jobCardKey || undefined,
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

  async function approveSelectedRows() {
    const ids = selectedBulkIds.filter((id) => data.entries.some((entry) => entry.id === id && !bulkReviewEligibility(entry)));
    if (!ids.length || bulkReviewNote.trim().length < 8) return setMessage("Select ready rows and enter a source verification note of at least 8 characters.");
    if (!window.confirm(`Confirm that you checked the source PDF pages for all ${ids.length} selected rows and approve their ERP mappings?`)) return;
    try {
      const result = await run("/api/entries/bulk-review", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids, reviewNote: bulkReviewNote.trim() }) });
      setSelectedBulkIds([]);
      const skipped = result.results?.filter((item) => item.status === "SKIPPED") || [];
      if (skipped.length) setMessage(`${result.message} First skipped row: ${skipped[0].reason}`);
    } catch { /* run shows the request error */ }
  }

  async function saveAllApproved() {
    const ids = data.entries.filter((entry) => entry.status === "MATCHED" && entry.reviewed).map((entry) => entry.id);
    if (!ids.length) return setMessage("No approved rows are ready to save.");
    const mode = configured.pdfWriteMode || "live";
    if (!window.confirm(`Save ${ids.length} approved rows in ${mode === "live" ? "live Paras ERP" : mode === "trial" ? "the trial database" : "dry-run mode"}? Each row is checked for duplicates first.`)) return;
    setBusy(true);
    let saved = 0;
    let skipped = 0;
    try {
      for (let index = 0; index < ids.length; index += 20) {
        const result = await jsonCall("/api/entries/bulk-save", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: ids.slice(index, index + 20) }) });
        saved += result.saved || 0;
        skipped += result.results?.filter((item) => item.status === "SKIPPED").length || 0;
        setMessage(`Save progress: ${Math.min(index + 20, ids.length)}/${ids.length} checked…`);
      }
      await refresh();
      setMessage(`${saved}/${ids.length} rows saved in ${mode === "live" ? "ERP" : mode === "trial" ? "trial database" : "dry-run"}.${skipped ? ` ${skipped} skipped; inspect individual rows.` : ""}`);
    } catch (error) { setMessage(`Bulk save stopped: ${error.message}`); }
    finally { setBusy(false); }
  }

  const configured = data.configured || {};
  const displayedSkills = skillsDraft || data.skills || emptySkills;
  const maxExtractionAttempts = Number(configured.maxExtractionAttempts) || 3;
  const entryStats = {
    review: data.entries.filter((entry) => !entry.status || entry.status === "PENDING_REVIEW").length,
    matched: data.entries.filter((entry) => entry.status === "MATCHED").length,
    saved: data.entries.filter((entry) => entry.status === "SAVED").length,
    trial: data.entries.filter((entry) => entry.status === "TRIAL_SAVED").length,
    verify: data.entries.filter((entry) => ["SENDING", "VERIFICATION_REQUIRED"].includes(entry.status)).length,
  };
  const readinessStats = data.entries.reduce((stats, entry) => {
    const bucket = readinessBucket(entry);
    if (bucket !== "other") stats[bucket] += 1;
    return stats;
  }, { ready: 0, warning: 0, review: 0, saved: 0, trial: 0, operation_not_in_erp: 0 });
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
    if (entrySort === "priority") {
      const priority = { review: 0, warning: 1, ready: 2, trial: 3, saved: 4, other: 5 };
      const priorityDifference = priority[readinessBucket(left)] - priority[readinessBucket(right)];
      if (priorityDifference) return priorityDifference;
    }
    return entryFileName(left).localeCompare(entryFileName(right), undefined, { numeric: true })
      || entryPageNumber(left) - entryPageNumber(right)
      || String(left.shift || "").localeCompare(String(right.shift || ""))
      || entryRowNumber(left) - entryRowNumber(right);
  });
  const filteredInsights = {
    machines: new Set(filteredEntries.map(effectiveMachine).filter(Boolean)).size,
    jobCards: new Set(filteredEntries.map(effectiveJobCard).filter(Boolean).map(String)).size,
    lowConfidence: filteredEntries.filter((entry) => (Number(entry.extractionConfidence) || 0) < 75).length,
  };
  const selectedQueueFile = data.files.find((file) => file.id === selectedFileId) || data.files[0] || null;
  const selectedQueueEntries = selectedQueueFile
    ? data.entries.filter((entry) => entry.fileId === selectedQueueFile.id)
    : [];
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
  const showMenuItem = (label) => label.toLowerCase().includes(menuSearch.trim().toLowerCase());
  const operationMatch = selected && options.operations.length ? rankOperationCandidates(options.operations, {
    ...draft, machineId: draft.actualMachineId, filename: selected.fileName, operationAliases: data.skills?.operationAliases,
    learnedOperationAliases: data.skills?.learnedOperationAliases,
  }) : null;
  const availability = selected && options.card ? operationAvailability(options.operations, { ...draft, ...data.skills }) : null;
  const dateWarning = selected ? productionDateNeedsConfirmation({ ...selected, workDate: draft.workDate }) : false;
  const machineMatch = selected && options.machines.length ? rankMachineCandidates(options.machines, draft.sourceMachineName, data.skills) : null;
  const reviewGaps = selected ? [
    !draft.workDate && "production date",
    !draft.processType && "PDF operation",
    !draft.sourceMachineName && "PDF machine",
    !draft.quantity && "quantity",
    !draft.jobNumber && !draft.jobName && "Job No. or Job Name",
  ].filter(Boolean) : [];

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
          {showMenuItem("Overview") ? <button className={activeView === "overview" ? "active" : ""} onClick={() => setActiveView("overview")}><span className="nav-icon"><SidebarIcon name="home" /></span><span>Overview</span></button> : null}
          {showMenuItem("Documents") ? <button className={activeView === "queue" ? "active" : ""} onClick={() => setActiveView("queue")}><span className="nav-icon"><SidebarIcon name="document" /></span><span>Documents</span><b>{data.files.length}</b></button> : null}
          {showMenuItem("ERP mapping") ? <button className={activeView === "mapping" ? "active" : ""} onClick={() => setActiveView("mapping")}><span className="nav-icon"><SidebarIcon name="mapping" /></span><span>ERP mapping</span><b>{entryStats.review}</b></button> : null}
          <p>Manage</p>
          {showMenuItem("Connections") ? <button className={activeView === "connections" ? "active" : ""} onClick={() => setActiveView("connections")}><span className="nav-icon"><SidebarIcon name="settings" /></span><span>Connections</span></button> : null}
          {showMenuItem("Skills") ? <button className={activeView === "skills" ? "active" : ""} onClick={() => setActiveView("skills")}><span className="nav-icon"><SidebarIcon name="sparkle" /></span><span>Skills</span></button> : null}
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
        {message ? <div className="notice" role="status" aria-live="polite"><span className="notice-icon">i</span><span>{message}</span></div> : null}
        {activeView === "overview" ? <><section className="overview-hero"><div><p className="section-kicker">Production operations</p><h1>Your production workspace</h1><p>Convert Drive PDFs into structured production rows, validate them against live ERP data, and save audited completion records.</p><div className="hero-actions"><button className="btn" onClick={() => setActiveView("queue")}>Open documents</button><button className="btn secondary" onClick={() => setActiveView("mapping")}>Review ERP mapping</button></div></div></section><section className="workflow-stats">
          <div><span>Needs review</span><b>{entryStats.review}</b><small>Awaiting confirmation</small></div><div><span>Matched</span><b>{entryStats.matched}</b><small>Ready for ERP</small></div>
          <div><span>Verify</span><b>{entryStats.verify}</b><small>Check write status</small></div><div><span>Saved in ERP</span><b>{entryStats.saved}</b><small>Completed records</small></div>
        </section><section className="overview-grid"><button onClick={() => setActiveView("queue")}><span className="overview-icon">▤</span><span><strong>Document queue</strong><small>{data.files.length} source PDFs · {data.stats.queued} waiting</small></span><b>→</b></button><button onClick={() => setActiveView("mapping")}><span className="overview-icon">✓</span><span><strong>ERP mapping</strong><small>{entryStats.review} rows need review</small></span><b>→</b></button><button onClick={() => setActiveView("connections")}><span className="overview-icon">⚙</span><span><strong>Connections</strong><small>{configured.googleConnected || configured.driveAuth ? "Drive ready" : "Drive setup required"} · {configured.openai ? "AI ready" : "AI unavailable"}</small></span><b>→</b></button></section></> : null}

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
              <AiConnections isAdmin={configured.erpAdmin} call={jsonCall} onChanged={refresh} />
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

        {activeView === "queue" ? <section className="card queue-card view-panel"><div className="card-head"><div><p className="section-kicker">Extraction</p><h2>PDF processing queue</h2><p>Select a document to inspect its data and available actions.</p></div><div className="toolbar"><button className="btn secondary" disabled={busy} onClick={() => refresh().catch((error) => setMessage(error.message))}>Refresh</button><button className="btn" disabled={busy || !configured.erpLoggedIn || !configured.mongodb || !configured.openai} onClick={processNext}>Process next</button></div></div>
            <div className="stats"><div className="stat"><span>Queued</span><b>{data.stats.queued}</b></div><div className="stat"><span>Running</span><b>{data.stats.extracting}</b></div><div className="stat"><span>Extracted</span><b>{data.stats.extracted}</b></div><div className="stat"><span>Duplicate</span><b>{data.stats.duplicate || 0}</b></div><div className="stat"><span>Failed</span><b>{data.stats.failed}</b></div></div>
            {data.files.length ? <div className="queue-workspace">
              <aside className="queue-master" aria-label="PDF files"><div className="queue-master-head"><span>Source PDFs</span><b>{data.files.length}</b></div><div className="queue-file-list">{data.files.map((file) => <button type="button" key={file.id} className={`queue-file ${selectedQueueFile?.id === file.id ? "active" : ""}`} onClick={() => setSelectedFileId(file.id)}><span className="queue-file-icon">PDF</span><span className="queue-file-copy"><strong>{file.name}</strong><small>{file.entryCount ?? 0} rows · {file.status.toLowerCase().replaceAll("_", " ")}</small></span><span className={`queue-status-dot ${file.status}`} /></button>)}</div></aside>
              <section className="queue-detail">{selectedQueueFile ? <><div className="queue-detail-head"><div><span className="detail-kicker">Selected document</span><h3>{selectedQueueFile.name}</h3><p>{selectedQueueFile.driveFileId}</p></div><span className={`pill ${selectedQueueFile.status}`}>{selectedQueueFile.status}</span></div><div className="document-facts"><div><span>Extracted rows</span><b>{selectedQueueFile.entryCount ?? 0}</b></div><div><span>File size</span><b>{selectedQueueFile.size ? `${(Number(selectedQueueFile.size) / 1024 / 1024).toFixed(1)} MB` : "—"}</b></div><div><span>Last updated</span><b>{selectedQueueFile.updatedAt ? new Date(selectedQueueFile.updatedAt).toLocaleDateString("en-IN") : "—"}</b></div></div>{selectedQueueFile.error ? <div className="document-alert">{selectedQueueFile.error}</div> : null}<div className="document-actions"><a className="btn secondary compact-btn" href={`/api/imports/${selectedQueueFile.id}/pdf`} target="_blank" rel="noreferrer">Open PDF ↗</a>{selectedQueueFile.status === "QUEUED" ? <button className="btn compact-btn" disabled={busy || !configured.erpLoggedIn || !configured.openai} onClick={() => run(`/api/imports/${selectedQueueFile.id}/extract`, { method: "POST" }).catch(() => {})}>Process this PDF</button> : null}{selectedQueueFile.status === "FAILED" && Number(selectedQueueFile.attempts || 0) < maxExtractionAttempts ? <button className="btn compact-btn" disabled={busy || !configured.erpLoggedIn || !configured.openai} onClick={() => run(`/api/imports/${selectedQueueFile.id}/extract`, { method: "POST" }).catch(() => {})}>Retry PDF ({Number(selectedQueueFile.attempts || 0)}/{maxExtractionAttempts})</button> : null}{selectedQueueFile.status === "FAILED" && Number(selectedQueueFile.attempts || 0) >= maxExtractionAttempts ? <span className="retry-limit-note">Retry limit reached · review the source PDF</span> : null}{selectedQueueFile.status === "EXTRACTED" ? <button className="btn secondary compact-btn" disabled={busy || !configured.erpLoggedIn || !configured.openai} onClick={() => reextractFile(selectedQueueFile)}>Re-extract</button> : null}</div><div className="document-rows-head"><span>Extracted data</span><b>{selectedQueueEntries.length} visible rows</b></div>{selectedQueueEntries.length ? <div className="document-row-list">{selectedQueueEntries.slice(0, 8).map((entry) => <button type="button" key={entry.id} onClick={() => openReview(entry)}><span><strong>{entry.jobName || `Job ${entry.jobNumber || "—"}`}</strong><small>{entry.clientName || "Client not captured"} · {entry.processType || "Process pending"}</small></span><span>{entry.quantity ?? "—"} {entry.unit || ""}</span></button>)}</div> : <div className="detail-empty">No extracted rows available for this document yet.</div>}</> : null}</section>
            </div> : <div className="empty"><b>No PDFs in the queue</b>Paste a Drive link to add source documents.</div>}
            <div className="import-json-action"><div><strong>Already have verified extraction data?</strong><p className="sub">Load the supplied JSON without using OpenAI tokens.</p></div><button className="btn secondary compact-btn" disabled={busy || !configured.erpLoggedIn || !configured.mongodb} onClick={() => run("/api/imports/pre-extracted", { method: "POST" }).catch(() => {})}>Import JSON</button></div>
          </section> : null}

        {activeView === "mapping" ? <section className="card entries view-panel"><div className="card-head"><div><h2>Extracted rows → ERP mapping</h2><p>Automatic read-only readiness checks run after ERP sign-in; final human review is required.</p></div><div className="readiness-controls"><span className="pill EXTRACTED">STEP 02–03</span><button className="btn secondary compact-btn" disabled={readinessBusy || !configured.erpLoggedIn} onClick={() => runReadiness()}>{readinessBusy ? "Checking…" : "Run ERP readiness"}</button></div></div>
          <div className="readiness-summary">
            <button type="button" className={readinessFilter === "ready" ? "active" : ""} onClick={() => setReadinessFilter((value) => value === "ready" ? "all" : "ready")}><span>Ready to entry</span><b>{readinessStats.ready}</b></button>
            <button type="button" className={readinessFilter === "warning" ? "active" : ""} onClick={() => setReadinessFilter((value) => value === "warning" ? "all" : "warning")}><span>Warnings</span><b>{readinessStats.warning}</b></button>
            <button type="button" className={readinessFilter === "review" ? "active" : ""} onClick={() => setReadinessFilter((value) => value === "review" ? "all" : "review")}><span>Review required</span><b>{readinessStats.review}</b></button>
            <button type="button" className={readinessFilter === "saved" ? "active saved" : "saved"} onClick={() => setReadinessFilter((value) => value === "saved" ? "all" : "saved")}><span>Saved in ERP</span><b>{readinessStats.saved}</b></button>
            <button type="button" className={readinessFilter === "trial" ? "active saved" : "saved"} onClick={() => setReadinessFilter((value) => value === "trial" ? "all" : "trial")}><span>Saved in trial</span><b>{readinessStats.trial}</b></button>
          </div>
          <div className="mapping-filter-panel">
            <div className="mapping-filters">
              <label className="search-filter">Search rows<input className="input" type="search" value={entrySearch} onChange={(event) => setEntrySearch(event.target.value)} placeholder="Job no., client, reference…" /></label>
              <label>Readiness<select className="input" value={readinessFilter} onChange={(event) => setReadinessFilter(event.target.value)}><option value="all">All readiness</option><option value="ready">Ready to entry ({readinessStats.ready})</option><option value="warning">Warnings ({readinessStats.warning})</option><option value="review">Review required ({readinessStats.review})</option><option value="operation_not_in_erp">Operation not in ERP ({readinessStats.operation_not_in_erp})</option><option value="saved">Saved in ERP ({readinessStats.saved})</option><option value="trial">Saved in trial ({readinessStats.trial})</option></select></label>
              <label>Machine<select className="input" value={machineFilter} onChange={(event) => setMachineFilter(event.target.value)}><option value="">All machines</option>{machineOptions.map((machine) => <option key={machine} value={machine}>{machine}</option>)}<option value="__missing__">Machine not captured</option></select></label>
              <label>Process<select className="input" value={processFilter} onChange={(event) => setProcessFilter(event.target.value)}><option value="">All processes</option>{processOptions.map((process) => <option key={process} value={process}>{process}</option>)}</select></label>
              <label>Source PDF<select className="input" value={fileFilter} onChange={(event) => setFileFilter(event.target.value)}><option value="">All PDFs</option>{fileOptions.map((fileName) => <option key={fileName} value={fileName}>{fileName}</option>)}</select></label>
              <label>ERP Job Card<select className="input" value={jobCardFilter} onChange={(event) => setJobCardFilter(event.target.value)}><option value="">All Job Cards</option>{jobCardOptions.map((jobCard) => <option key={jobCard} value={jobCard}>JC {jobCard}</option>)}</select></label>
              <label>Confidence<select className="input" value={confidenceFilter} onChange={(event) => setConfidenceFilter(event.target.value)}><option value="all">All confidence</option><option value="low">Needs check · below 75%</option><option value="medium">Medium · 75–89%</option><option value="high">High · 90%+</option></select></label>
              <label>Sort by<select className="input" value={entrySort} onChange={(event) => setEntrySort(event.target.value)}><option value="file-page">PDF → page order</option><option value="priority">Action priority</option><option value="confidence-asc">Lowest confidence first</option><option value="confidence-desc">Highest confidence first</option><option value="job">Job number</option><option value="machine">Machine</option></select></label>
            </div>
            <div className="filter-footer">
              <div className="filter-result">Showing <b>{filteredEntries.length}</b> of {data.entries.length} rows</div>
              <div className="filtered-insights" aria-label="Filtered row insights"><span><b>{entryStats.saved}</b> done in ERP</span><span><b>{Math.round((entryStats.saved / Math.max(data.entries.length, 1)) * 100)}%</b> complete</span><span><b>{filteredInsights.machines}</b> machines</span><span><b>{filteredInsights.jobCards}</b> Job Cards</span><span className={filteredInsights.lowConfidence ? "needs-attention" : ""}><b>{filteredInsights.lowConfidence}</b> low confidence</span></div>
              {filtersActive ? <button type="button" className="btn secondary compact-btn" onClick={clearFilters}>Clear all filters</button> : null}
            </div>
          </div>
          <div className="bulk-workflow"><div><strong>Bulk review</strong><small>Select high-confidence ready rows, inspect each source PDF, then approve with one note.</small></div><button className="btn secondary compact-btn" type="button" disabled={busy} onClick={() => setSelectedBulkIds(filteredEntries.filter((entry) => !bulkReviewEligibility(entry)).slice(0, 20).map((entry) => entry.id))}>Select ready rows</button><input className="input" value={bulkReviewNote} onChange={(event) => setBulkReviewNote(event.target.value)} placeholder="Source verification note (8+ characters)" aria-label="Bulk source verification note" /><button className="btn compact-btn" type="button" disabled={busy || !selectedBulkIds.length || bulkReviewNote.trim().length < 8} onClick={approveSelectedRows}>Approve selected ({selectedBulkIds.length})</button><button className="btn secondary compact-btn" type="button" disabled={busy || !entryStats.matched} onClick={saveAllApproved}>Save all approved ({entryStats.matched})</button><span className="bulk-mode">{(configured.pdfWriteMode || "live").toUpperCase()} MODE</span></div>
          {filteredEntries.length ? <div className="mapping-list">
            <div className="mapping-columns" aria-hidden="true"><span /><span>Extracted row</span><span>ERP readiness</span><span>Remarks</span><span>Actions</span></div>
            {filteredEntries.map((entry, index) => { const readiness = readinessFor(entry); const previous = filteredEntries[index - 1]; const newPdf = !previous || entryFileName(previous) !== entryFileName(entry); return <div className="mapping-file-group" key={entry.id}>
              {newPdf ? <div className="mapping-file-heading"><span className="queue-file-icon">PDF</span><div><b>{entryFileName(entry)}</b><small>{filteredEntries.filter((item) => entryFileName(item) === entryFileName(entry)).length} rows · pages arranged in order</small></div></div> : null}
              <div className="mapping-chips" aria-label="Row mapping checks">{[
                ["Job Card", effectiveJobCard(entry), entry.status === "MATCHED" || entry.status === "SAVED"],
                ["Operation", entry.selectedOperationId || entry.autoReadiness?.suggestedOperationId, entry.autoReadiness?.state !== "operation_not_in_erp"],
                ["Machine", entry.actualMachineId || entry.autoReadiness?.suggestedMachineId, true],
                ["Date", entry.workDate, !productionDateNeedsConfirmation(entry)],
              ].map(([label, value, valid]) => <span key={label} className={`mapping-chip ${!value ? "red" : valid ? "green" : "yellow"}`}>{label}: {value || "missing"}{label === "Job Card" && value && !valid ? " · confirm" : ""}</span>)}</div>
              <article className={`mapping-row ${entry.status === "DUPLICATE" ? "duplicate-row" : ""}`}>
              <div className="bulk-score-cell"><div className="score" style={{ "--score": entry.extractionConfidence || 0 }}><span>{entry.extractionConfidence || 0}%</span></div>{!bulkReviewEligibility(entry) ? <label className="bulk-select"><input type="checkbox" checked={selectedBulkIds.includes(entry.id)} onChange={(event) => setSelectedBulkIds((current) => event.target.checked ? [...current, entry.id].slice(0, 20) : current.filter((id) => id !== entry.id))} aria-label={`Select ${entry.fileName} page ${entry.page} for bulk review`} /></label> : null}</div>
              <div><div className="entry-title">PDF Job {entry.jobNumber || "?"} · {entry.clientName || "Client unclear"}</div><div className="entry-context"><span className="context-chip machine-chip">{displayMachine(entry)}</span>{entry.processType ? <span className="context-chip">{entry.processType}</span> : null}{effectiveJobCard(entry) ? <span className="context-chip">JC {effectiveJobCard(entry)}</span> : null}</div><div className="entry-fields">{entry.quantity ?? "?"} {entry.unit || "unit not written"} · {entry.reference || "reference missing"} · Page {entry.page} · <a href={`/api/imports/${entry.fileId}/pdf#page=${entry.page}`} target="_blank" rel="noreferrer">Check PDF ↗</a></div><div className="sub">{entry.operationName ? `ERP: ${entry.operationName} / ${entry.component || "—"}` : entry.rawText}</div></div>
              <div className={`readiness ${readiness.tone}`}><b>{readiness.label}</b></div>
              <div className="row-remark">{readiness.detail}</div>
              <div className="row-actions">{!["DUPLICATE", "TRIAL_SAVED"].includes(entry.status) ? <button className="btn secondary" onClick={() => openReview(entry)}>Review</button> : null}{entry.status === "MATCHED" ? <button className="btn" disabled={busy || !configured.erpLoggedIn} onClick={() => run(`/api/entries/${entry.id}/save`, { method: "POST" }).catch(() => {})}>{configured.pdfWriteMode === "trial" ? "Save to trial" : configured.pdfWriteMode === "dry-run" ? "Dry-run save" : "Save to ERP"}</button> : null}{["SENDING", "VERIFICATION_REQUIRED"].includes(entry.status) ? <button className="btn" disabled={busy} onClick={() => run(`/api/entries/${entry.id}/verify`, { method: "POST" }).catch(() => {})}>Verify ERP</button> : null}</div>
              </article>
            </div>; })}
          </div> : <div className="empty"><b>{data.entries.length ? "No matching rows" : "No extracted rows"}</b>{data.entries.length ? "Change or clear the filters." : "Process a queued PDF to see extracted rows here."}</div>}
        </section> : null}
      </main>
      </div>

      {adminOpen && configured.erpAdmin ? <div className="modal-backdrop"><section className="modal small-modal admin-modal" role="dialog" aria-modal="true"><div className="modal-head"><div><h2>Workspace admin</h2><p>Manage shared integrations</p></div><button className="close" onClick={() => setAdminOpen(false)}>×</button></div><div className="modal-body"><div className="admin-service"><div className="service-identity"><span className="service-mark google-mark">G</span><span><strong>Shared Google Drive</strong><small>Every ERP user can use the Drive connection approved by an administrator.</small></span></div><span className={`connected-badge ${configured.googleConnected || configured.driveAuth ? "" : "muted"}`}><i className={`dot ${configured.googleConnected || configured.driveAuth ? "on" : ""}`} />{configured.googleConnected || configured.driveAuth ? "Connected" : "Setup required"}</span></div><a className="btn full" href="/api/auth/google">{configured.googleConnected ? "Replace Drive account" : "Connect shared Drive"}</a><div className="admin-service"><div className="service-identity"><span className="service-mark openai-mark">AI</span><span><strong>AI extraction</strong><small>{configured.ai?.activeProvider === "anthropic" ? "Claude" : "OpenAI"} · {displayModel(configured.model)} · manage in Connections</small></span></div><span className={`connected-badge ${configured.openai ? "" : "muted"}`}><i className={`dot ${configured.ai?.connections?.[configured.ai.activeProvider]?.testStatus === "verified" && configured.openai ? "on" : ""}`} />{configured.openai ? "Ready" : "Key required"}</span></div><p className="admin-footnote">After Drive is authorized once, its token is stored in encrypted form in MongoDB. Regular users do not need to sign in to Google.</p></div></section></div> : null}

      {loginOpen ? <div className="modal-backdrop"><section className="modal small-modal" role="dialog" aria-modal="true"><div className="modal-head"><div><h2>Production workspace login</h2><p>Verify your Paras ERP identity</p></div><button className="close" onClick={() => setLoginOpen(false)}>×</button></div><div className="modal-body"><div className="login-note"><b>One secure login</b><span>After ERP verification, the administrator-approved Google Drive connection and {displayModel(configured.model)} will be ready for the workspace automatically.</span></div><label className="label">WhatsApp number with country code</label><input className="input" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="919876543210" /><button className="btn full" disabled={busy} onClick={() => sendOtp().catch(() => {})}>Send OTP</button><label className="label spaced">OTP</label><input className="input" value={otp} onChange={(event) => setOtp(event.target.value)} inputMode="numeric" maxLength={8} /><button className="btn full" disabled={busy} onClick={() => verifyOtp().catch(() => {})}>Verify & open workspace</button></div></section></div> : null}

      {selected ? <div className="modal-backdrop"><section className="modal review-modal" role="dialog" aria-modal="true"><div className="modal-head"><div><h2>Compare PDF line with ERP</h2><p>{selected.fileName} · Page {selected.page} · {selected.sourceRow}</p></div><button className="close" onClick={() => setSelected(null)}>×</button></div>
        <div className="mapping-chips" aria-label="Mapping checks">{[
          ["Job Card", draft.jobCardNumber, options.card && !cards.find(card => card.cardKey === draft.jobCardKey)?.nameConflict],
          ["Operation", draft.selectedOperationId, availability?.state === "available"],
          ["Machine", draft.actualMachineId, Boolean(draft.actualMachineId)],
          ["Date", draft.workDate, !dateWarning],
        ].map(([label, value, valid]) => <span key={label} className={`mapping-chip ${!value ? "red" : valid ? "green" : "yellow"}`}>{label}: {value || "missing"}{value && label === "Job Card" ? " · suggested, confirm" : ""}</span>)}</div>
        <div className="review-grid">
          <section className="review-pane source-pane"><div className="pane-heading"><h3>1. Source PDF page</h3><a className="source-link" target="_blank" rel="noreferrer" href={`/api/imports/${selected.fileId}/pdf#page=${selected.page}`}>Open ↗</a></div><PdfPageViewer url={`/api/imports/${selected.fileId}/pdf`} pageNumber={selected.page} title={`${selected.fileName} page ${selected.page}`} rowEvidence={selected} /><p className="page-hint">Showing PDF page {selected.page}. On mobile, the page is rendered inside the app; use Open to view the original PDF.</p></section>
          <section className="review-pane extraction-pane"><h3>2. PDF extracted data</h3>{selected.rawHeaderText ? <pre className="evidence">Header crop: {selected.rawHeaderText}</pre> : null}{dateWarning ? <div className="review-gaps" role="status">Suggested date {selected.workDate} from PDF “{selected.dateSourceText}”. Confirm the year before matching ERP.</div> : null}<pre className="evidence">{selected.originalSource?.rawText || selected.rawText}</pre><div className="form-grid">{extractionFields.map(([key, label, type]) => <label key={key}>{label}<input className="input" type={type} step={type === "number" ? "any" : undefined} value={draft[key] ?? ""} onChange={(event) => setDraft((value) => ({ ...value, [key]: event.target.value }))} /></label>)}</div></section>
          <section className="review-pane erp-pane"><div className="pane-heading"><h3>3. ERP completion</h3><button className="btn secondary compact-btn" disabled={busy || !configured.erpLoggedIn} onClick={() => findCards()}>Find Job Card</button></div>{reviewGaps.length ? <div className="review-gaps" role="status"><strong>Check missing PDF fields:</strong> {reviewGaps.join(", ")}. Confirm them against the source page.</div> : null}<label>ERP Job Card<select className="input" value={draft.jobCardKey || ""} onChange={(event) => { const card = cards.find(item => item.cardKey === event.target.value); if (!card) return; const source = { ...draft, jobCardNumber: String(card.jobCardNumber), jobCardKey: card.cardKey, selectedOperationId: "" }; setDraft(source); loadOptions(card.jobCardNumber, source); }}><option value="">Select Job Card</option>{cards.map((card) => <option key={card.cardKey} value={card.cardKey}>{card.idMatch ? `PDF Job ${draft.jobNumber} → ` : "Naam se: "}JC {card.jobCardNumber} · FY {card.financialYear} · {card.closed ? "closed" : card.status} · {card.clientName} · {card.jobName}{card.nameConflict ? " · naam match nahi" : " · suggested — confirm"}</option>)}</select>{cardSearchMessage ? <span className={`field-help search-feedback ${cards.length ? "found" : ""}`}>{cardSearchMessage}</span> : null}</label>
            {options.card ? <div className="erp-summary">JC {options.card.jobCardNumber} · Job {options.card.jobNumber || "—"}<br />{options.card.clientName} · {options.card.jobName}{selected.autoReadiness?.matchedBy === "job-name" ? <><br /><strong>Suggested from Job Name · {selected.autoReadiness.jobNameMatchScore}% text match — please confirm</strong></> : null}</div> : null}
            <label>ERP operation {draft.processType ? <span className="auto-note">From PDF: {draft.processType}</span> : processFromFilename(selected.fileName) ? <span className="auto-note">Filename hint: {processFromFilename(selected.fileName)} — confirm from PDF</span> : null}<select className="input" disabled={!draft.jobCardNumber || !options.operations.length || availability?.state === "operation_not_in_erp"} value={draft.selectedOperationId || ""} onChange={(event) => setDraft((value) => ({ ...value, selectedOperationId: event.target.value }))}><option value="">{draft.jobCardNumber ? "Select exact operation" : "Select Job Card first"}</option>{options.operations.map((operation) => <option key={operation.operationId} value={operation.operationId}>{operation.operationName} · {operation.component || "—"} · {operation.machineName || "—"} · pending {operation.pendingQty ?? "?"} {operation.unit}{selected.status === "PENDING_REVIEW" && String(operation.operationId) === String(draft.selectedOperationId) ? " · suggested — confirm" : ""}</option>)}</select>{!draft.jobCardNumber ? <span className="field-help">Select a Job Card to see its operation options and suggestions.</span> : null}</label>
            {availability?.state === "operation_not_in_erp" ? <div className="review-gaps" role="status">{availability.message} Status: operation_not_in_erp. Save disabled.</div> : null}
            {availability?.state !== "operation_not_in_erp" && operationMatch && operationMatch.suggestions.length && (operationMatch.confidence !== "high" || operationMatch.ambiguous) ? <div className="operation-suggestions"><strong>{operationMatch.confidence === "low" ? "Check PDF operation" : "Suggested ERP operations"}</strong><small>{operationMatch.pdfTerm ? `PDF term: ${operationMatch.pdfTerm}` : "PDF process missing"} · {operationMatch.ambiguous ? "Multiple close matches" : `${operationMatch.confidence} confidence`}</small><div>{operationMatch.suggestions.map((item) => <button key={item.operation.operationId} type="button" onClick={() => setDraft((value) => ({ ...value, selectedOperationId: String(item.operation.operationId) }))}>{item.operation.operationName} <b>{Math.round(item.score * 100)}%</b></button>)}</div></div> : null}
            <label>Actual machine <span className="auto-note">From PDF header: {draft.sourceMachineName || "not read"}</span><select className="input" value={draft.actualMachineId || ""} onChange={(event) => setDraft((value) => ({ ...value, actualMachineId: event.target.value }))}><option value="">Select machine used</option>{options.machines.map((machine) => <option key={machine.id} value={machine.id}>{machine.name} (#{machine.id}){selected.status === "PENDING_REVIEW" && String(machine.id) === String(draft.actualMachineId) ? " · suggested — confirm" : ""}</option>)}</select>{!draft.sourceMachineName && selected.rawHeaderText ? <span className="field-help">HEADER_MACHINE_MISSING: top crop “{selected.rawHeaderText}”. ERP options: {options.machines.map((machine) => `${machine.name} (#${machine.id})`).join(", ") || "load a Job Card to view machines"}.</span> : null}{!draft.sourceMachineName && draft.actualMachineId ? <span className="field-help">Source: unique machine for operation — confirm</span> : null}{machineMatch ? <span className="field-help">{machineMatch.autoSelected && String(machineMatch.autoSelected.id) === String(draft.actualMachineId) ? `Auto: ${draft.sourceMachineName} → #${machineMatch.autoSelected.id} (${machineMatch.suggestions[0]?.reason === "Saved reviewer correction" ? "learned" : "header alias"})` : machineMatch.ambiguous ? "Several machine matches need review" : "Check the PDF machine against ERP"} · {machineMatch.confidence} confidence</span> : null}</label>
            <div className="completion-grid"><label>Completed Qty ({options.operations.find((operation) => String(operation.operationId) === String(draft.selectedOperationId))?.unit || draft.unit || "sheets"})<input className="input" type="number" step="any" value={draft.quantity ?? ""} onChange={(event) => setDraft((value) => ({ ...value, quantity: event.target.value }))} /></label><label>Operator<input className="input" value={draft.operator ?? ""} onChange={(event) => setDraft((value) => ({ ...value, operator: event.target.value }))} /></label></div>
            <label>Remarks<textarea className="input textarea remarks" value={draft.remarks || ""} onChange={(event) => setDraft((value) => ({ ...value, remarks: event.target.value }))} /></label>
            <label>Source verification note<textarea className="input textarea" value={draft.reviewNote || ""} onChange={(event) => setDraft((value) => ({ ...value, reviewNote: event.target.value }))} placeholder="Verify the PDF page and ERP selection, then enter a note of at least 8 characters" /></label>
            <div className="safety-note">The match action reads the latest ERP values again. Duplicate documents and identity mismatches are blocked; quantity warnings require confirmation before you can continue.</div>
          </section>
        </div>
        <div className="modal-footer"><button className="btn danger" disabled={busy || Boolean(selected.attemptId)} onClick={() => run(`/api/entries/${selected.id}/reject`, { method: "POST" }, true).catch(() => {})}>Reject row</button>{reviewError ? <div className="modal-notice" role="alert">{reviewError}</div> : null}<div className="toolbar"><button className="btn secondary" onClick={() => setSelected(null)}>Close</button><button className="btn" disabled={busy || Boolean(selected.attemptId) || availability?.state === "operation_not_in_erp" || !draft.selectedOperationId} onClick={() => confirmMatch().catch(() => {})}>Confirm & match ERP</button></div></div>
      </section></div> : null}
      {warningConfirmation ? <div className="warning-dialog-backdrop"><section className="warning-dialog" role="alertdialog" aria-modal="true" aria-labelledby="warning-title"><div className="warning-symbol">⚠</div><h2 id="warning-title">ERP caution</h2><p>The entry will not be rejected automatically. Review the warnings below before continuing:</p><ul>{warningConfirmation.map((warning) => <li key={warning}>{warning}</li>)}</ul><div className="toolbar"><button className="btn secondary" disabled={busy} onClick={() => setWarningConfirmation(null)}>Go back</button><button className="btn warning-action" disabled={busy} onClick={() => { setWarningConfirmation(null); confirmMatch(true).catch(() => {}); }}>I checked — continue</button></div></section></div> : null}
    </div>
  );
}
