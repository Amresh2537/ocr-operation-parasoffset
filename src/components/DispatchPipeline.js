"use client";

import { useEffect, useState } from "react";
import DispatchLoading from "@/components/DispatchLoading";
import DispatchProgress from "@/components/DispatchProgress";
import DispatchReceivedPush from "@/components/DispatchReceivedPush";
import { requestJson } from "@/lib/client-request.mjs";
import { dispatchPostingStatus } from '@/lib/dispatch-posting-status.mjs';
import { dispatchDnStatus, needsDispatchReview } from "@/lib/dispatch-pipeline.mjs";

const today = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const label = state => ({ POSTED: "Written to ERP", ALREADY_RECORDED: "Already in ERP", REJECTED: "Rejected", READY_TO_POST: "Ready to write" }[state] || String(state || "Unprocessed").replaceAll("_", " "));

export default function DispatchPipeline({ view, revision, onReview, onSync, syncDisabled, admin = false }) {
  const [pushRevision, setPushRevision] = useState(0);
  const [date, setDate] = useState(today);
  const [year, setYear] = useState(() => Number(today().slice(0, 4)) - (Number(today().slice(5, 7)) < 4 ? 1 : 0));
  const [report, setReport] = useState(null);
  const [error, setError] = useState("");
  const [reportRefresh, setReportRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    async function loadReport() {
      setError("");
      try {
        const body = await requestJson(`/api/dispatch/pipeline?view=${view}&date=${date}&year=${year}`);
        if (!active) return;
        setReport({ ...body, key: `${view}:${date}:${year}` }); setError("");
      } catch (error) {
        if (active) setError(error.message);
      }
    }
    void loadReport();
    return () => {
      active = false;
    };
  }, [view, date, year, revision, pushRevision, reportRefresh]);
  const current = report?.key === `${view}:${date}:${year}` ? report : null;
  const moveDay = amount => { const next = new Date(`${date}T12:00:00Z`); next.setUTCDate(next.getUTCDate() + amount); setDate(next.toISOString().slice(0, 10)); };
  const groups = new Map();
  for (const row of current?.rows || []) {
    const key = `${row.companyKey}:${row.voucherGuid}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const states = current?.states || {};
  const held = (current?.rows || []).filter(needsDispatchReview);
  return <div className="dispatch-pipeline">
    <div className="dispatch-pipeline-top"><div><h2>{view === "gaps" ? "Sequential gaps" : "Daily dispatch overview"}</h2><p>{view === "gaps" ? "Missing numbers between vouchers received from Tally. Check the source before taking action." : "See what reached the ERP and resolve entries that need attention."}</p></div>
      {view === "gaps" ? <label>Financial year<input type="number" min="2000" max="2100" value={year} onChange={event => setYear(Number(event.target.value))} aria-label="Financial year starting year" /><small>April {year} – March {year + 1}</small></label> : <div className="dispatch-actions"><button onClick={() => moveDay(-1)} aria-label="Previous day">‹</button><input type="date" value={date} onChange={event => { if (event.target.value) setDate(event.target.value); }} aria-label="Dispatch date" /><button onClick={() => moveDay(1)} aria-label="Next day">›</button><button onClick={onSync} disabled={syncDisabled}>Sync now</button></div>}
    </div>
    {view !== 'gaps' && <DispatchProgress revision={`${revision}:${pushRevision}`} onReview={() => onReview()} />}
    {view !== 'gaps' && admin && <DispatchReceivedPush onProgress={() => setPushRevision(value => value + 1)} />}
    {view !== 'gaps' && !admin && <section className="dispatch-card"><div className="dispatch-card-head"><h2>Automatic clean writes</h2></div><p>A dispatch administrator must sign in to view or change automatic ERP posting settings.</p></section>}
    {error ? <p role="alert" className="dispatch-error">{error} <button type="button" onClick={() => setReportRefresh(value => value + 1)}>Retry report</button></p> : !current ? <DispatchLoading label={view === 'gaps' ? 'Loading sequential gaps…' : 'Loading daily dispatch report…'} /> : view === "gaps" ? <>
      <div className="dispatch-contract-note"><b>Observed sequence only</b><span>This checks received vouchers within each company, voucher type and numbering series. It cannot establish missing vouchers before the first or after the last received number. Cancelled vouchers remain part of the sequence.</span></div>
      {current.truncated && <p role="status">Showing gaps within the first 20,000 received vouchers. This financial year report is incomplete.</p>}
      {current.series?.length ? current.series.map((series, index) => <section className="dispatch-card" key={index}><div className="dispatch-card-head"><div><p>{series.company}</p><h2>{series.type} · {series.prefix || "Invoice "}{series.suffix}</h2></div><span>{series.missing} missing · {series.first} to {series.last}</span></div><div className="dispatch-pipeline-table"><table><thead><tr><th>Missing numbers</th><th>Between vouchers</th><th>Likely date window</th></tr></thead><tbody>{series.gaps.length ? series.gaps.map(gap => <tr key={gap.from}><td><span className="dispatch-status danger">{series.prefix}{gap.from}{gap.from !== gap.to ? ` – ${series.prefix}${gap.to}` : ""}{series.suffix}</span></td><td>{gap.between}</td><td>{gap.startDate} – {gap.endDate}</td></tr>) : <tr><td colSpan="3">No internal gaps in this received series.</td></tr>}</tbody></table></div></section>) : <div className="dispatch-pipeline-empty">No vouchers received for this financial year.</div>}
    </> : <>
      <div className="dispatch-pipeline-stats">{[["Written to ERP", states.POSTED || 0, "success"], ["Held / awaiting processing", Object.entries(states).filter(([state]) => needsDispatchReview({ processingState: state })).reduce((sum, [, count]) => sum + count, 0), "warning"], ["Already in ERP", states.ALREADY_RECORDED || 0, "success"], ["Rejected / optional", (states.REJECTED || 0) + (states.SOURCE_OPTIONAL || 0), "neutral"]].map(([name, count, tone]) => <article key={name}><strong className={tone}>{count}</strong><span>{name}</span><small>Voucher date: {date}</small></article>)}</div>
      {current.truncated && <p role="status">Showing the first 500 lines for this date. Counts include all lines.</p>}
      <section className="dispatch-card"><div className="dispatch-card-head"><div><p>EXCEPTIONS</p><h2>Held for review</h2></div><button onClick={() => onReview()}>Review entries</button></div><div className="dispatch-pipeline-table"><table><thead><tr><th>Document / client</th><th>Item</th><th>Qty</th><th>Why not pushed</th><th>What to fix</th><th>Action</th></tr></thead><tbody>{held.length ? held.map(row => <tr key={row.id}><td><b>{row.voucherNumber}</b><small>{row.partyName}</small></td><td>{row.itemName || row.description}</td><td>{row.quantityText || row.quantity}</td><td>{dispatchPostingStatus(row).reason}</td><td>{dispatchPostingStatus(row).action}</td><td><button onClick={() => onReview(row.id)}>Review</button></td></tr>) : <tr><td colSpan="6">No held entries in the displayed lines for this date.</td></tr>}</tbody></table></div></section>
      {[...groups.entries()].map(([key, rows]) => <section className="dispatch-card" key={key}><div className="dispatch-card-head"><div><p>{rows[0].voucherTypeName} · {rows[0].partyName}</p><h2>{rows[0].voucherNumber}{rows[0].challanNo ? ` · Challan ${rows[0].challanNo}` : ""}</h2></div><span>{rows.length} items</span></div><div className="dispatch-pipeline-table"><table><thead><tr><th>Item</th><th>Against</th><th>Qty</th><th>Rate</th><th>Status</th><th>DN link</th></tr></thead><tbody>{rows.map(row => <tr key={row.id}><td>{row.itemName || row.description}</td><td>{row.jobReference ? `Job ${row.jobReference}` : "Unmatched"}</td><td>{row.quantityText || row.quantity}</td><td>{row.rate || "—"}</td><td><span className={`dispatch-status ${needsDispatchReview(row) ? "warning" : "success"}`}>{label(row.processingState)}</span>{row.erpTransactionId && <small>ERP #{row.erpTransactionId}</small>}</td><td>{dispatchDnStatus(row)}<small>{row.linkedDnNos}</small></td></tr>)}</tbody></table></div></section>)}
      {!groups.size && <div className="dispatch-pipeline-empty">No dispatch data received for {date}.</div>}
    </>}
  </div>;
}
