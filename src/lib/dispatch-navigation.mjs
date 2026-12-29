export const dispatchViewPaths = {
  daily: '/dispatch/daily-dashboard', entries: '/dispatch/entries',
  'monthly-summary': '/dispatch/monthly-summary',
  'automatic-posted': '/dispatch/automatically-posted',
  gaps: '/dispatch/sequential-gaps', runs: '/dispatch/run-history', activity: '/dispatch/entry-log',
  setup: '/dispatch/connections', 'fetch-history': '/dispatch/fetch-history', 'mcp-connectors': '/dispatch/mcp-connectors',
};
export function dispatchViewForPath(pathname) {
  if (['/dispatch/review-queue', '/dispatch/missing-job', '/dispatch/missing-entries'].includes(pathname?.replace(/\/$/, ''))) return 'entries';
  return Object.keys(dispatchViewPaths).find(view => dispatchViewPaths[view] === pathname?.replace(/\/$/, '')) || 'daily';
}

export function dispatchStatusUrl(view, { page = 1, search = '' } = {}) {
  if (view === 'runs') return '/api/dispatch/bridge/status?view=runs';
  if (view === 'activity') return `/api/dispatch/bridge/status?${new URLSearchParams({ view: 'activity', page: String(page), search })}`;
  return '/api/dispatch/bridge/status?summary=1';
}
