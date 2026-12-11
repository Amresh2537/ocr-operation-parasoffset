"use client";

export default function DispatchPreviousYearJob({ row, lookup, fix, setFix, busy, onCheck }) {
  const currentLookup = lookup?.jobCardNo === String(fix.jobCardNo || '').trim()
    && lookup?.serialNumber === (fix.serialReference || '').trim();
  const candidate = currentLookup ? lookup?.previousYearCandidate : null;
  const checked = Boolean(fix.previousYearEntryId);
  const validReferences = /^[1-9]\d*$/.test(String(fix.jobCardNo || '').trim()) && /^[1-9]\d*$/.test(String(fix.serialReference || '').trim());
  const loading = currentLookup && lookup?.loading;
  return <div className="dispatch-previous-year-job" aria-label="Previous-year job">
    <label className="dispatch-quantity-confirm"><input type="checkbox" checked={checked} disabled={busy || (!candidate && !checked)}
      onChange={event => setFix(current => ({ ...current, previousYearEntryId: event.target.checked ? Number(candidate.id) : null, orderId: '' }))} />
      <span>Confirm previous-year job{candidate?.fiscalYear ? ` (${candidate.fiscalYear})` : ''}</span></label>
    {candidate || checked ? <p>{candidate ? `JC ${candidate.jobNo} / S.No ${candidate.serialNumber} · ${candidate.itemName} · ${candidate.partyName}. ` : ''}
      I checked that this dispatch belongs to this previous-year ERP item. Save &amp; check will verify and submit it using the challan date.</p>
      : <p role="status">{!validReferences ? 'Enter the JC and S.No to check for a previous-year job.'
        : loading ? 'Checking ERP for a matching previous-year job…'
        : currentLookup && lookup?.error ? `Could not check the previous-year job: ${lookup.error}`
        : currentLookup && lookup?.status ? 'No verified previous-year item found for this JC/S.No. Check the references and product, then retry.'
        : 'Check ERP to find the matching previous-year job. Confirmation becomes available after the item is verified.'}</p>}
    {onCheck && <button type="button" className="btn secondary compact-btn" onClick={onCheck} disabled={busy || loading || !validReferences}>
      {loading ? 'Checking ERP…' : 'Check previous-year job'}
    </button>}
    {row?.overrides?.previousYearJob && checked && <small>Previous-year job confirmation is saved in this entry’s review history.</small>}
  </div>;
}
