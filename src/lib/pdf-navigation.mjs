export const pdfViewPaths = {
  overview: '/pdf/overview', queue: '/pdf/documents', mapping: '/pdf/erp-mapping',
  'by-group': '/pdf/by-group',
  'save-report': '/pdf/save-report', 'learned-rules': '/pdf/learned-rules',
  connections: '/pdf/connections', skills: '/pdf/skills',
};
export function pdfViewForPath(pathname) {
  return Object.keys(pdfViewPaths).find(view => pdfViewPaths[view] === pathname?.replace(/\/$/, '')) || 'overview';
}
