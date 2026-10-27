export default function DispatchErpPreview({ row }) {
  const payloads = row.proposedPayloads || [];
  const complete = ["POSTED", "ALREADY_RECORDED"].includes(row.processingState);
  return <section className="dispatch-erp-preview"><p className="dispatch-eyebrow">{complete ? "VERIFIED ERP RESULT" : "WILL BE WRITTEN TO ERP"}</p>
    <h3>{complete ? "Dispatch recorded" : "Proposed dispatch"}</h3>
    {!payloads.length ? <p>No validated write is ready. Resolve the flags and recheck to build the ERP entry.</p> : <>
      <p>{complete ? "Recorded values from the evaluated entry." : "Last evaluated values. After changing a field or target, save and recheck to refresh this preview."}</p>
      {payloads.map((payload, index) => <div key={index}><strong>{payload.itemName} · Job {payload.jobCardNo}</strong><dl>{[["Challan", payload.challanNo], ["Dispatch date", payload.dispatchDate], ["Quantity", payload.dispatchQty], ["Rate", payload.rate], ["Invoice", payload.invoiceNo], ["Delivery note", payload.dnNo], ["Against DN", payload.linkedDnNos], ["Dispatch type", payload.dispatchType], ["PO", payload.poNo]].map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value || "—"}</dd></div>)}</dl></div>)}
    </>}
  </section>;
}
