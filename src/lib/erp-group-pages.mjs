import { ObjectId } from 'mongodb';
import { completedSummary, completionProjection, needsWork } from './completed-work.mjs';
import { reconcileCompletedWork } from './reconcile-completed-work.mjs';
import { erpGroupList, groupListProjection } from './erp-groups.mjs';
import { productionDuplicateKey } from './production-duplicate.mjs';
import { loadWorkspaceEntries } from './workspace-entries.mjs';

const excluded = ['REJECTED', 'CANCELLED', 'IGNORED', 'SUPERSEDED'];
const stamp = value => new Date(value || 0).getTime() || 0;
const position = file => ({ id: String(file._id), created: stamp(file.createdAt), modified: stamp(file.modifiedTime) });
const compare = (left, right) => right.created - left.created || right.modified - left.modified || right.id.localeCompare(left.id);
const idsFor = files => files.flatMap(file => ObjectId.isValid(file._id) ? [file._id, String(file._id), new ObjectId(String(file._id))] : [file._id, String(file._id)]);
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');

function decode(cursor) {
  if (!cursor) return null;
  try {
    if (cursor.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw new Error();
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    if (value.v !== 1 || !['files', 'orphans'].includes(value.phase)) throw new Error();
    if (value.phase === 'files' && (!value.after || typeof value.after.id !== 'string' || value.after.id.length > 300
      || !Number.isFinite(value.after.created) || !Number.isFinite(value.after.modified))) throw new Error();
    return value;
  } catch { throw Object.assign(new Error('Invalid group-list cursor. Refresh the list.'), { status: 400 }); }
}

// Each page contains complete PDFs, so no group is split or counted partially.
// The first read only loads the newest PDF; older PDFs follow in batches of 3.
export async function loadGroupListPage(db, cursor, { signal } = {}) {
  const token = decode(cursor);
  const files = await db.collection('files').find({}, { projection: { _id: 1, createdAt: 1, modifiedTime: 1 }, signal }).toArray();
  files.sort((a, b) => compare(position(a), position(b)));
  const orphanPage = token?.phase === 'orphans' || !files.length;
  const remaining = orphanPage ? [] : files.filter(file => !token || compare(position(file), token.after) > 0);
  const selected = remaining.slice(0, token ? 3 : 1);
  const filter = { status: { $nin: excluded }, fileId: orphanPage ? { $nin: idsFor(files) } : { $in: idsFor(selected) } };
  const local = await loadWorkspaceEntries(db.collection('entries'), groupListProjection, { filter, concurrency: 3, priority: 'interactive', signal });
  const pairs = new Map(local.filter(row => needsWork(row) && productionDuplicateKey(row)).map(row => {
    const pair = { jobCardNumber: Number(row.jobCardNumber), selectedOperationId: Number(row.selectedOperationId || row.operationId) };
    return [JSON.stringify(pair), pair];
  }));
  const historyQueries = [...pairs.values()].map(pair => ({
    jobCardNumber: { $in: [pair.jobCardNumber, String(pair.jobCardNumber)] },
    $or: [
      { selectedOperationId: { $in: [pair.selectedOperationId, String(pair.selectedOperationId)] } },
      { $and: [
        { $or: [{ selectedOperationId: { $exists: false } }, { selectedOperationId: { $in: [null, '', 0] } }] },
        { operationId: { $in: [pair.selectedOperationId, String(pair.selectedOperationId)] } },
      ] },
    ],
  }));
  // Saved evidence remains global: a completion from another PDF must still
  // suppress a duplicate in this page. No ERP/network lookups are triggered.
  const known = pairs.size ? await db.collection('entries').find({ status: { $in: ['SAVED', 'ALREADY_SAVED'] }, $or: historyQueries }, { projection: completionProjection, signal }).toArray() : [];
  const entries = await reconcileCompletedWork(db, local, known);
  let nextCursor = null;
  if (!orphanPage) nextCursor = remaining.length > selected.length
    ? encode({ v: 1, phase: 'files', after: position(selected[selected.length - 1]) })
    : encode({ v: 1, phase: 'orphans' });
  return { groups: erpGroupList(entries, files).filter(group => group.pending > 0), completed: completedSummary(entries), nextCursor,
    loadedFileIds: selected.map(file => String(file._id)) };
}
