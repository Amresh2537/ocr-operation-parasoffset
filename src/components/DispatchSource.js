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
  const renderItem = (line, index) => <article key={JSON.stringify([line.lineIdentity, index])} className={index === selectedIndex ? "selected" : ""}>
    {index === selectedIndex && <span className="dispatch-selected-item-label">Currently reviewing this item</span>}
    <b>{line.itemName}</b>{line.description && <p>{line.description}</p>}
    <dl className="dispatch-item-values">{[['Quantity', line.quantityText || line.quantity], ['Rate', line.rate], ['Amount', line.amount]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value === '' || value == null ? 'Not received' : value}</dd></div>)}</dl>
    <dl className="dispatch-item-references">{[['Job number', line.jobReference], ['PO number', line.poNumber], ['Challan', line.challanNo || source.challanNo]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || 'Not received'}</dd></div>)}</dl>
    <details className="dispatch-extra-references"><summary>Serial, lot &amp; delivery note</summary><p>S.No: {line.serialReference || 'Not received'} · Lot: {line.lotReference || 'Not received'} · Unit: {line.unit || 'Not received'}</p><p>Against DN: {line.linkedDnNos || source.linkedDnNos || 'Not received'}</p></details>
    {line.source?.details && <dl className="dispatch-item-references">{[['ISBN', line.source.details.isbn], ['HSN / SAC', line.source.details.hsnSac], ['GST rate', line.source.details.gstRates?.join(', ')]].filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
  </article>;
  return <section className="dispatch-source-panel" aria-label="Source bill">
    <p className="dispatch-eyebrow">1 · TALLY DATA</p><h3>Data from {source?.voucherTypeName || "Tally"}</h3>
    <p className="dispatch-panel-help">Original details received from Tally. Compare these with the ERP order.</p>
    {error && <p role="alert" className="dispatch-inline-error">{error}</p>}
    {!source ? <p>Loading source…</p> : <>
      <p><strong>{source.voucherNumber}</strong> · {source.partyName} · {source.voucherDate}</p>
      <dl className="dispatch-source-meta">{[["Document type", source.voucherTypeName], ["Reference", source.reference], ["Challan", source.challanNo || (source.erpChallanNo ? `${source.erpChallanNo} (ERP history)` : "")], ["Against DN", source.linkedDnNos]].map(([label, value]) => <div key={label} className={!value && label === 'Challan' ? 'dispatch-missing-value' : ''}><dt>{label}</dt><dd>{value || "Not received"}</dd></div>)}</dl>
      {source.invoiceDetails && <details><summary>Buyer, PO, delivery &amp; tax details</summary><dl className="dispatch-source-meta">{[
        ['Buyer', source.invoiceDetails.buyerName], ['Buyer address', source.invoiceDetails.buyerAddress?.join(', ')], ['Buyer GSTIN', source.invoiceDetails.buyerGstin],
        ['Consignee', source.invoiceDetails.consigneeName], ['Consignee address', source.invoiceDetails.consigneeAddress?.join(', ')], ['Consignee GSTIN', source.invoiceDetails.consigneeGstin],
        ['PO number', source.invoiceDetails.poNumber], ['PO date', source.invoiceDetails.poDate], ['Payment terms', source.invoiceDetails.paymentTerms],
        ['Delivery terms', source.invoiceDetails.deliveryTerms], ['Vehicle', source.invoiceDetails.vehicleNumber], ['Despatched through', source.invoiceDetails.dispatchThrough],
        ['Destination', source.invoiceDetails.destination], ['Place of supply', source.invoiceDetails.placeOfSupply], ['Delivery note date', source.invoiceDetails.deliveryNoteDate],
        ['e-Way bill', source.invoiceDetails.eWayBillNumber], ['IRN', source.invoiceDetails.irn], ['Acknowledgement number', source.invoiceDetails.acknowledgementNumber], ['Acknowledgement date', source.invoiceDetails.acknowledgementDate],
      ].filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        {source.invoiceDetails.ledgers?.map((ledger, index) => <p key={index}>{ledger.name}: {ledger.amount}{ledger.rate ? ` (rate ${ledger.rate})` : ''}</p>)}
      </details>}
      {source.currentAlterId === source.alterId && <a href={`${url}?format=tally`}>Download complete Tally data</a>}
      {source.currentAlterId !== source.alterId && <p role="alert" className="dispatch-inline-error">The Tally voucher has changed. Reconcile this entry to see its current items.</p>}
      <details open><summary>Tally voucher data · {source.lines?.length || 0} items</summary><div className="dispatch-source-items">{source.lines?.map((line, index) => (selectedIndex < 0 || index === selectedIndex) ? renderItem(line, index) : null)}</div>
        {selectedIndex >= 0 && source.lines?.length > 1 && <details className="dispatch-other-items"><summary>Other invoice items ({source.lines.length - 1})</summary><div className="dispatch-source-items">{source.lines.map((line, index) => index !== selectedIndex ? renderItem(line, index) : null)}</div></details>}
      </details>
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
