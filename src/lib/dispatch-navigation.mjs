export const dispatchViewPaths = {
  daily: '/dispatch/daily-dashboard', entries: '/dispatch/entries', review: '/dispatch/review-queue',
  gaps: '/dispatch/sequential-gaps', runs: '/dispatch/run-history', activity: '/dispatch/entry-log',
  setup: '/dispatch/connections', 'fetch-history': '/dispatch/fetch-history',
};
export function dispatchViewForPath(pathname) {
  return Object.keys(dispatchViewPaths).find(view => dispatchViewPaths[view] === pathname?.replace(/\/$/, '')) || 'daily';
}

export function dispatchStatusUrl(view, { page = 1, search = '' } = {}) {
  if (view === 'runs') return '/api/dispatch/bridge/status?view=runs';
  if (view === 'activity') return `/api/dispatch/bridge/status?${new URLSearchParams({ view: 'activity', page: String(page), search })}`;
  return '/api/dispatch/bridge/status?summary=1';
}
