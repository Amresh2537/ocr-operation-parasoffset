'use client';

import { useEffect, useState } from 'react';

export default function LearnedRules({ active }) {
  const [ruleType, setRuleType] = useState('all');
  const typeLabels = { party_alias: 'Party alias', machine_alias: 'Machine alias', operation_alias: 'Operation alias', job_name_to_jobcard: 'Job name to JC' };
  const [rules, setRules] = useState([]);
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!active) return;
    let mounted = true;
    fetch('/api/learned-rules', { cache: 'no-store' }).then(async response => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Rules could not be loaded.');
      if (mounted) setRules(body.rules);
    }).catch(error => { if (mounted) setMessage(error.message); });
    return () => { mounted = false; };
  }, [active]);
  async function change(rule, action) {
    let erp_target;
    if (action === 'edit') {
      erp_target = window.prompt('ERP target', rule.erp_target);
      if (!erp_target?.trim()) return;
    }
    if (action === 'delete' && !window.confirm(`Delete rule for “${rule.pdf_text}”?`)) return;
    setLoading(true);
    try {
      const response = await fetch('/api/learned-rules', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: rule.id, action, erp_target }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Rule update failed.');
      const updated = await fetch('/api/learned-rules', { cache: 'no-store' });
      const result = await updated.json();
      if (!updated.ok) throw new Error(result.error || 'Rule refresh failed.');
      setRules(result.rules);
      setMessage('Rule updated.');
    } catch (error) { setMessage(error.message); }
    finally { setLoading(false); }
  }
  return <section className="card learned-rules"><div className="card-head"><div><h2>Learned rules</h2><p>1 confirmation: suggested · 3 confirmations: trusted. Har rule group aur party ke andar hi apply hota hai.</p></div></div><div className="report-body"><label>Alias type<select className="input" value={ruleType} onChange={event => setRuleType(event.target.value)}><option value="all">All aliases</option>{Object.entries(typeLabels).map(([type, label]) => <option key={type} value={type}>{label}</option>)}</select></label>{message ? <p role="status">{message}</p> : null}<div className="report-table-scroll"><table className="report-table"><thead><tr>{['Type', 'Group / party', 'PDF text', 'ERP target', 'Confirmed', 'Status', 'Last confirmed', 'Source file', 'Actions'].map(value => <th key={value}>{value}</th>)}</tr></thead><tbody>{rules.filter(rule => ruleType === 'all' || rule.type === ruleType).map(rule => <tr key={rule.id}><td>{typeLabels[rule.type] || rule.type}</td><td>{rule.group}<br />{rule.party}</td><td>{rule.pdf_text}</td><td>{rule.erp_target}</td><td>{rule.confirmationCount}</td><td>{rule.active ? rule.status : 'disabled'}</td><td>{rule.lastConfirmedBy || '—'}<br />{rule.lastConfirmedAt ? new Date(rule.lastConfirmedAt).toLocaleString('en-IN') : '—'}</td><td>{rule.sourceFile || '—'}</td><td><div className="rule-actions"><button disabled={loading} onClick={() => change(rule, 'edit')}>Edit</button><button disabled={loading} onClick={() => change(rule, rule.active ? 'disable' : 'enable')}>{rule.active ? 'Disable' : 'Enable'}</button><button disabled={loading} onClick={() => change(rule, 'delete')}>Delete</button></div></td></tr>)}</tbody></table>{!rules.length ? <p className="report-empty">No learned rules yet.</p> : null}</div></div></section>;
}
