import { z } from 'zod';
import { canonicalIndianPhone } from './phone.mjs';
import { WORKSPACE_MODES, effectiveWorkspaceAccess, bootstrapAdministrator } from './workspace-access-rules.mjs';

export const accessChangeSchema = z.object({
  phone: z.string().max(40).transform(canonicalIndianPhone).refine(Boolean, 'Enter a valid Indian mobile number.'),
  enabled: z.boolean(), admin: z.boolean(), modes: z.array(z.enum(WORKSPACE_MODES)).max(3),
  version: z.number().int().min(0),
}).strict();

export async function erpAccessUsers() {
  const key = process.env.ERP_AUTH_SERVICE_KEY;
  if (!key) throw new Error('ERP connection is not configured.');
  const base = (process.env.ERP_BASE_URL || 'https://parasfms.replit.app').replace(/\/$/, '');
  let response;
  try { response = await fetch(`${base}/api/users`, { headers: { Accept: 'application/json', 'x-service-key': key }, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(20000) }); }
  catch { throw new Error('ERP users could not be loaded. Please try again.'); }
  if (!response.ok) throw new Error(`ERP users could not be loaded (HTTP ${response.status}).`);
  const body = await response.json();
  const users = Array.isArray(body) ? body : body?.users ?? body?.data;
  if (!Array.isArray(users)) throw new Error('ERP returned an unexpected user list.');
  return users.map(user => ({ userId: String(user.id || user.userId || ''), phone: canonicalIndianPhone(user.phone), name: String(user.name || '').slice(0, 200), role: String(user.role || 'user'), erpActive: user.isActive === true })).filter(user => user.userId && user.phone);
}

export function accessUserView(user, record, env = process.env) {
  const access = effectiveWorkspaceAccess(user, record, env);
  return { ...user, ...access, version: record?.version || 0, updatedAt: record?.updatedAt || null, updatedBy: record?.updatedBy?.displayName || record?.updatedBy?.phone || '', history: (record?.history || []).slice(-10).reverse() };
}

export async function saveUserAccess({ db, actor, input, users, env = process.env }) {
  const user = users.find(user => user.phone === input.phone);
  if (!user) throw Object.assign(new Error('This number is not registered in ERP. Add the ERP user first.'), { status: 400 });
  if (bootstrapAdministrator(user, env) && (!input.enabled || !input.admin)) throw Object.assign(new Error('The primary administrator cannot be disabled or demoted here.'), { status: 403 });
  const collection = db.collection('workspace_access');
  const previous = await collection.findOne({ _id: input.phone });
  if ((previous?.version || 0) !== input.version) throw Object.assign(new Error('Access changed in another session. Refresh and review the latest settings.'), { status: 409 });
  const now = new Date(), modes = [...new Set(input.modes)];
  const updatedBy = { userId: String(actor.userId), phone: actor.phone, displayName: actor.displayName || '' };
  const fields = { enabled: input.enabled, admin: input.admin, modes, name: user.name, erpUserId: user.userId, updatedAt: now, updatedBy };
  const event = { at: now, actor: updatedBy, before: { enabled: previous?.enabled || false, admin: previous?.admin || false, modes: previous?.modes || [] }, after: { enabled: input.enabled, admin: input.admin, modes } };
  let saved;
  if (!previous) {
    saved = { _id: input.phone, ...fields, version: 1, history: [event] };
    try { await collection.insertOne(saved); }
    catch (error) { if (error.code === 11000) throw Object.assign(new Error('Access changed in another session. Refresh and try again.'), { status: 409 }); throw error; }
  } else {
    saved = await collection.findOneAndUpdate({ _id: input.phone, version: input.version }, { $set: fields, $inc: { version: 1 }, $push: { history: { $each: [event], $slice: -50 } } }, { returnDocument: 'after' });
    if (!saved) throw Object.assign(new Error('Access changed in another session. Refresh and try again.'), { status: 409 });
  }
  return accessUserView(user, saved, env);
}
