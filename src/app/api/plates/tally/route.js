import { requireErpSession, erpRequest } from '@/lib/erp';
import { plateDate, tallyPlateDay } from '@/lib/plate-erp-rules.mjs';
import { errorResponse } from '@/lib/http';
export const runtime = 'nodejs';
export async function GET(request) {
  try {
    await requireErpSession();
    const date = plateDate(new URL(request.url).searchParams.get('date'));
    const response = await erpRequest('GET', '/api/plate-additions');
    if (response.code !== 200 || !Array.isArray(response.body)) throw new Error('ERP plate additions could not be read.');
    return Response.json({ date, totalPlates: tallyPlateDay(response.body, date), batchCount: response.body.filter(row => row.date === date).length });
  } catch (error) { return errorResponse(error, 400); }
}
