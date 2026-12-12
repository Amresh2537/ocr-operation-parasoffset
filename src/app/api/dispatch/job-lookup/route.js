import { canAccessDispatch } from "@/lib/mode";
import { findErpJobCards, findFmsEntries, listDispatchOrders, getClientAliases } from "@/lib/dispatch-erp-client";
import { withClientAliases, clientAliasEvidence } from '@/lib/dispatch-client-aliases.mjs';
import { lookupDispatchOrderForSerial } from "@/lib/dispatch-order-lookup.mjs";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    if (!(await canAccessDispatch())) return Response.json({ error: "Dispatch access required." }, { status: 403 });
    const params = new URL(request.url).searchParams;
    const inputJob = params.get("jobNo")?.trim() || "";
    if (!/^\d{1,10}$/.test(inputJob)) return Response.json({ error: "Enter a numeric job card number." }, { status: 400 });
    const jobNo = String(Number(inputJob));
    const serialNumber = params.get('serialNumber')?.trim() || '';
    if (serialNumber) {
      const date = params.get('date') || '';
      if (!/^\d{1,10}$/.test(serialNumber) || Number(serialNumber) <= 0 || Number(jobNo) <= 0)
        return Response.json({ error: 'Enter a positive numeric JC and S.No.' }, { status: 400 });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)
        return Response.json({ error: 'A valid voucher date is required for the JC/S.No lookup.' }, { status: 400 });
      return await withClientAliases(params.get('partyName') || '', getClientAliases, async () => {
        const result = await lookupDispatchOrderForSerial({ jobNo, serialNumber: String(Number(serialNumber)), date, partyName: params.get('partyName') || '',
          previousYearEntryId: params.get('previousYearEntryId') || undefined,
          description: (params.get('description') || '').slice(0, 2000),
          itemCode: (params.get('itemCode') || '').slice(0, 100), itemName: (params.get('itemName') || '').slice(0, 300) }, { findFmsEntries, listDispatchOrders });
        return Response.json({ ...result, clientAliasEvidence: clientAliasEvidence() }, { headers: { 'Cache-Control': 'no-store' } });
      });
    }
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(20000)]);
    const options = { signal };
    const sameNumber = (value, expected) => /^\d+$/.test(String(value)) && Number(value) === Number(expected);
    const [cards, orders] = await Promise.all([findErpJobCards(jobNo, options), listDispatchOrders({ jobCardNo: jobNo }, options)]);
    const exactCards = cards.filter(card => sameNumber(card.jobCardNumber ?? card.jobCardNo, jobNo));
    let exactOrders = orders.filter(order => sameNumber(order.jobCardNo, jobNo));
    // Some legacy orders have only the immutable card ID. ERP deployments can
    // ignore this filter, so recheck identity before offering any returned row.
    if (!exactOrders.length && exactCards.length) {
      const ids = [...new Set(exactCards.map(card => card.id).filter(id => /^\d+$/.test(String(id)) && Number(id) > 0))].slice(0, 10);
      const groups = await Promise.all(ids.map(jobCardId => listDispatchOrders({ jobCardId }, options)));
      exactOrders = [...new Map(groups.flat().filter(order => ids.some(id => sameNumber(order.jobCardId, id)))
        .map(order => [String(order.id), order])).values()];
    }
    return Response.json({ confirmed: exactCards.length > 0 || exactOrders.length > 0,
      orderStatus: exactOrders.length ? 'found' : exactCards.length ? 'missing' : 'job_not_found',
      ordersTruncated: exactOrders.length > 50,
      cards: exactCards.slice(0, 10).map(card => ({ id: card.id, jobCardNumber: card.jobCardNumber ?? card.jobCardNo, clientName: card.clientName ?? card.partyName, jobNames: card.jobNames || [] })),
      orders: exactOrders.slice(0, 50).map(order => ({ id: order.id, jobCardNo: order.jobCardNo, jobCardId: order.jobCardId, orderQty: order.orderQty, itemName: order.itemName, itemCode: order.itemCode, partyName: order.partyName, poNo: order.poNo, pendingQty: order.pendingQty })),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return errorResponse(error); }
}
