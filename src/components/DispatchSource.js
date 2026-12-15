"use client";

import { useEffect, useState } from "react";
import PdfPageViewer from "@/components/PdfPageViewer";
import DispatchInvoiceContext from "@/components/DispatchInvoiceContext";
import DispatchSourceDialog from "@/components/DispatchSourceDialog";
import DispatchReferenceUsage from "@/components/DispatchReferenceUsage";
import { requestJson } from '@/lib/client-request.mjs';
import { dispatchSourceView, sourceNumber, sourceQuantity } from '@/lib/dispatch-source-view.mjs';

function addressText(value) {
  if (Array.isArray(value)) return value.filter(part => typeof part === 'string' && part.trim()).join(', ');
  return typeof value === 'string' ? value : '';
}

export default function DispatchSource({ lineId, itemHeading }) {
  const [source, setSource] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [file, setFile] = useState(null);
  const [confirmed, setConfirmed] = useState(false);
  const [viewer, setViewer] = useState(null);
  const url = `/api/dispatch/lines/${lineId}/source`;
  useEffect(() => {
    let active = true;
    requestJson(url).then(body => {
      if (active) { setSource(body); setError(''); }
    }).catch(error => { if (active) setError(error.message); });
    return () => { active = false; };
  }, [url, revision]);
  async function upload(event) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      const form = new FormData();
      form.set("file", file); form.set("alterId", source.alterId); form.set("confirmed", String(confirmed));
      await requestJson(url, { method: "POST", body: form });
      setPage(1); setRevision(value => value + 1); setFile(null); setConfirmed(false);
    } catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }
  const view = dispatchSourceView(source);
  const item = view.item;
  const missingReferences = [...view.missing, ...view.optionalMissing];
  const current = source?.currentAlterId === source?.alterId;
  const description = String(item?.description || '').split(/\r?\n/).filter(line => line.trim() !== itemHeading).join('\n').trim();
  const otherItems = (source?.lines || []).filter((_line, index) => index !== view.index);
  const details = source?.invoiceDetails || {};
  const invoiceFields = [
    ['Buyer', details.buyerName], ['Buyer address', addressText(details.buyerAddress)], ['Buyer GSTIN', details.buyerGstin],
    ['Consignee', details.consigneeName], ['Consignee address', addressText(details.consigneeAddress)], ['Consignee GSTIN', details.consigneeGstin],
    ['PO number', details.poNumber], ['PO date', details.poDate], ['Payment terms', details.paymentTerms],
    ['Delivery terms', details.deliveryTerms], ['Vehicle', details.vehicleNumber], ['Despatched through', details.dispatchThrough],
    ['Destination', details.destination], ['Place of supply', details.placeOfSupply], ['Delivery note date', details.deliveryNoteDate],
    ['e-Way bill', details.eWayBillNumber], ['IRN', details.irn], ['Acknowledgement number', details.acknowledgementNumber], ['Acknowledgement date', details.acknowledgementDate],
  ].filter(([, value]) => value);
  const itemEvidence = item?.references || item?.detailedJsonEvidence || {};
  const extraItemFields = [
    ['Product references', itemEvidence.productCodeTexts?.join(', ')], ['Size', itemEvidence.sizeTexts?.join(', ')],
    ['CTP / colour', itemEvidence.ctpColourTexts?.join(', ')], ['Packing', itemEvidence.packingTexts?.join(', ')],
    ['HSN / SAC', itemEvidence.hsnSac || item?.source?.details?.hsnSac], ['ISBN', item?.source?.details?.isbn],
    ['GST rate', item?.source?.details?.gstRates?.join(', ')],
  ].filter(([, value]) => value);
  const itemTable = lines => <div className="dispatch-source-table"><table><thead><tr><th>Item from Tally</th><th>Quantity</th><th>Rate</th><th>Amount</th></tr></thead><tbody>{lines.map((line, index) => <tr key={JSON.stringify([line.lineIdentity, index])}><td><strong>{line.description?.split(/\r?\n/)[0] || line.itemName || 'Item not supplied'}</strong><small>{line.itemName}</small>{(line.jobReference || line.serialReference) && <small>{[line.jobReference && `JOB ${line.jobReference}`, line.serialReference && `S.No. ${line.serialReference}`].filter(Boolean).join(' · ')}</small>}{line.quantityRole === 'charge_only' && <small>Charge only · no physical dispatch</small>}</td><td>{sourceQuantity(line)}</td><td>{sourceNumber(line.rate)}</td><td>{sourceNumber(line.amount)}</td></tr>)}</tbody></table></div>;
  return <section className="dispatch-source-panel dispatch-source-card" aria-label="Tally source data">
    <div className="dispatch-source-heading"><div><p className="dispatch-eyebrow">RECEIVED FROM TALLY</p><h3>{source?.voucherTypeName || 'Source document'}</h3></div>{source && <span className="dispatch-source-count">{source.lines?.length || 0} items</span>}</div>
    {error && <p role="alert" className="dispatch-inline-error">{error} <button type="button" onClick={() => setRevision(value => value + 1)}>Retry source</button></p>}
    {!source ? !error && <p role="status">Loading source…</p> : <>
      <p className="dispatch-source-caption">Original voucher data. Corrections are saved separately.</p>
      <div className="dispatch-source-document"><strong>{source.voucherNumber || 'Document number not supplied'}</strong><span>{source.partyName || 'Buyer not supplied'}</span><time>{source.voucherDate || 'Date not supplied'}</time></div>
      {!current && <p role="alert" className="dispatch-inline-error">The Tally voucher has changed. Reconcile this entry to see its current items.</p>}
      {item ? <div className="dispatch-source-selected">
        <div className="dispatch-source-item-heading"><span className="dispatch-selected-item-label">Selected item · {view.index + 1} of {source.lines.length}</span><span className="dispatch-source-stock">{item.itemName || 'Stock item not supplied'}</span></div>
        {description && <p className="dispatch-source-description">{description}</p>}
        {item.quantityRole === 'charge_only' && <p className="dispatch-source-charge">Charge line · excluded from physical dispatch</p>}
        <dl className="dispatch-source-metrics">{[[item.quantityRole === 'charge_only' ? 'Charge quantity' : 'Quantity from Tally', view.quantity], ['Rate', sourceNumber(item.rate)], ['Amount', sourceNumber(item.amount)]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        {view.received.length > 0 && <dl className="dispatch-source-references dispatch-source-received" aria-label="References received from Tally">{view.received.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{label === 'Against DN' ? <DispatchReferenceUsage key={`${lineId}:${value}`} linkedDnNos={value} inline /> : label === 'Challan' ? <DispatchReferenceUsage key={`${lineId}:${value}`} challanNo={value} inline /> : value}{label === 'Challan' && !item.challanNo && !source.challanNo ? <small>ERP history</small> : null}</dd></div>)}</dl>}
        {missingReferences.length > 0 && <div className="dispatch-source-absent">
          <span>Missing from Tally <b>{missingReferences.length} fields</b></span>
          {view.missing.length > 0 && <div aria-label="Missing matching references">{view.missing.map(label => <span key={label} className="dispatch-absent-chip">{label}</span>)}</div>}
          {view.optionalMissing.length > 0 && <p className="dispatch-source-optional-missing"><strong>Optional:</strong> {view.optionalMissing.join(' · ')}</p>}
          <p>Confirm matching references in ERP. See the review checks alongside for what is holding this entry.</p>
        </div>}
      </div> : current && <p role="alert">The selected item could not be identified in this voucher. Refresh its source before correcting it.</p>}
      {otherItems.length > 0 && <details className="dispatch-source-disclosure"><summary>Other voucher items <span>{otherItems.length}</span></summary>{itemTable(otherItems)}</details>}
      {source.relatedInvoices?.applicable && <details className="dispatch-source-disclosure"><summary>Linked invoices <span>{source.relatedInvoices.invoices?.length || 0}</span></summary>
        {source.relatedInvoices.error ? <p role="alert">{source.relatedInvoices.error} <button type="button" onClick={() => setRevision(value => value + 1)}>Retry</button></p> : source.relatedInvoices.invoices?.length ? source.relatedInvoices.invoices.map(invoice => <section key={invoice.voucherNumber + invoice.voucherDate}><h4>{invoice.voucherNumber} · {invoice.voucherDate}</h4>{itemTable(invoice.lines || [])}</section>) : <p>No linked invoice was found in the received data.</p>}
        {source.relatedInvoices.hasMore && <p>Showing the first 20 linked invoices.</p>}
      </details>}
      <details className="dispatch-source-disclosure"><summary>Additional source details</summary>
        <DispatchInvoiceContext context={source.invoiceContext} />
        {source.invoiceCharges?.length > 0 && <div><h4>Charges, tax &amp; rounding</h4>{source.invoiceCharges.map((charge, index) => <p key={index}>{charge.label}: {charge.amount}{charge.rate != null ? ` (rate ${charge.rate})` : ''}</p>)}</div>}
        {extraItemFields.length > 0 && <dl className="dispatch-source-references">{extraItemFields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
        {invoiceFields.length > 0 && <dl className="dispatch-source-references">{invoiceFields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
        {details.ledgers?.map((ledger, index) => <p key={index}>{ledger.name}: {ledger.amount}{ledger.rate ? ` (rate ${ledger.rate})` : ''}</p>)}
        {source.accountingLines?.length > 0 && <details><summary>Accounting ledger rows ({source.accountingLines.length})</summary><p>Accounting amounts do not represent physical dispatch quantities.</p>{source.accountingLines.map(row => <p key={row.row_number}>Row {row.row_number}: {Object.entries(row.cells || {}).filter(([, cell]) => cell.value !== '' && cell.value != null).map(([column, cell]) => `${column}: ${cell.value}`).join(' · ')}</p>)}</details>}
        {source.unassignedLines?.length > 0 && <details><summary>Unallocated source text ({source.unassignedLines.length} rows)</summary>{source.unassignedLines.map(row => <p key={row.row_number}>Row {row.row_number}: {Object.values(row.cells || {}).filter(cell => cell.value !== '' && cell.value != null).map(cell => String(cell.value)).join(' · ')}</p>)}</details>}
      </details>
      <details className="dispatch-source-disclosure dispatch-optional-pdf"><summary>Bill PDF <span>{source.pdf ? 'Attached' : 'Optional'}</span></summary>
        {source.pdf ? <><div className="dispatch-source-toolbar"><a href={`${url}?format=pdf&v=${source.pdf.id}`} target="_blank" rel="noreferrer">Open PDF</a><span>{source.pdf.name}</span><button type="button" disabled={page <= 1} onClick={() => setPage(value => value - 1)}>Previous</button><span>{page} / {pages}</span><button type="button" disabled={page >= pages} onClick={() => setPage(value => value + 1)}>Next</button></div><PdfPageViewer url={`${url}?format=pdf&v=${source.pdf.id}`} pageNumber={page} title={`Bill ${source.voucherNumber}`} onPageCount={setPages} /></> : <p>No PDF is attached. The received Tally data is available above.</p>}
        {!current ? <p role="alert">Refresh and reconcile the Tally version before attaching a PDF.</p> : <details><summary>{source.pdf ? 'Attach a corrected PDF' : 'Attach original bill PDF'}</summary><form onSubmit={upload} className="dispatch-source-upload"><label>Bill PDF (up to 4 MB)<input type="file" accept="application/pdf,.pdf" disabled={busy} onChange={event => { setFile(event.target.files?.[0] || null); setConfirmed(false); }} /></label><label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> I checked the bill number, party and date: this PDF belongs to {source.voucherNumber}.</label><button type="submit" disabled={busy || !file || !confirmed}>{busy ? 'Attaching…' : 'Attach PDF'}</button></form></details>}
      </details>
      {current && <div className="dispatch-source-downloads"><button type="button" onClick={() => setViewer('tally')}>View Tally data</button><button type="button" onClick={() => setViewer('review')}>View review details</button></div>}
      {viewer && <DispatchSourceDialog key={`${lineId}:${viewer}`} lineId={lineId} mode={viewer} source={source} onClose={() => setViewer(null)} />}
    </>}
  </section>;
}
