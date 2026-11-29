export const receivedAutomationId = 'received-automation';

export async function receivedAutomationPolicy(db, options = {}) {
  return db.collection('dispatch_settings').findOne({ _id: receivedAutomationId }, options);
}

// This is separate administrator authorization to push stored source records.
// It never changes the bridge's report-only setting or a row's source ownership.
export async function receivedAutomationAllowed(db, run) {
  const policy = await receivedAutomationPolicy(db);
  return Boolean(policy?.enabled && policy.generation === run.actor?.generation
    && policy.companyKey && policy.companyKey === companyKey(process.env.TALLY_COMPANY_NAME)
    && policy.companyKey === run.actor?.companyKey);
}
import { companyKey } from './dispatch-bridge';

