export async function ensureLiveSaveIndex(entries) {
  // Install shift protection before removing date-only protection; legacy rows are checked in application code.
  await entries.createIndex({ jobCardNumber: 1, selectedOperationId: 1, quantity: 1, workDate: 1, shift: 1 }, {
    name: 'live_date_shift_submission_unique', unique: true,
    partialFilterExpression: { workDate: { $type: 'string' }, shift: { $in: ['Day', 'Night'] }, status: { $in: ['SENDING', 'VERIFICATION_REQUIRED', 'SAVED', 'ERP_REJECTED'] } },
  });
  const indexes = await entries.listIndexes().toArray();
  for (const legacy of indexes.filter(index => ['submissionKey_1', 'live_submissionKey_unique', 'live_date_submission_unique'].includes(index.name))) {
    if (legacy.name === 'live_date_submission_unique' || (legacy.unique && Object.keys(legacy.key).length === 1 && legacy.key.submissionKey === 1)) {
      try { await entries.dropIndex(legacy.name); }
      catch (error) { if (error.code !== 27) throw error; }
    }
  }
}
