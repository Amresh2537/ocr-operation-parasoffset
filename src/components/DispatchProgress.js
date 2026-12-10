"use client";

import { useEffect, useState } from 'react';
import { requestJson } from '@/lib/client-request.mjs';
import { dispatchReceiptStatus } from '@/lib/dispatch-progress.mjs';

const number = value => Number(value || 0).toLocaleString('en-IN');
const time = value => value ? new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', second: '2-digit' }).format(new Date(value)) + ' IST' : 'No receipt yet';
const date = value => value ? new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`)) : '—';

export default function DispatchProgress({ revision, onReview }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    let timer;
    async function load() {
      if (typeof document !== 'undefined' && document.hidden) {
        timer = setTimeout(load, 60000);
        return;
      }
      setLoading(true);
      try {
        const body = await requestJson('/api/dispatch/progress');
        if (active) { setData(body); setError(''); }
      } catch (error) {
        if (active) setError(error.message);
      } finally {
        if (active) {
          setLoading(false);
          // Refresh after completion so slow reads never overlap.
          timer = setTimeout(load, 60000);
        }
      }
    }
    load();
    return () => { active = false; clearTimeout(timer); };
  }, [revision, refresh]);
  return <section className="dispatch-card dispatch-progress" aria-labelledby="dispatch-progress-title" aria-busy={loading}>
    <div className="dispatch-card-head"><div><p>OVERALL PROGRESS</p><h2 id="dispatch-progress-title">Received &amp; pending</h2></div><button type="button" onClick={() => setRefresh(value => value + 1)} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh progress'}</button></div>
    <p className="dispatch-progress-scope">{data ? `${date(data.from)} onwards · All voucher dates through ${date(data.to)}` : 'From 1 April 2026 onwards'} · Updates every minute while this tab is visible</p>
    {error && <p role="alert" className="dispatch-error">Progress could not refresh: {error}{data ? '. Showing the last successful counts below.' : ''}</p>}
    {!data ? <p role="status">{error ? 'Counts unavailable. Refresh to retry.' : 'Loading received and pending counts…'}</p> : <>
      <div className="dispatch-progress-contact"><b>{error ? 'Update unavailable' : dispatchReceiptStatus(data.sync, data.checkedAt)}</b><span>Last data received: {time(data.sync?.lastReceiptAt)}</span><span>Counts checked: {time(data.checkedAt)}</span></div>
      <div className="dispatch-progress-grid">
        <article><span>Received vouchers</span><strong>{number(data.documents)}</strong><small>{number(data.deliveryNotes)} delivery notes · {number(data.otherVouchers)} invoices / other</small></article>
        <article><span>Still to receive</span><strong className="dispatch-progress-unknown">Unknown</strong><small>Tally total is not available yet. Remaining vouchers cannot be calculated.</small></article>
        <article><span>Pending item lines</span><strong className="warning">{number(data.pending)}</strong><small>{number(data.review)} review · {number(data.changed)} source changes · {number(data.errors)} errors · {number(data.awaitingProcessing)} awaiting processing</small><button type="button" onClick={onReview}>Open pending queue</button></article>
        <article><span>Recorded in ERP</span><strong>{number(data.recorded)}</strong><small>{number(data.posted)} newly written · {number(data.alreadyRecorded)} already recorded</small></article>
      </div>
      <div className="dispatch-progress-meter"><div><b>ERP recording progress</b><span>{number(data.recorded)} / {number(data.totalLines)} received item lines · {data.recordedPercent}%</span></div><progress max={Math.max(1, data.totalLines)} value={data.recorded} aria-label="Received item lines recorded in ERP" /><p>{number(data.excluded)} rejected / optional lines{data.forceClosed > 0 ? ` · ${number(data.forceClosed)} force closed with remarks` : ''}{data.reportOnlyLines > 0 ? ` · ${number(data.reportOnlyLines)} lines imported report-only. Automatic clean writes can separately authorize their posting after all checks pass.` : ''}</p></div>
      <p className="dispatch-progress-coverage">Received voucher dates: {data.firstVoucherDate ? `${date(data.firstVoucherDate)} – ${date(data.lastVoucherDate)}` : 'None yet'}. These overall counts are independent of the selected daily date.</p>
    </>}
  </section>;
}
