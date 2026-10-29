// IDs remain in audit fields. Only explicit human names/usernames reach display.
export function safeUserName(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  if (!name || name.length > 200 || /[\x00-\x1f]/.test(name)
    || /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(name)
    || /^(?:\d+|[0-9a-f]{24}|unverified|unknown user(?: \(unverified\))?)$/i.test(name)) return null;
  return name;
}
export function erpUserName(user) {
  return ['displayName', 'username', 'userName', 'fullName', 'name'].map(key => safeUserName(user?.[key])).find(Boolean) || null;
}
export function savedUserName(entry) {
  return safeUserName(entry.savedByDisplayName) || safeUserName(entry.savedByName) || safeUserName(entry.savedByUsername) || safeUserName(entry.savedBy);
}
export function savedUserLabel(entry) {
  return savedUserName(entry) || 'Unknown user (unverified)';
}
export async function userNameForAudit(db, user) {
  const supplied = erpUserName(user);
  if (supplied) return supplied;
  try { return safeUserName((await db.collection('erp_user_display_names').findOne({ _id: String(user.userId) }))?.displayName); }
  catch { return null; }
}
function completionName(entry, completion) {
  if (!completion || String(completion.id) !== String(entry.completionId)) return null;
  const creator = completion.createdByUser || (typeof completion.createdBy === 'object' ? completion.createdBy : null);
  const createdById = typeof completion.createdBy === 'string' && /^(?:[0-9a-f]{8}-[0-9a-f-]{27}|[0-9a-f]{24}|\d+)$/i.test(completion.createdBy) ? completion.createdBy : null;
  const creatorId = creator?.userId || creator?.id || completion.createdByUserId || completion.userId || createdById;
  if (creatorId && entry.savedBy && String(creatorId) !== String(entry.savedBy)) return null;
  return safeUserName(completion.createdByName) || safeUserName(completion.createdByUsername) || safeUserName(completion.createdBy) || erpUserName(creator) || safeUserName(completion.userName) || safeUserName(completion.username);
}

// Read-only enrichment, including historical trial snapshots. Never overwrite
// audit IDs, guess from the current viewer, or attribute a different verifier.
export async function resolveSavedUserRows(rows, { db, sessionUser, readOperation } = {}) {
  const all = rows.flatMap(row => [row, ...(row.trialSaveHistory || [])]);
  const names = new Map();
  for (const row of all) {
    const name = savedUserName(row);
    if (row.savedBy && name) names.set(String(row.savedBy), name);
  }
  const currentName = erpUserName(sessionUser);
  if (sessionUser?.userId && currentName) names.set(String(sessionUser.userId), currentName);
  const unresolvedIds = [...new Set(all.filter(row => row.savedBy && !names.has(String(row.savedBy))).map(row => String(row.savedBy)))];
  if (db && unresolvedIds.length) {
    try {
      const [profiles, attempts] = await Promise.all([
        db.collection('erp_user_display_names').find({ _id: { $in: unresolvedIds } }).toArray(),
        db.collection('production_save_attempts').find({ actor: { $in: unresolvedIds }, actorDisplayName: { $exists: true } },
          { projection: { actor: 1, actorDisplayName: 1 } }).toArray(),
      ]);
      for (const record of attempts) { const name = safeUserName(record.actorDisplayName); if (name) names.set(String(record.actor), name); }
      for (const profile of profiles) { const name = safeUserName(profile.displayName); if (name) names.set(String(profile._id), name); }
    } catch { /* Optional historical evidence may be unavailable. */ }
  }
  const operationReads = new Map();
  async function resolve(row) {
    let name = savedUserName(row) || names.get(String(row.savedBy));
    if (!name && row.completionId && row.selectedOperationId && row.status === 'SAVED' && readOperation) {
      const key = Number(row.selectedOperationId);
      if (!operationReads.has(key)) operationReads.set(key, Promise.resolve().then(() => readOperation(`/api/schedule/operations/${key}`)).catch(() => null));
      const result = await operationReads.get(key);
      if (result?.code === 200 && Array.isArray(result.body?.completions)) {
        const completions = result.body.completions.filter(item => String(item.id) === String(row.completionId)
          && (item.operationId == null || Number(item.operationId) === key)
          && (item.jobCardNumber == null || Number(item.jobCardNumber) === Number(row.jobCardNumber)));
        if (completions.length === 1) name = completionName(row, completions[0]);
      }
    }
    return { ...row, savedByDisplayName: name || null, savedByNameStatus: name ? 'resolved' : 'unverified' };
  }
  return Promise.all(rows.map(async row => ({ ...await resolve(row), ...(row.trialSaveHistory ? { trialSaveHistory: await Promise.all(row.trialSaveHistory.map(resolve)) } : {}) })));
}
