'use client';

import { useEffect, useState } from 'react';
import { requestJson } from '@/lib/client-request.mjs';

const cents = value => {
  const match = /^(\d+)(?:\.(\d{1,2})0*)?$/.exec(String(value ?? '').trim());
  return match ? BigInt(match[1]) * 100n + BigInt((match[2] || '').padEnd(2, '0')) : null;
};
const amount = value => `${value / 100n}.${String(value % 100n).padStart(2, '0')}`;
const money = value => `₹${value == null ? '—' : amount(value)}`;

export default function DispatchInvoiceOperations({ row, disabled = false, onComplete, onBusyChange }) {
  const [open, setOpen] = useState(false), [data, setData] = useState(null), [draft, setDraft] = useState({});
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('');
  const [note, setNote] = useState(''), [revision, setRevision] = useState(0);
  const [roles, setRoles] = useState({});
  useEffect(() => {
    if (!open) return;
    let active = true;
    requestJson(`/api/dispatch/lines/${row.id}/operations`).then(result => {
      if (!active) return;
      setData(result);
      setRoles(Object.fromEntries([...result.items.map(item => [item.id, 'physical_item']), ...result.charges.map(charge => [charge.id, 'charge_only'])]));
      setDraft(Object.fromEntries(result.charges.map(charge => [charge.id, Object.fromEntries(result.items.map(item =>
        [item.id, charge.shares.find(share => share.lineId === item.id)?.amount ?? (result.items.length === 1 ? String(charge.amount) : '')]))])));
    }).catch(error => { if (active) setError(error.message); });
    return () => { active = false; };
  }, [open, row.id, row.version, revision]);

  const allLines = data ? [...data.items, ...data.charges] : [];
  const items = allLines.filter(row => roles[row.id] === 'physical_item');
  const charges = allLines.filter(row => roles[row.id] === 'charge_only');
  const validation = charges.map(charge => {
    const shares = items.map(item => draft[charge.id]?.[item.id] || '0').map(cents);
    const total = shares.every(value => value != null) ? shares.reduce((sum, value) => sum + value, 0n) : null;
    return { charge, total, valid: total != null && cents(charge.amount) != null && total === cents(charge.amount) };
  });
  const printedValues = allLines.map(row => cents(row.amount));
  const invoiceValue = printedValues.length && printedValues.every(value => value != null) ? printedValues.reduce((sum, value) => sum + value, 0n) : null;
  function changeRole(lineId, countQuantity) {
    const next = { ...roles, [lineId]: countQuantity ? 'physical_item' : 'charge_only' };
    const targets = allLines.filter(row => next[row.id] === 'physical_item');
    setRoles(next);
    setDraft(current => Object.fromEntries(allLines.filter(row => next[row.id] === 'charge_only').map(charge => [charge.id,
      Object.fromEntries(targets.map(item => [item.id, targets.length === 1 ? String(charge.amount) : current[charge.id]?.[item.id] || '']))])));
  }
  async function save() {
    setBusy(true); onBusyChange?.(true); setError(''); setMessage('');
    try {
      const allocations = charges.map(charge => {
        let shares = items.map(item => ({ lineId: item.id, amount: draft[charge.id]?.[item.id] || '0' }))
          .filter(share => cents(share.amount) > 0n);
        if (!shares.length && cents(charge.amount) === 0n) shares = [{ lineId: items[0].id, amount: '0.00' }];
        return { chargeId: charge.id, shares };
      });
      const result = await requestJson(`/api/dispatch/lines/${row.id}/operations`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: data.token, allocations, note, roles: allLines.map(row => ({ lineId: row.id, role: roles[row.id] })) }) });
      setMessage('Billing setup saved. Each item keeps its own quantity; service charges add value only.');
      setData(null); setRevision(value => value + 1);
      try { await onComplete?.(result); }
      catch { setError('Billing setup was saved, but the entry view could not refresh. Reload the page before saving in ERP.'); }
    } catch (error) { setError(error.message); }
    finally { setBusy(false); onBusyChange?.(false); }
  }
  if (/delivery|^dn$|return/i.test(row.voucherTypeName || '')) return null;
  return <section className="dispatch-invoice-operations" aria-label="Quantity once and operations billing">
    <button type="button" className="dispatch-operations-toggle" aria-expanded={open} disabled={disabled || busy} onClick={() => setOpen(value => !value)}>
      Quantity once + operations billing
    </button>
    {open && <div className="dispatch-operations-body">
      <h4>Count goods once. Combine the operation values.</h4>
      <p>Printing, graining, plates and packing belong to the item below. Their service quantities add no physical dispatch.</p>
      {error && <p role="alert" className="dispatch-error">{error}</p>}
      {message && <p role="status">{message}</p>}
      {!data ? !error && <p role="status">Loading invoice operations…</p> : <>
        {!data.editable && <p>Billing changes are locked because this invoice is already recorded, being processed, or awaiting verification. Use the existing-entry correction flow.</p>}
        {data.issue && <p>{data.issue}</p>}
        {!items.length && <p role="alert">Keep at least one main item checked to count the goods quantity.</p>}
        <fieldset className="dispatch-operation-roles" disabled={!data.editable || busy || disabled}><legend>Which lines count goods quantity?</legend>
          <p>Keep the main goods item checked. Uncheck an additional operation to include its value without counting its quantity again.</p>
          {allLines.map(line => <label key={line.id}><input type="checkbox" checked={roles[line.id] === 'physical_item'}
            disabled={!data.editable || busy || disabled || !(line.canCountQuantity ?? data.items.some(item => item.id === line.id))}
            aria-label={`Count goods quantity from ${line.title || line.itemName}, source quantity ${line.quantity ?? '—'}`}
            onChange={event => changeRole(line.id, event.target.checked)} />{line.title || line.itemName} · {line.quantity ?? '—'} {line.unit || ''}</label>)}
        </fieldset>
        <div className="dispatch-operations-scroll"><table><caption>Main items — quantities stay on these items</caption><thead><tr>
          <th>JOB / item</th><th>Goods quantity</th><th>Printing / item value</th><th>Combined billing</th>
        </tr></thead><tbody>{items.map(item => {
          const values = charges.map(charge => cents(draft[charge.id]?.[item.id] || '0'));
          const base = cents(item.amount), total = base != null && values.every(value => value != null) ? base + values.reduce((sum, value) => sum + value, 0n) : null;
          return <tr key={item.id}><td><strong>{item.title}</strong><small>JC {item.job || 'Missing'} / S.No. {item.serial || 'Missing'}</small></td>
            <td>{item.quantity} {item.unit}<small>{item.linkedDnNos ? 'From linked DN — no additional physical quantity on this bill' : 'Count this quantity once'}</small></td>
            <td>{money(base)}</td><td>{money(total)}</td></tr>;
        })}</tbody></table></div>
        <p><strong>Goods quantity counted once: {items.reduce((sum, item) => sum + Number(item.quantity || 0), 0)}. Total invoice value excluding GST: {money(invoiceValue)}.</strong></p>
        {charges.length ? <>
          <p>Assign each charge to its item. For shared charges, enter the amount for each JOB; the full printed charge must be allocated.</p>
          <div className="dispatch-operations-scroll"><table><caption>Service charges — billing value only</caption><thead><tr>
            <th>Operation</th><th>Printed amount</th>{items.map(item => <th key={item.id}>{item.title}<small>JC {item.job || 'Missing'} / S.No. {item.serial || 'Missing'}</small></th>)}<th>Allocation</th>
          </tr></thead><tbody>{validation.map(({ charge, total, valid }) => <tr key={charge.id}><td>{charge.itemName}<small>Source quantity: {charge.quantity ?? '—'} · Adds 0 dispatch quantity</small></td>
            <td>{money(cents(charge.amount))}</td>{items.map(item => <td key={item.id}><input type="text" inputMode="decimal"
              aria-label={`${charge.itemName} (source quantity ${charge.quantity ?? '—'}) amount for ${item.title}, JC ${item.job}, S.No ${item.serial}`}
              value={draft[charge.id]?.[item.id] || ''} disabled={!data.editable || busy || disabled}
              onChange={event => setDraft(current => ({ ...current, [charge.id]: { ...current[charge.id], [item.id]: event.target.value } }))} /></td>)}
            <td>{money(total)}<small>{valid ? 'Fully allocated' : 'Allocate the exact printed amount'}</small></td></tr>)}</tbody></table></div>
        </> : <p>No separate service charge lines were found on this invoice.</p>}
        {data.editable && <><label>Review note (optional)<input value={note} maxLength={1000} disabled={busy || disabled} onChange={event => setNote(event.target.value)} /></label>
          <div className="dispatch-actions"><button type="button" disabled={busy || disabled || !items.length || validation.some(row => !row.valid)} onClick={save}>
            {busy ? 'Saving billing…' : 'Save quantity-once billing'}
          </button></div><p>This saves the billing setup. Use the item’s ERP save action after delivery and duplicate checks pass.</p></>}
      </>}
      {error && <button type="button" disabled={busy || disabled} onClick={() => { setError(''); setData(null); setRevision(value => value + 1); }}>Reload operations</button>}
    </div>}
  </section>;
}
