import { createElement as h } from 'react';
export default function WorkflowFeedback({ activity, queueLoading, progress, blocking = Boolean(activity) }) {
  if (!activity && !queueLoading) return null;
  const label = progress ? `Saving approved rows: ${progress.completed}/${progress.total} checked…` : activity || 'Loading queue…';
  if (!blocking && !queueLoading) return h('div', { className: 'workflow-inline', role: 'status', 'aria-live': 'polite' },
    h('span', { className: 'workflow-inline-spinner', 'aria-hidden': true }),
    h('span', null, label),
  );
  return h('div', { className: 'workflow-feedback', role: 'status', 'aria-live': 'polite', 'aria-busy': true },
    h('div', { className: 'workflow-loading-card' },
      h('div', { className: 'workflow-loader-art', 'aria-hidden': true },
        h('span', { className: 'workflow-spinner' }),
        h('span', { className: 'workflow-orbit' }),
        h('svg', { viewBox: '0 0 32 32', fill: 'none', className: 'workflow-document' },
          h('path', { d: 'M9 4h10l5 5v19H9V4Z', stroke: 'currentColor', strokeWidth: 1.8, strokeLinejoin: 'round' }),
          h('path', { d: 'M19 4v6h5M13 15h7M13 19h7M13 23h4', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' }),
        ),
      ),
      h('span', { className: 'workflow-loading-eyebrow' }, 'PDF WORKSPACE'),
      h('p', { className: 'workflow-loading-label' }, label),
      progress ? h('progress', { value: progress.completed, max: progress.total, 'aria-label': 'Bulk save progress' }) : null,
      queueLoading ? h('div', { className: 'queue-skeleton', 'aria-hidden': true }, ...Array.from({ length: 3 }, (_, key) => h('div', { key, className: 'skeleton-row' }))) : null,
    ),
  );
}
