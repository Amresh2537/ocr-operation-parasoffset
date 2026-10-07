export const LIVE_MODE_OFF = 'Live mode off - .env.local check karo';
export const liveModeEnabled = mode => String(mode || '').trim().toLowerCase() === 'live';
export function writeModeBadge(mode) {
  return liveModeEnabled(mode)
    ? { label: 'LIVE', description: 'ERP writes enabled' }
    : { label: 'LIVE OFF', description: LIVE_MODE_OFF };
}
