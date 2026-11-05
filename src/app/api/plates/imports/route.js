import { scheduleMongoRead } from '@/lib/mongo-work.mjs';
import { database } from '@/lib/mongodb';
import { requireErpSession } from '@/lib/erp';
import { listDrivePdfs, downloadDrivePdf } from '@/lib/drive';
import { publicPlateImport } from '@/lib/plate-processing';
import { importPlateRegister } from '@/lib/plate-import';
import { plateAutomationState } from '@/lib/plate-automation.mjs';
import { plateWritesEnabled } from '@/lib/plate-save';
import { MAX_PDF_BYTES } from '@/lib/config';
import { errorResponse } from '@/lib/http';
import { z } from 'zod';
import { plateListProjection } from '@/lib/plate-list.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;
export async function GET(request) {
  try {
    await requireErpSession();
    const db = await database({ ensureIndexes: false, interactive: true });
    const collection = db.collection('plate_imports');
    const summary = request && new URL(request.url).searchParams.get('summary') === '1';
    const projection = summary ? plateListProjection : { candidates: 0 };
    // Keep saved history from crowding pending work out of the latest records.
    const [pending, saved, automation] = await Promise.all([
      () => collection.find({ $nor: [{ status: 'approved', erpStatus: 'saved' }] }, { projection, batchSize: 100 }).sort({ createdAt: -1 }).limit(100).toArray(),
      () => collection.find({ $or: [{ status: 'approved', erpStatus: 'saved' }, { 'erpResults.status': { $in: ['saved', 'skipped'] } }] }, { projection, batchSize: 100 }).sort({ erpUpdatedAt: -1, createdAt: -1 }).limit(100).toArray(),
      () => plateAutomationState(db),
    ].map(work => scheduleMongoRead(work, { priority: 'interactive', signal: request?.signal })));
    const records = [...new Map([...pending, ...saved].map(record => [String(record._id), record])).values()];
    return Response.json({ imports: records.map(record => ({ ...publicPlateImport(record), ...(summary ? { summary: true } : {}) })), erpIntegrationReady: true, plateWritesEnabled: plateWritesEnabled(), automation });
  } catch (error) { return errorResponse(error, 400); }
}
export async function POST(request) {
  try {
    const session = await requireErpSession();
    let buffer, name, driveFileId = null, modifiedTime = null;
    if ((request.headers.get('content-type') || '').includes('multipart/form-data')) {
      if (Number(request.headers.get('content-length')) > MAX_PDF_BYTES + 65536) throw new Error('Upload exceeds the 15 MB limit.');
      const form = await request.formData(), file = form.get('file');
      if (!file || typeof file.arrayBuffer !== 'function' || !file.size || file.size > MAX_PDF_BYTES) throw new Error('Choose a non-empty register under 15 MB.');
      name = file.name.slice(0, 200); buffer = Buffer.from(await file.arrayBuffer());
    } else {
      const { action, link } = z.object({ action: z.enum(['scan', 'import']), link: z.string().min(1).max(2000) }).parse(await request.json());
      const files = await listDrivePdfs(link, { plates: true });
      if (action === 'scan') return Response.json({ files });
      if (files.length !== 1) throw new Error('Select one file from the scanned folder.');
      const file = files[0];
      if (Number(file.size) > MAX_PDF_BYTES) throw new Error('Register exceeds the 15 MB limit.');
      buffer = await downloadDrivePdf(file.id, { plates: true });
      name = file.name; driveFileId = file.id; modifiedTime = file.modifiedTime;
    }
    const { record, duplicate } = await importPlateRegister(await database(), { buffer, name, driveFileId, modifiedTime, actor: session.user });
    return Response.json({ import: publicPlateImport(record), duplicate });
  } catch (error) { return errorResponse(error, 400); }
}
