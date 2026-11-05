import "server-only";
import { randomUUID } from 'node:crypto';
import { after } from 'next/server';
import { database } from './mongodb';
import { requireErpSession } from './erp';
import { errorResponse } from './http';
import { requiredWorkspace } from './workspace-access-rules.mjs';

// Track slow, non-posting work independently of the browser connection.
// Polling only reads the result; it never replays the original operation.
export async function backgroundOperation(request, work) {
  if (request.headers.get('x-background-operation') !== '1') return null;
  const session = await requireErpSession();
  const owner = String(session.user.userId);
  const db = await database({ ensureIndexes: false });
  const jobs = db.collection('workspace_operations');
  const id = randomUUID();
  const now = new Date();
  const workspace = requiredWorkspace(new URL(request.url).pathname);
  await jobs.insertOne({ _id: id, owner, workspace, status: 'QUEUED', createdAt: now,
    deadline: new Date(now.getTime() + 330_000), expiresAt: new Date(now.getTime() + 7 * 86400_000) });
  try {
    after(async () => {
      try {
        const claim = await jobs.updateOne({ _id: id, status: 'QUEUED' }, { $set: { status: 'RUNNING', startedAt: new Date() } });
        if (!claim.modifiedCount) return;
        let response;
        try { response = await work(); }
        catch (error) { response = errorResponse(error); }
        const result = await response.json();
        await jobs.updateOne({ _id: id, status: 'RUNNING' }, { $set: {
          status: 'FINISHED', httpStatus: response.status, result, finishedAt: new Date(),
        } });
      } catch (error) {
        // A lost result must never cause the paid operation or ERP check to run
        // again. Source-specific claims/checkpoints remain authoritative.
        console.error(JSON.stringify({ event: 'background_operation_failed', name: error?.name || 'Error' }));
        await jobs.updateOne({ _id: id, status: { $in: ['QUEUED', 'RUNNING'] } }, { $set: {
          status: 'FINISHED', httpStatus: 409, finishedAt: new Date(),
          result: { error: 'Processing status could not be confirmed. Check the document or queue before starting it again.', reasonCode: 'operation_interrupted' },
        } }).catch(() => {});
      }
    });
  } catch (error) {
    await jobs.deleteOne({ _id: id, status: 'QUEUED' });
    throw error;
  }
  return Response.json({ operation: { id, statusUrl: `/api/operations/${id}` } }, {
    status: 202, headers: { 'Cache-Control': 'private, no-store' },
  });
}

export async function operationSnapshot(id, owner, access) {
  const db = await database({ ensureIndexes: false, interactive: true });
  const job = await db.collection('workspace_operations').findOne({ _id: id, owner: String(owner) });
  if (!job) return Response.json({ error: 'Operation not found.' }, { status: 404 });
  // Owner isolation alone is insufficient after a workspace grant is revoked.
  // Old receipts without a workspace are restricted to current administrators.
  if (!access?.enabled || (job.workspace ? !access.modes?.includes(job.workspace) : !access.admin)) {
    return Response.json({ error: 'You do not have access to this operation workspace.' }, { status: 403, headers: { 'Cache-Control': 'private, no-store' } });
  }
  if (job.status === 'FINISHED') return Response.json({ status: 'FINISHED', httpStatus: job.httpStatus, result: job.result }, { headers: { 'Cache-Control': 'private, no-store' } });
  if (new Date(job.deadline).getTime() < Date.now()) return Response.json({
    error: 'Processing status could not be confirmed. Check the document or queue before starting it again.', reasonCode: 'operation_interrupted',
  }, { status: 409, headers: { 'Cache-Control': 'private, no-store' } });
  return Response.json({ status: job.status }, { headers: { 'Cache-Control': 'private, no-store' } });
}
