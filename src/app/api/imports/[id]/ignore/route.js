import { ObjectId } from 'mongodb';
import { randomUUID } from 'node:crypto';
import { acquireExtractionLock, releaseExtractionLock } from '@/lib/auto-extraction.mjs';
import { database } from '@/lib/mongodb';
import { requireErpSession } from '@/lib/erp';
import { downloadDrivePdf } from '@/lib/drive';
import { pdfContentHash } from '@/lib/duplicate-detection';
import { ignoreDocument } from '@/lib/ignore-document.mjs';
import { errorResponse } from '@/lib/http';

export const runtime = 'nodejs';

export async function POST(_request, { params }) {
  let db, locked = false;
  const owner = randomUUID();
  try {
    const session = await requireErpSession();
    const { id } = await params;
    if (!ObjectId.isValid(id)) throw new Error('Invalid document.');
    db = await database();
    const fileId = new ObjectId(id);
    const file = await db.collection('files').findOne({ _id: fileId });
    if (!file) return Response.json({ error: 'Document not found.' }, { status: 404 });
    if (file.status === 'IGNORED') return Response.json({ status: 'IGNORED', message: 'Document already ignored.' });
    if (['EXTRACTING', 'DUPLICATE'].includes(file.status)) return Response.json({ error: 'Document is processing or already a duplicate.' }, { status: 409 });
    locked = await acquireExtractionLock(db, owner);
    if (!locked) return Response.json({ error: 'A PDF is processing. Wait for its current page to finish before ignoring this document.' }, { status: 409 });
    // Hash even PDFs that have never been extracted, so renamed/re-uploaded
    // copies are recognized without spending OCR tokens.
    const hash = file.contentHash || pdfContentHash(await downloadDrivePdf(file.driveFileId, { reuseVerified: true }));
    const result = await ignoreDocument(db, fileId, file, hash, session.user);
    return Response.json({ ...result, message: 'Document ignored and handled. Existing ERP saves are preserved; this PDF will not be processed again.' });
  } catch (error) { return errorResponse(error, error.status || 400); }
  finally { if (locked) await releaseExtractionLock(db, owner); }
}
