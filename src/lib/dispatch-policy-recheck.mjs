import { randomUUID } from 'node:crypto';

// Invalidate only unattempted work. Rechecking never grants posting permission.
export async function requestDispatchPolicyRecheck(db, { companyKey, partyName }) {
  await db.collection('dispatch_lines').updateMany({
    ...(companyKey === '*' ? {} : { companyKey }),
    ...(partyName ? { partyName } : {}),
    sourcePresent: true,
    processingState: { $in: ['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR'] },
    $and: [
      { $or: [{ attemptId: { $exists: false } }, { attemptId: null }] },
      { $or: [{ erpTransactionId: { $exists: false } }, { erpTransactionId: null }] },
    ],
  }, { $set: { policyRecheckToken: randomUUID() }, $unset: { evaluatedAt: '' } });
}
