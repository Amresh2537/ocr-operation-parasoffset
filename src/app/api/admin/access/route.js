import { erpSession, isErpAdminSession } from '@/lib/erp';
import { database } from '@/lib/mongodb';
import { accessChangeSchema, erpAccessUsers, accessUserView, saveUserAccess } from '@/lib/access-administration.mjs';
import { errorResponse } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
async function adminSession() {
  const session = await erpSession();
  if (!session) throw Object.assign(new Error('Paras ERP login required.'), { status: 401 });
  if (!await isErpAdminSession(session)) throw Object.assign(new Error('Administrator access required.'), { status: 403 });
  return session;
}
export async function GET() {
  try {
    const session = await adminSession();
    const [users, db] = await Promise.all([erpAccessUsers(), database()]);
    const grants = await db.collection('workspace_access').find({}).toArray();
    const records = new Map(grants.map(record => [record._id, record]));
    return Response.json({ users: users.map(user => accessUserView(user, records.get(user.phone))), currentPhone: session.user.phone, dispatchEnabled: process.env.DISPATCH_ENABLED === 'true' }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error, 503); }
}
export async function PUT(request) {
  try {
    const session = await adminSession();
    const parsed = accessChangeSchema.safeParse(await request.json());
    if (!parsed.success) return Response.json({ error: 'Enter a valid phone number and workspace access settings.' }, { status: 400 });
    const [users, db] = await Promise.all([erpAccessUsers(), database()]);
    const user = await saveUserAccess({ db, actor: session.user, input: parsed.data, users });
    return Response.json({ user, message: 'Access updated. The new permissions apply immediately.' });
  } catch (error) { return errorResponse(error, 400); }
}
