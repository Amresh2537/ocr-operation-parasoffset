import { dispatchPartyKey } from '../lib/dispatch-party-name.mjs';

export default function DispatchErpPreview({ row, lookup }) {
  const payloads = row.proposedPayloads || [];
  const complete = ['POSTED', 'ALREADY_RECORDED'].includes(row.processingState);
  const existing = row.existingDispatch || row.erpTransactions?.[0];
  const job = lookup?.jobCardNo || row.overrides?.values?.jobCardNo || row.jobReference;
  const party = dispatchPartyKey(row.partyName);
  const sameScope = (number, buyer) => (!job || Number(number) === Number(job))
    && (!party || (buyer && dispatchPartyKey(buyer) === party));
  const candidates = (lookup ? lookup.orders || [] : row.candidateOrders || []).filter(order => order.id != null && sameScope(order.jobCardNo, order.partyName));
  const cards = (lookup ? lookup.cards || [] : row.jobCardLookup || []).filter(card => sameScope(card.jobCardNumber ?? card.jobCardNo, card.clientName || card.partyName));
  const fmsCandidate = lookup ? lookup.fmsItem : row.erpOrderEvidence?.fmsItem;
  const serial = row.overrides?.values?.serialReference || row.serialReference;
  const fms = fmsCandidate && sameScope(fmsCandidate.jobNo, fmsCandidate.partyName)
    && (!serial || Number(serial) === Number(fmsCandidate.serialNumber)) ? fmsCandidate : null;
  const target = lookup ? null : row.automaticMatch?.orderId || row.suggestedMatch?.orderId || payloads[0]?.dispatchOrderId;
  const matched = candidates.filter(order => String(order.id) === String(target));
  const orders = matched.length ? matched : candidates.slice(0, 5);
  const renderOrder = order => <article className="dispatch-erp-order" key={order.id}><div className="dispatch-order-heading"><strong>{order.itemName}</strong><span className={`dispatch-order-balance ${Number(order.pendingQty) === 0 && order.pendingQty != null && order.pendingQty !== '' ? 'empty' : ''}`}>{order.pendingQty != null && order.pendingQty !== '' ? `${order.pendingQty} pending` : 'Balance not supplied'}</span></div><dl>{[['Job No.', order.jobCardNo], ['Client', order.partyName], ['PO', order.poNo], ['Item code', order.itemCode], ['Order quantity', order.orderQty], ['Pending quantity', order.pendingQty]].map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value === '' || value == null ? 'Not supplied' : value}</dd></div>)}</dl></article>;
  return <section className="dispatch-erp-preview dispatch-erp-panel" aria-label="ERP data">
    <p className="dispatch-eyebrow">2 · ERP DATA</p>
    <h3>{complete ? 'Already recorded in ERP' : orders.length ? 'ERP orders found' : 'ERP lookup result'}</h3>
    <p className="dispatch-panel-help">{lookup ? lookup.loading ? `Searching ERP for Job ${lookup.jobCardNo}…` : lookup.error || `ERP lookup for Job ${lookup.jobCardNo || 'number entered'}.` : complete ? 'Verified dispatch details from ERP.' : row.automaticMatch ? 'An ERP order has been matched. Compare the item, job number and quantity.' : 'Possible orders to compare. A suggestion is not a confirmed match.'}</p>
    {existing ? <div className="dispatch-erp-existing"><strong>{existing.itemName}</strong><dl>{[['Transaction', existing.id], ['Invoice', existing.invoiceNo], ['Challan', existing.challanNo], ['Job No.', existing.jobCardNo], ['Quantity', existing.dispatchQty], ['Dispatch date', existing.dispatchDate]].map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value ?? '—'}</dd></div>)}</dl></div> : null}
    {!lookup && row.automaticMatch && <p className="dispatch-auto-confirmed">Automatically matched: Job {row.automaticMatch.jobCardNo}. {row.automaticMatch.reason}</p>}
    {orders.slice(0, 2).map(renderOrder)}
    {!orders.length && fms && <article className="dispatch-erp-order"><strong>{fms.itemName}</strong><p>Verified FMS: JC {fms.jobNo} / S.No {fms.serialNumber} · {fms.orderQty} ordered.</p><p>A dispatch order is not required. Posting against this FMS item still needs quantity, linked DN and duplicate checks to pass.</p></article>}
    {!orders.length && cards.map((card, index) => <article className="dispatch-erp-order" key={card.id || index}><strong>Job {card.jobCardNumber ?? card.jobCardNo}</strong><p>{card.clientName || card.partyName}</p><p>{(card.jobNames || []).map(name => typeof name === 'string' ? name : name.name || name.itemName).filter(Boolean).join(', ')}</p><p>Job card found. Verify the JC/S.No and product before posting. A dispatch order is not required.</p></article>)}
    {orders.length > 2 && <details className="dispatch-more-orders"><summary>More possible orders ({orders.length - 2})</summary>{orders.slice(2).map(renderOrder)}</details>}
    {!existing && !orders.length && !payloads.length && !fms && <p>{lookup ? lookup.loading ? 'Loading dispatch orders…' : 'No dispatch orders returned for this job number.' : 'No verified ERP item is stored yet. Check the JC, S.No, buyer and product.'}</p>}
    {!complete && orders.length > 0 && !row.automaticMatch && row.processingState !== 'READY_TO_POST' && <p>These are ERP candidates. The unresolved checks are listed in step 3.</p>}
    {payloads.length > 0 && <details className="dispatch-proposed-details"><summary>{complete ? 'Recorded dispatch values' : 'Proposed dispatch values'}</summary><p>{complete ? 'Saved dispatch values.' : 'ERP posting requires all blocking checks to be resolved.'}</p>{payloads.map((payload, index) => <div key={index}><strong>{payload.itemName} · Job {payload.jobCardNo}</strong><dl>{[['Challan', payload.challanNo], ['Dispatch date', payload.dispatchDate], ['Quantity', payload.dispatchQty], ['Rate', payload.rate], ['Invoice', payload.invoiceNo], ['Delivery note', payload.dnNo], ['Against DN', payload.linkedDnNos], ['Dispatch type', payload.dispatchType], ['PO', payload.poNo]].map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value ?? '—'}</dd></div>)}</dl></div>)}</details>}
  </section>;
}
