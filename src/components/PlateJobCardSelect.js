'use client';

import { useEffect, useRef, useState } from 'react';
import ErpJobCardSelect from '@/components/ErpJobCardSelect';

export default function PlateJobCardSelect({ id, value, candidates, onSelect }) {
  const [query, setQuery] = useState('');
  const [cards, setCards] = useState([]);
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState('');
  const sequence = useRef(0);
  const opened = useRef(false);
  useEffect(() => () => { sequence.current++; }, []);

  async function read(params) {
    const response = await fetch(`/api/plates/job-cards?${params}`, { cache: 'no-store' });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'ERP Job Card lookup failed.');
    return body;
  }
  async function search(text = '') {
    const ticket = ++sequence.current;
    setLoading(true); setFeedback('');
    try {
      const body = await read(new URLSearchParams({ search: text }));
      if (ticket !== sequence.current) return;
      setCards(body.cards);
      setFeedback(body.cards.length ? `${body.total} ERP Job Cards found.${body.total > body.cards.length ? ' Type a job number or name to narrow the list.' : ''}` : 'No ERP Job Cards found. Try another job number or name.');
    } catch (error) { if (ticket === sequence.current) setFeedback(error.message); }
    finally { if (ticket === sequence.current) setLoading(false); }
  }
  async function choose(key) {
    const ticket = ++sequence.current;
    setLoading(true); setFeedback('Loading ERP items…');
    try {
      const body = await read(new URLSearchParams({ cardKey: key }));
      if (ticket !== sequence.current) return;
      onSelect(body.card);
      setFeedback(body.card.items.length ? 'Job Card selected. Choose its ERP item below.' : 'This Job Card has no ERP items. Choose another card or check ERP.');
    } catch (error) { if (ticket === sequence.current) setFeedback(error.message); }
    finally { if (ticket === sequence.current) setLoading(false); }
  }
  const options = [...new Map([...cards, ...candidates].map(card => [card.cardKey, card])).values()];
  return <div>
    <ErpJobCardSelect id={id} value={value || ''} query={query} loading={loading} searchEnabled
      onOpen={() => { if (!opened.current) { opened.current = true; void search(); } }}
      onQueryChange={text => { sequence.current++; setLoading(false); setQuery(text); }}
      onSearch={search} onChange={event => { void choose(event.target.value); }}>
      <option value="">Select ERP Job Card</option>
      {options.map(card => <option key={card.cardKey} value={card.cardKey} data-search-text={[card.jobNumber, ...(card.references || [])].join(' ')}>
        {`JC ${card.jobCardNumber} · Job ${card.jobNumber || '—'} · ${card.financialYear} · ${card.clientName || ''} · ${card.jobName}${card.closed ? ' · CLOSED' : ''}`}
      </option>)}
    </ErpJobCardSelect>
    {feedback ? <p className="help" role="status">{feedback}</p> : null}
  </div>;
}
