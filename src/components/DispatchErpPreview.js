export default function DispatchErpPreview({ row }) {
  const payloads = row.proposedPayloads || [];
  const complete = ['POSTED', 'ALREADY_RECORDED'].includes(row.processingState);
  const existing = row.existingDispatch || row.erpTransactions?.[0];
  const candidates = row.candidateOrders || [];
  const target = row.automaticMatch?.orderId || row.suggestedMatch?.orderId || payloads[0]?.dispatchOrderId;
  const matched = candidates.filter(order => String(order.id) === String(target));
  const orders = matched.length ? matched : candidates.slice(0, 5);
  return <section className="dispatch-erp-preview dispatch-erp-panel" aria-label="ERP data">
    <p className="dispatch-eyebrow">2 · ERP DATA</p>
    <h3>{complete ? 'Already recorded in ERP' : orders.length ? 'ERP orders found' : 'ERP lookup result'}</h3>
    {existing ? <div className="dispatch-erp-existing"><strong>{existing.itemName}</strong><dl>{[['Transaction', existing.id], ['Invoice', existing.invoiceNo], ['Challan', existing.challanNo], ['Job No.', existing.jobCardNo], ['Quantity', existing.dispatchQty], ['Dispatch date', existing.dispatchDate]].map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value ?? '—'}</dd></div>)}</dl></div> : null}
    {row.automaticMatch && <p className="dispatch-auto-confirmed">Automatically matched: Job {row.automaticMatch.jobCardNo}. {row.automaticMatch.reason}</p>}
    {orders.map(order => <article className="dispatch-erp-order" key={order.id}><strong>{order.itemName}</strong><dl>{[['Job No.', order.jobCardNo], ['Client', order.partyName], ['PO', order.poNo], ['Item code', order.itemCode], ['Order quantity', order.orderQty], ['Pending quantity', order.pendingQty]].map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value ?? '—'}</dd></div>)}</dl></article>)}
    {!existing && !orders.length && !payloads.length && <p>No ERP match is stored yet. Automatic checking looks for existing dispatches and matching orders.</p>}
    {!complete && orders.length > 0 && !row.automaticMatch && row.processingState !== 'READY_TO_POST' && <p>These are ERP candidates. The unresolved checks are listed in step 3.</p>}
    {payloads.length > 0 && <details className="dispatch-proposed-details"><summary>{complete ? 'Recorded dispatch values' : 'Proposed dispatch values'}</summary><p>{complete ? 'Saved dispatch values.' : 'ERP posting requires all blocking checks to be resolved.'}</p>{payloads.map((payload, index) => <div key={index}><strong>{payload.itemName} · Job {payload.jobCardNo}</strong><dl>{[['Challan', payload.challanNo], ['Dispatch date', payload.dispatchDate], ['Quantity', payload.dispatchQty], ['Rate', payload.rate], ['Invoice', payload.invoiceNo], ['Delivery note', payload.dnNo], ['Against DN', payload.linkedDnNos], ['Dispatch type', payload.dispatchType], ['PO', payload.poNo]].map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value ?? '—'}</dd></div>)}</dl></div>)}</details>}
  </section>;
}
