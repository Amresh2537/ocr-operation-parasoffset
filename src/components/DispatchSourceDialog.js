"use client";

import { useEffect, useRef, useState } from 'react';
import { requestJson } from '@/lib/client-request.mjs';
import { dispatchSourceView, sourceNumber, sourceQuantity } from '@/lib/dispatch-source-view.mjs';

const label = key => ({ jobReference: 'JOB', serialReference: 'S.No.', challanNo: 'Challan', linkedDnNos: 'Against DN', poNumber: 'PO number', rawXml: 'Original Tally XML', source: 'Original source records' }[key]
  || String(key).replace(/([a-z\d])([A-Z])/g, '$1 $2').replaceAll('_', ' ').replace(/^./, letter => letter.toUpperCase()));
const display = value => value === null || value === undefined || value === '' ? 'Not supplied'
  : typeof value === 'boolean' ? value ? 'Yes' : 'No' : String(value);

function SourceGroup({ name, value }) {
  const [open, setOpen] = useState(false);
  return <details className="dispatch-data-group" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{name}<span>{Array.isArray(value) ? `${value.length} records` : `${Object.keys(value).length} fields`}</span></summary>
    {open && <SourceDataFields value={value} />}
  </details>;
}

export function SourceDataFields({ value }) {
  if (value === null || typeof value !== 'object') return <p className="dispatch-data-value">{display(value)}</p>;
  if (Array.isArray(value)) return value.length ? <div className="dispatch-data-records">{value.map((entry, index) => <section key={index}><h4>Record {index + 1}</h4><SourceDataFields value={entry} /></section>)}</div> : <p className="dispatch-data-empty">No records received.</p>;
  const entries = Object.entries(value);
  const fields = entries.filter(([, entry]) => entry === null || typeof entry !== 'object');
  const groups = entries.filter(([, entry]) => entry !== null && typeof entry === 'object');
  return <>
    {fields.length > 0 && <dl className="dispatch-data-fields">{fields.map(([key, entry]) => <div key={key}><dt>{label(key)}</dt><dd className={entry === '' || entry == null ? 'missing' : ''}>{display(entry)}</dd></div>)}</dl>}
    {groups.map(([key, entry]) => <SourceGroup key={key} name={label(key)} value={entry} />)}
    {!entries.length && <p className="dispatch-data-empty">No fields received.</p>}
  </>;
}

export function DispatchSourceDetails({ data, selectedSource }) {
  const { lines = [], ...document } = data;
  const selected = dispatchSourceView({ ...data, selectedLineIdentity: selectedSource?.selectedLineIdentity, selectedLineIndex: selectedSource?.selectedLineIndex }).index;
  return <>
    <section className="dispatch-data-section"><h3>Voucher details</h3><SourceDataFields value={document} /></section>
    <section className="dispatch-data-section"><div className="dispatch-data-section-title"><h3>All voucher items</h3><span>{lines.length} items received</span></div>
      {lines.length ? lines.map((line, index) => {
        const { description, itemName, quantity, quantityText, unit, rate, amount, ...references } = line;
        return <article key={JSON.stringify([line.lineIdentity, index])} className={`dispatch-data-item${selected === index ? ' selected' : ''}`}>
          <div className="dispatch-data-item-label"><span>Item {index + 1}</span>{selected === index && <strong>Currently reviewing</strong>}</div>
          <h4>{itemName || 'Stock item not supplied'}</h4>{description && <p className="dispatch-data-description">{description}</p>}
          <dl className="dispatch-data-item-metrics">{[['Quantity', sourceQuantity({ quantity, quantityText, unit })], ['Rate', sourceNumber(rate)], ['Amount', sourceNumber(amount)]].map(([name, entry]) => <div key={name}><dt>{name}</dt><dd>{entry}</dd></div>)}</dl>
          <SourceDataFields value={references} />
        </article>;
      }) : <p className="dispatch-data-empty">No item rows received.</p>}
    </section>
  </>;
}

export default function DispatchSourceDialog({ lineId, mode, source, onClose }) {
  const dialog = useRef(null);
  const [result, setResult] = useState(null);
  const [revision, setRevision] = useState(0);
  const title = mode === 'review' ? 'Review details' : 'Tally data';
  const query = `/api/dispatch/lines/${lineId}/source?format=${mode === 'review' ? 'review' : 'tally'}`;
  useEffect(() => {
    const element = dialog.current;
    if (!element.open) element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    let active = true;
    requestJson(query).then(data => { if (active) setResult({ data }); })
      .catch(error => { if (active) setResult({ error: error.message }); });
    return () => { active = false; };
  }, [query, revision]);
  return <dialog ref={dialog} className="dispatch-data-dialog" aria-labelledby="dispatch-data-title" aria-describedby="dispatch-data-description" onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className="dispatch-data-header"><div><p>{mode === 'review' ? 'SAVED SOURCE & REVIEW CONTEXT' : 'RECEIVED FROM TALLY'}</p><h2 id="dispatch-data-title">{title}</h2><span>{source?.voucherNumber} · {source?.partyName}</span></div><button type="button" aria-label="Close data viewer" onClick={onClose}>×</button></header>
    <div className="dispatch-data-body"><p id="dispatch-data-description">{source?.voucherTypeName} · {source?.voucherDate}. View the complete saved data for this voucher. Expand a source record to see its fields.</p>
      {!result && <p className="dispatch-data-loading" role="status">Loading complete {title.toLowerCase()}…</p>}
      {result?.error && <div className="dispatch-data-error" role="alert"><p>{result.error}</p><button type="button" onClick={() => { setResult(null); setRevision(value => value + 1); }}>Retry loading data</button></div>}
      {result?.data && <DispatchSourceDetails data={result.data} selectedSource={source} />}
    </div>
    <footer className="dispatch-data-footer"><span>Read only · original data is retained</span><button type="button" onClick={onClose}>Close</button></footer>
  </dialog>;
}
