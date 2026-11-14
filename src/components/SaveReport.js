'use client';

import { Fragment, useState } from 'react';
import SavedRemarkEditor from './SavedRemarkEditor';
import { resolutionLines } from '@/lib/review-issues.mjs';
import { savedUserLabel } from '@/lib/saved-user-display.mjs';
import { mappingWorkflow } from '@/lib/mapping-workflow.mjs';
import { reportRows, reportSummary, reportStatus, reportMode, reportCsv, reportDate, orderedReportRows, liveReportRecords } from '@/lib/save-report.mjs';

const labels = { saved: 'Saved in ERP', needs_verify: 'Verify ERP', ignored: 'Ignored / handled', rejected: 'Rejected', duplicate_blocked: 'Excluded duplicates' };
const formatTime = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) : 'Time not recorded';
const PAGE_SIZE = 25;

export default function SaveReport({ entries, files, loading = false, onRefresh, onSaveRemark }) {
  const [file, setFile] = useState('');
  const [status, setStatus] = useState('saved');
  const [date, setDate] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState(null);
  const [refreshError, setRefreshError] = useState('');
  async function refreshReport() {
    setRefreshError('');
    try { await onRefresh(); } catch (error) { setRefreshError(error.message); }
  }
  const liveEntries = liveReportRecords(entries).filter(entry => Object.hasOwn(labels, reportStatus(entry)));
  const query = search.trim().toLowerCase();
  const visible = orderedReportRows(reportRows(liveEntries, { file, status, date }).filter(entry => !query || [entry.fileName, entry.jobName, entry.clientName, entry.jobCardNumber, entry.completionId, entry.operationName, entry.processType, savedUserLabel(entry)].some(value => String(value || '').toLowerCase().includes(query))));
  const overall = reportSummary(liveEntries);
  const fileNames = [...new Set([...files.map(item => item.name), ...liveEntries.map(item => item.fileName)].filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const pages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const currentPage = Math.min(page, pages);
  const shown = visible.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const selectStatus = value => { setStatus(value); setPage(1); };
  const reset = () => { setFile(''); setStatus('all'); setDate(''); setSearch(''); setPage(1); };
  const exportCsv = () => {
    const url = URL.createObjectURL(new Blob(['\ufeff', reportCsv(visible, { liveOnly: true })], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `pdf-save-report-${reportDate(new Date())}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };
  return <section className="card save-report report-redesign">
    <div className="card-head"><div><h2>Save Report</h2><p>Completed ERP records and write outcomes. Pending reviews stay in ERP mapping and By group.</p></div><div className="toolbar">{onRefresh ? <button type="button" className="btn secondary" disabled={loading} onClick={refreshReport}>{loading ? "Refreshing…" : "Refresh"}</button> : null}<button type="button" className="btn secondary" disabled={loading || !visible.length} onClick={exportCsv}>Export CSV ({visible.length})</button></div></div>
    <div className="report-body" aria-busy={loading}>
      {refreshError ? <p role="alert">{refreshError}</p> : null}
      {loading ? <p className="workspace-loading" role="status">Loading ERP save history…</p> : null}
      <div className="report-status-cards" aria-label="Save report summary">{Object.entries(labels).map(([key, label]) => <button type="button" key={key} className={`report-status-card ${key} ${status === key ? 'active' : ''}`} aria-pressed={status === key} onClick={() => selectStatus(status === key ? 'all' : key)}><span>{label}</span><b>{overall[key]}</b></button>)}</div>
      <div className="report-search-bar"><label>Search records<input className="input" type="search" value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} placeholder="Job, client, file, JC or completion ID…" /></label><label>Status<select className="input" value={status} onChange={event => selectStatus(event.target.value)}><option value="all">All records</option>{Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label} ({overall[key]})</option>)}</select></label><label>Source PDF<select className="input" value={file} onChange={event => { setFile(event.target.value); setPage(1); }}><option value="">All PDFs</option>{fileNames.map(name => <option key={name} value={name}>{name}</option>)}</select></label></div>
      <details className="report-more-filters"><summary>Date filter</summary><div className="report-filters"><label>Date (IST)<input className="input" type="date" value={date} onChange={event => { setDate(event.target.value); setPage(1); }} /><small>Save date; last update for unsaved rows.</small></label></div></details>
      <div className="report-list-heading"><div><h3>{status === 'all' ? 'All records' : labels[status]}</h3><p>{visible.length} matching records{status === 'saved' ? ' · newest saves first' : ' · ordered by status, PDF and page'}</p></div><button type="button" className="row-secondary-action" onClick={reset}>Show all / clear filters</button></div>
      <div className="report-table-scroll"><table className="report-table report-records"><thead><tr><th>Job & source</th><th>Production</th><th>Quantity</th><th>Status</th><th>Save details</th><th><span className="report-accessible-label">Record details</span></th></tr></thead><tbody>{shown.map(entry => {
        const key = entry.id || String(entry._id);
        const kind = reportStatus(entry);
        const saved = kind === 'saved';
        const workflow = mappingWorkflow(entry);
        const completion = entry.completionId;
        const history = resolutionLines(entry);
        return <Fragment key={key}><tr className={expanded === key ? 'expanded' : ''}>
          <td><strong>{entry.jobName || entry.clientName || entry.fileName || 'Production row'}</strong>{entry.clientName && entry.jobName ? <span>{entry.clientName}</span> : null}<small>{entry.fileName || 'Source not recorded'} · Page {entry.page ?? '—'}</small><small>JC {entry.jobCardNumber || '—'}{entry.jobNumber ? ` · PDF Job ${entry.jobNumber}` : ''}</small></td>
          <td><strong>{entry.operationName || entry.processType || 'Operation not selected'}</strong><span>{entry.actualMachineName || entry.machineName || entry.sourceMachineName || 'Machine not selected'}</span>{entry.workDate ? <small>Production: {entry.workDate}</small> : null}</td>
          <td className="report-quantity"><strong>{entry.quantity == null ? '—' : Number(entry.quantity).toLocaleString('en-IN')}</strong><small>{entry.unit || 'Unit not recorded'}</small>{entry.overQuantity?.override ? <span className="report-override">Excess override</span> : null}</td>
          <td><span className={`report-status-badge ${kind}`}>{kind === 'pending' ? workflow.label : labels[kind]}</span>{reportMode(entry) !== 'unverified' ? <small className={`report-mode ${reportMode(entry)}`}>Live ERP</small> : null}</td>
          <td>{saved ? <><strong>{completion ? `Completion ID: ${completion}` : 'ID not recorded'}</strong><span>{formatTime(entry.savedAt)}</span><small>Already saved by {savedUserLabel(entry)}</small>{onSaveRemark ? <SavedRemarkEditor entry={entry} onSave={onSaveRemark} onRefresh={onRefresh} disabled={loading} /> : null}</> : <><span>{kind === 'needs_verify' ? 'Save outcome needs verification' : 'Not saved in ERP'}</span>{kind === 'ignored' ? <><span>{formatTime(entry.ignoredAt)}</span><small>Ignored by {entry.ignoredByDisplayName || entry.ignoredBy || 'Reviewer'}</small></> : null}{kind === 'needs_verify' && entry.completionId ? <small>Completion ID: {entry.completionId}</small> : null}</>}</td>
          <td><button type="button" className="report-details-button" aria-expanded={expanded === key} aria-controls={`report-detail-${key}`} onClick={() => setExpanded(value => value === key ? null : key)}>{expanded === key ? 'Close' : 'Details'}</button></td>
        </tr>{expanded === key ? <tr className="report-expanded-row" id={`report-detail-${key}`}><td colSpan={6}><div className="report-expanded-content"><div><h4>{saved ? 'Save record' : 'Current status'}</h4><p>{saved ? `ERP completion verified. ${entry.sourceRow || ''}` : workflow.detail}</p>{!saved ? <p>{workflow.next}</p> : null}{entry.linkedSources?.length > 1 ? <details><summary>{entry.linkedSources.length} matching source rows · one ERP completion</summary><ul>{entry.linkedSources.map(source => <li key={`${source.id}:${source.fileName}`}>{source.fileName} · Page {source.page} · {source.sourceRow}</li>)}</ul></details> : null}{entry.fileId ? <a className="source-link" href={`/api/imports/${entry.fileId}/pdf#page=${entry.page || 1}`} target="_blank" rel="noreferrer">Open source PDF ↗</a> : null}{entry.localJobNumber ? <p>Local Job No: {entry.localJobNumber}</p> : null}</div><div><h4>Quantity & warnings</h4>{entry.overQuantity ? <p>Completed {entry.overQuantity.completedQty} · ERP pending {entry.overQuantity.pendingQty} · Excess {entry.overQuantity.excessQty}<br />Override: {entry.overQuantity.override ? 'Recorded' : 'Not used'}</p> : <p>{saved ? 'No excess quantity override recorded.' : 'Quantity is checked against ERP during save.'}</p>}{[...new Set([...(entry.acceptedSaveWarnings || []), ...(entry.acceptedWarnings || [])])].map(note => <p key={note}>{note}</p>)}</div><div><h4>Review history</h4>{history.length ? history.map((line, index) => <p key={index}>{line}</p>) : <p>No review history recorded.</p>}</div></div></td></tr> : null}</Fragment>;
      })}</tbody></table>{!visible.length ? <div className="report-empty"><strong>{status === 'saved' ? 'No verified ERP saves match these filters.' : 'No matching records.'}</strong><p>Choose another status or clear the filters to see other records.</p></div> : null}</div>
      <div className="report-pagination"><span>{visible.length ? `${(currentPage - 1) * PAGE_SIZE + 1}–${Math.min(currentPage * PAGE_SIZE, visible.length)} of ${visible.length} records` : '0 records'}</span><div><button className="btn secondary compact-btn" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>Previous</button><span>Page {currentPage} of {pages}</span><button className="btn secondary compact-btn" disabled={currentPage === pages} onClick={() => setPage(currentPage + 1)}>Next</button></div></div>
      <details className="report-file-breakdown"><summary>PDF summary · {fileNames.length} files</summary><div className="report-table-scroll"><table className="report-table"><thead><tr><th>Source PDF</th>{Object.values(labels).map(label => <th key={label}>{label}</th>)}</tr></thead><tbody>{fileNames.map(name => { const counts = reportSummary(reportRows(liveEntries, { file: name })); return <tr key={name}><td><button className="row-secondary-action" onClick={() => { setFile(name); setPage(1); }}>{name}</button></td>{Object.keys(labels).map(kind => <td key={kind}>{counts[kind]}</td>)}</tr>; })}</tbody></table></div></details>
    </div>
  </section>;
}
