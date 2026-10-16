import { jsonOnlySource } from './production-view.mjs';
import { canRetryExtraction } from './extraction-policy.js';
import { queuedExtractionFiles, automaticExtractionEligible } from './auto-extraction.mjs';

export function extractionStatus(files, { activeFile = null, error = '', configured = {} } = {}) {
  const active = files.find(file => file.status === 'EXTRACTING') || activeFile;
  const waiting = queuedExtractionFiles(files).filter(file => file.id !== active?.id).length;
  const attention = files.filter(file => ['PARTIAL', 'FAILED'].includes(file.status)).map(file => {
    const jsonOnly = jsonOnlySource(file);
    const automatic = automaticExtractionEligible(file);
    const retry = !jsonOnly && canRetryExtraction(file);
    return { id: file.id, name: file.name || 'Unnamed document', status: file.status,
      completedPages: Array.isArray(file.completedPages) ? file.completedPages.length : null, totalPages: file.totalPages || null,
      rows: Number(file.entryCount || 0), error: file.error || '',
      action: jsonOnly ? 'Supplied JSON only: verify source coverage in Documents; automatic OCR is disabled.'
        : automatic ? 'Automatic recovery is ready; existing rows are preserved.'
        : retry ? 'Resume unfinished pages in Documents; existing rows are preserved.'
        : 'Retry limit reached: use Resume remaining pages · reset retries in Documents; saved pages are preserved.',
    };
  });
  const creditError = [error, ...attention.map(file => file.error)].some(message => /credit balance.*too low|insufficient.{0,30}(?:credit|quota)|exceeded.{0,30}quota/i.test(message));
  return { visible: Boolean(active || waiting || attention.length || error), running: Boolean(active), waiting,
    notice: creditError ? 'Some documents failed due to insufficient AI credits. Check your provider balance before resuming them.' : '',
    extracted: files.filter(file => file.status === 'EXTRACTED').length, attention,
    title: active ? 'Extraction in progress' : attention.length ? 'Document extraction needs attention' : error ? 'Extraction request needs attention' : 'Automatic extraction queue',
    detail: (active ? `${active.name || 'Unnamed document'}${active.totalPages ? ` · ${active.completedPages?.length || 0}/${active.totalPages} pages saved` : ''}` : '') || error || (attention.length ? `${attention.length} document${attention.length === 1 ? ' needs' : 's need'} attention. Existing rows are preserved.`
      : configured.openai && (configured.driveAuth || configured.googleConnected) ? 'Waiting to start automatically' : 'Connect AI and Google Drive to start'),
  };
}
