"use client";

import { useRef, useState } from 'react';
import { requestJson } from '@/lib/client-request.mjs';

export default function DispatchPartyFilter({ selected, onChange, includeHistory = false, financialYear = '' }) {
  const [parties, setParties] = useState(null);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const list = useRef(null);
  const dropdown = useRef(null);
  const load = async () => {
    if (loading || parties) return;
    setLoading(true); setError('');
    try { setParties((await requestJson(`/api/dispatch/parties${financialYear ? `?fy=${encodeURIComponent(financialYear)}` : includeHistory ? '?history=1' : ''}`)).parties); }
    catch (error) { setError(error.message); }
    finally { setLoading(false); }
  };
  const options = [...new Set([...(parties || []), ...selected])]
    .filter(name => name.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) => Number(/^VEE PEE CREATIONS/i.test(b)) - Number(/^VEE PEE CREATIONS/i.test(a)) || a.localeCompare(b));
  const pages = Math.max(1, Math.ceil(options.length / 20));
  const currentPage = Math.min(page, pages);
  const change = values => onChange(values, { all: Boolean(parties?.length && parties.every(name => values.includes(name))) });
  const changePage = value => { setPage(value); if (list.current) list.current.scrollTop = 0; };
  const close = () => {
    if (!dropdown.current) return;
    dropdown.current.open = false;
    dropdown.current.querySelector('summary')?.focus();
  };
  return <details ref={dropdown} className="dispatch-party-filter" onToggle={event => { if (event.currentTarget.open) load(); }}>
    <summary>Buyer / Party · {selected.length ? `${selected.length} selected` : 'All buyers'}</summary>
    <div className="dispatch-party-options">
      <input aria-label="Find buyer or party" placeholder="Find buyer / party" value={search} onChange={event => { setSearch(event.target.value); changePage(1); }} />
      <div className="dispatch-party-actions">
        <button type="button" onClick={() => change([...new Set([...selected, ...options])])} disabled={!options.length || options.every(name => selected.includes(name))}>{search.trim() ? 'Select all matches' : 'Select all'}</button>
        <button type="button" onClick={() => change([])} disabled={!selected.length}>Clear buyer selection</button>
      </div>
      {loading && <p role="status">Loading buyers…</p>}
      {error && <p role="alert">{error} <button type="button" onClick={load}>Retry</button></p>}
      <div className="dispatch-party-list" ref={list} role="group" aria-label="Select buyers or parties">
        {options.slice((currentPage - 1) * 20, currentPage * 20).map(name => <label key={name}><input type="checkbox" checked={selected.includes(name)} onChange={event => change(event.target.checked ? [...selected, name] : selected.filter(value => value !== name))} /><span>{name}</span></label>)}
        {parties && !options.length && <p>No buyers match.</p>}
      </div>
      <div className="dispatch-party-pagination">
        {parties && <>
        <span role="status">{options.length} buyers · Page {currentPage} of {pages} · {selected.length} selected</span>
        <button type="button" aria-label="Previous buyer page" disabled={currentPage <= 1} onClick={() => changePage(currentPage - 1)}>Previous</button>
        <button type="button" aria-label="Next buyer page" disabled={currentPage >= pages} onClick={() => changePage(currentPage + 1)}>Next</button>
        </>}
        <button type="button" className="dispatch-party-done" onClick={close}>Done</button>
      </div>
    </div>
  </details>;
}
