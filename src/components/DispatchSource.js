"use client";

import { useEffect, useState } from "react";
import PdfPageViewer from "@/components/PdfPageViewer";
import DispatchInvoiceContext from "@/components/DispatchInvoiceContext";
import { requestJson } from '@/lib/client-request.mjs';

function addressText(value) {
  if (Array.isArray(value)) return value.filter(part => typeof part === 'string' && part.trim()).join(', ');
  return typeof value === 'string' ? value : '';
}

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
    let active = true;
    requestJson(url).then(body => {
      if (active) { setSource(body); setError(''); }
    }).catch(error => { if (active) setError(error.message); });
    return () => { active = false; };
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
  const renderItem = (line, index, selected = true, owner = source) => <article key={JSON.stringify([line.lineIdentity, index])} className={selected && index === selectedIndex ? "selected" : ""}>
    {selected && index === selectedIndex && <span className="dispatch-selected-item-label">Currently reviewing this item</span>}
    <b>{line.itemName}</b>{line.quantityRole ? <p><strong>{line.quantityRole === "charge_only" ? "Charge line — does not add physical dispatch quantity" : "Physical item"}</strong></p> : null}{line.description && <p>{line.description}</p>}
    <dl className="dispatch-item-values">{[['Quantity', line.quantityText || line.quantity], ['Rate', line.rate], ['Amount', line.amount]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value === '' || value == null ? 'Not received' : value}</dd></div>)}</dl>
    <dl className="dispatch-item-references">{[['Job number', line.jobReference || (line.references || line.detailedJsonEvidence)?.jobNumbers?.join(', ')], ['PO number', line.poNumber], ['Challan', line.challanNo || owner.challanNo]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || 'Not received'}</dd></div>)}</dl>
    <details open className="dispatch-extra-references"><summary>Serial, lot &amp; delivery note</summary><p>S.No: {line.serialReference || (line.references || line.detailedJsonEvidence)?.serialNumbers?.join(', ') || 'Not received'} · Lot: {line.lotReference || (line.references || line.detailedJsonEvidence)?.lotNumbers?.join(', ') || 'Not received'} · Unit: {line.unit || 'Not received'}</p><p>Against DN: {line.linkedDnNos || owner.linkedDnNos || 'Not received'}</p></details>
    {(line.references || line.detailedJsonEvidence)?.jobReferenceScope === 'single_job_invoice_context' ? <p>Job reference comes from this invoice&apos;s single-job context.</p> : null}
    <dl className="dispatch-item-references">{[
      ['Product references', (line.references || line.detailedJsonEvidence)?.productCodeTexts?.join(', ')],
      ['Size', (line.references || line.detailedJsonEvidence)?.sizeTexts?.join(', ')],
      ['CTP / colour', (line.references || line.detailedJsonEvidence)?.ctpColourTexts?.join(', ')],
      ['Packing', (line.references || line.detailedJsonEvidence)?.packingTexts?.join(', ')],
      ['HSN / SAC', (line.references || line.detailedJsonEvidence)?.hsnSac],
    ].filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    {line.source?.details && <dl className="dispatch-item-references">{[['ISBN', line.source.details.isbn], ['HSN / SAC', line.source.details.hsnSac], ['GST rate', line.source.details.gstRates?.join(', ')]].filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
  </article>;
  return <section className="dispatch-source-panel" aria-label="Source bill">
    <p className="dispatch-eyebrow">1 · TALLY DATA</p><h3>Data from {source?.voucherTypeName || "Tally"}</h3>
    <p className="dispatch-panel-help">Original details received from Tally. Compare these with the ERP order.</p>
    {error && <p role="alert" className="dispatch-inline-error">{error}</p>}
    {!source ? <p>Loading source…</p> : <>
      <p><strong>{source.voucherNumber}</strong> · {source.partyName} · {source.voucherDate}</p>
      <dl className="dispatch-source-meta">{[["Document type", source.voucherTypeName], ["Reference", source.reference], ["Challan", source.challanNo || (source.erpChallanNo ? `${source.erpChallanNo} (ERP history)` : "")], ["Against DN", source.linkedDnNos]].map(([label, value]) => <div key={label} className={!value && label === 'Challan' ? 'dispatch-missing-value' : ''}><dt>{label}</dt><dd>{value || "Not received"}</dd></div>)}</dl>
      <DispatchInvoiceContext context={source.invoiceContext} />{source.invoiceCharges?.length ? <details><summary>Charges, tax and rounding</summary>{source.invoiceCharges.map((charge, index) => <p key={index}>{charge.label}: {charge.amount}{charge.rate != null ? ` (rate ${charge.rate})` : ""}</p>)}</details> : null}
      {source.accountingLines?.length ? <details><summary>Original accounting ledger rows ({source.accountingLines.length})</summary><p>These are accounting amounts, not physical dispatch quantities.</p>{source.accountingLines.map(row=><p key={row.row_number}>Row {row.row_number}: {Object.entries(row.cells || {}).filter(([,cell])=>cell.value!==''&&cell.value!=null).map(([column,cell])=>`${column}: ${cell.value}`).join(' · ')}</p>)}</details> : null}
      {source.unassignedLines?.length ? <details><summary>Unallocated source text ({source.unassignedLines.length} rows)</summary>{source.unassignedLines.map(row=><p key={row.row_number}>Row {row.row_number}: {Object.values(row.cells || {}).filter(cell=>cell.value!==''&&cell.value!=null).map(cell=>String(cell.value)).join(' · ')}</p>)}</details> : null}
      {source.invoiceDetails && <details><summary>Buyer, PO, delivery &amp; tax details</summary><dl className="dispatch-source-meta">{[
        ['Buyer', source.invoiceDetails.buyerName], ['Buyer address', addressText(source.invoiceDetails.buyerAddress)], ['Buyer GSTIN', source.invoiceDetails.buyerGstin],
        ['Consignee', source.invoiceDetails.consigneeName], ['Consignee address', addressText(source.invoiceDetails.consigneeAddress)], ['Consignee GSTIN', source.invoiceDetails.consigneeGstin],
        ['PO number', source.invoiceDetails.poNumber], ['PO date', source.invoiceDetails.poDate], ['Payment terms', source.invoiceDetails.paymentTerms],
        ['Delivery terms', source.invoiceDetails.deliveryTerms], ['Vehicle', source.invoiceDetails.vehicleNumber], ['Despatched through', source.invoiceDetails.dispatchThrough],
        ['Destination', source.invoiceDetails.destination], ['Place of supply', source.invoiceDetails.placeOfSupply], ['Delivery note date', source.invoiceDetails.deliveryNoteDate],
        ['e-Way bill', source.invoiceDetails.eWayBillNumber], ['IRN', source.invoiceDetails.irn], ['Acknowledgement number', source.invoiceDetails.acknowledgementNumber], ['Acknowledgement date', source.invoiceDetails.acknowledgementDate],
      ].filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        {source.invoiceDetails.ledgers?.map((ledger, index) => <p key={index}>{ledger.name}: {ledger.amount}{ledger.rate ? ` (rate ${ledger.rate})` : ''}</p>)}
      </details>}
      {source.currentAlterId === source.alterId && <span><a href={`${url}?format=tally`}>Download complete Tally data</a>{" ? "}<a href={`${url}?format=review`}>Download review details</a></span>}
      {source.currentAlterId !== source.alterId && <p role="alert" className="dispatch-inline-error">The Tally voucher has changed. Reconcile this entry to see its current items.</p>}
      <details open><summary>Tally voucher data · {source.lines?.length || 0} items</summary><div className="dispatch-source-items">{source.lines?.map((line, index) => (selectedIndex < 0 || index === selectedIndex) ? renderItem(line, index) : null)}</div>
        {selectedIndex >= 0 && source.lines?.length > 1 && <details className="dispatch-other-items"><summary>Other invoice items ({source.lines.length - 1})</summary><div className="dispatch-source-items">{source.lines.map((line, index) => index !== selectedIndex ? renderItem(line, index) : null)}</div></details>}
      </details>
      {source.relatedInvoices?.applicable ? <section className="dispatch-related-invoices" aria-label="Linked invoice details"><h4>Invoices linked to this challan</h4>
        {source.relatedInvoices.error ? <p role="alert">{source.relatedInvoices.error} <button type="button" onClick={() => setRevision(value => value + 1)}>Retry</button></p> : source.relatedInvoices.invoices.length ? source.relatedInvoices.invoices.map(invoice => <details open key={invoice.voucherNumber + invoice.voucherDate}><summary>Invoice {invoice.voucherNumber} ? {invoice.voucherDate}</summary><p>{invoice.partyName}</p><DispatchInvoiceContext context={invoice.invoiceContext} />{invoice.invoiceCharges?.length ? <details><summary>Charges, tax and rounding</summary>{invoice.invoiceCharges.map((charge, index) => <p key={index}>{charge.label}: {charge.amount}</p>)}</details> : null}<div className="dispatch-source-items">{invoice.lines.map((line, index) => renderItem(line, index, false, invoice))}</div></details>) : <p>No invoice explicitly linked to this challan was found in the stored data. Job/S.No details cannot be recovered from a generic item name alone.</p>}
        {source.relatedInvoices.hasMore ? <p>Showing the first 20 linked invoices.</p> : null}
      </section> : null}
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
