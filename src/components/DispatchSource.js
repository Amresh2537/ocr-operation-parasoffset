"use client";

import { useEffect, useState } from "react";
import PdfPageViewer from "@/components/PdfPageViewer";

export default function DispatchSource({ lineId }) {
  const [source, setSource] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [file, setFile] = useState(null);
  const [confirmed, setConfirmed] = useState(false);
  const url = `/api/dispatch/lines/${lineId}/source`;
  useEffect(() => {
    const controller = new AbortController();
    fetch(url, { cache: "no-store", signal: controller.signal }).then(async response => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not load the source bill.");
      setSource(body);
    }).catch(error => { if (error.name !== "AbortError") setError(error.message); });
    return () => controller.abort();
  }, [url, revision]);
  async function upload(event) {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      const form = new FormData();
      form.set("file", file); form.set("alterId", source.alterId); form.set("confirmed", String(confirmed));
      const response = await fetch(url, { method: "POST", body: form });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "PDF upload failed.");
      setPage(1); setRevision(value => value + 1); setFile(null); setConfirmed(false);
    } catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }
  const selectedIndex = Number.isInteger(source?.selectedLineIndex) ? source.selectedLineIndex
    : (source?.lines || []).findIndex(line => line.lineIdentity === source.selectedLineIdentity);
  return <section className="dispatch-source-panel" aria-label="Source bill">
    <p className="dispatch-eyebrow">1 · TALLY DATA</p><h3>Data from {source?.voucherTypeName || "Tally"}</h3>
    {error && <p role="alert" className="dispatch-inline-error">{error}</p>}
    {!source ? <p>Loading source…</p> : <>
      <p><strong>{source.voucherNumber}</strong> · {source.partyName} · {source.voucherDate}</p>
      <dl className="dispatch-source-meta">{[["Document type", source.voucherTypeName], ["Reference", source.reference], ["Challan", source.challanNo || (source.erpChallanNo ? `${source.erpChallanNo} (ERP history)` : "")], ["Against DN", source.linkedDnNos]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || "—"}</dd></div>)}</dl>
      {source.currentAlterId !== source.alterId && <p role="alert" className="dispatch-inline-error">The Tally voucher has changed. Reconcile this entry to see its current items.</p>}
      <details open><summary>Tally voucher data · {source.lines?.length || 0} items</summary><div className="dispatch-source-items">{source.lines?.map((line, index) => <article key={JSON.stringify([line.lineIdentity, index])} className={index === selectedIndex ? "selected" : ""}><b>{line.itemName}</b><p>{line.description}</p><span>Qty: {line.quantityText || (line.quantity ?? "-") || "—"} · Rate: {line.rate || "—"} · Amount: {line.amount || "—"}</span><p>JOB: {line.jobReference || "—"} · PO: {line.poNumber || "—"} · Challan: {line.challanNo || "—"}</p><p>S.No: {line.serialReference || "-"} / Lot: {line.lotReference || "-"} / Unit: {line.unit || "-"}</p><p>Against DN: {line.linkedDnNos || source.linkedDnNos || "-"}</p></article>)}</div></details>
      <details className="dispatch-optional-pdf"><summary>PDF attachment (optional)</summary>      {source.pdf ? <>
        <div className="dispatch-source-toolbar"><a href={`${url}?format=pdf&v=${source.pdf.id}`} target="_blank" rel="noreferrer">Open PDF</a><span>{source.pdf.name}</span><button type="button" disabled={page <= 1} onClick={() => setPage(value => value - 1)}>Previous</button><span>Page {page} / {pages}</span><button type="button" disabled={page >= pages} onClick={() => setPage(value => value + 1)}>Next</button></div>
        <PdfPageViewer url={`${url}?format=pdf&v=${source.pdf.id}`} pageNumber={page} title={`Bill ${source.voucherNumber}`} onPageCount={setPages} />
      </> : <p>Voucher data received directly from Tally. No PDF is required.</p>}
      {source.currentAlterId !== source.alterId ? <p role="alert">This entry refers to an older Tally version. Refresh and reconcile it before attaching a PDF.</p> : <details><summary>{source.pdf ? "Attach a corrected PDF" : "Attach original bill PDF"}</summary>
        <form onSubmit={upload} className="dispatch-source-upload">
          <label>Bill PDF (up to 4 MB)<input type="file" accept="application/pdf,.pdf" disabled={busy} onChange={event => { setFile(event.target.files?.[0] || null); setConfirmed(false); }} /></label>
          <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> I checked the bill number, party and date: this PDF belongs to {source.voucherNumber}.</label>
          <button type="submit" disabled={busy || !file || !confirmed}>{busy ? "Attaching…" : "Attach PDF"}</button>
        </form>
      </details>}
</details>
    </>}
  </section>;
}
