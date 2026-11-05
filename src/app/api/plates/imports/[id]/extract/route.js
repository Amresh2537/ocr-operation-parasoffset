import { backgroundOperation } from '@/lib/background-operation';
import { database } from '@/lib/mongodb';
import { requireErpSession } from '@/lib/erp';
import { plateId, publicPlateImport } from '@/lib/plate-processing';
import { extractPlateImport } from '@/lib/plate-import';
import { errorResponse } from '@/lib/http';
export const runtime = 'nodejs';
export const maxDuration = 300;
export async function POST(request, { params }) {
  try {
    await requireErpSession();
    const { id } = await params;
    const deferred = await backgroundOperation(request, async () => {
      const saved = await extractPlateImport(await database(), plateId(id), { retry: true });
      return saved ? Response.json({ import: publicPlateImport(saved) })
        : Response.json({ error: 'Register is already extracted, approved or being extracted. Refresh its status.' }, { status: 409 });
    });
    if (deferred) return deferred;
    const saved = await extractPlateImport(await database(), plateId(id), { retry: true });
    if (!saved) return Response.json({ error: 'Register is already extracted, approved or being extracted. Refresh its status.' }, { status: 409 });
    return Response.json({ import: publicPlateImport(saved) });
  } catch (error) { return errorResponse(error, 400); }
}
