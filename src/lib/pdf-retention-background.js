import "server-only";
import { after } from 'next/server';
import { compactPendingPdfs, compactVerifiedPdfSafely } from './pdf-retention';

const scheduled = new Set();

export function schedulePdfRetention(db, fileId) {
  const key = `${db.databaseName || 'pdf'}:${fileId || 'pending'}`;
  if (scheduled.has(key)) return;
  scheduled.add(key);
  try {
    after(async () => {
      try { if (fileId) await compactVerifiedPdfSafely(db, fileId); else await compactPendingPdfs(db); }
      catch (error) { console.error(JSON.stringify({ event: 'pdf_retention_deferred', name: error.name })); }
      finally { scheduled.delete(key); }
    });
  } catch { scheduled.delete(key); /* A later authenticated PDF workspace request retries maintenance. */ }
}
