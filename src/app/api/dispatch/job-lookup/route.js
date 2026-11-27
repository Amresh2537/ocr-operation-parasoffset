import { canAccessDispatch } from "@/lib/mode";
import { findErpJobCards, findFmsEntries, listDispatchOrders } from "@/lib/dispatch-erp-client";
import { lookupDispatchOrderForSerial } from "@/lib/dispatch-order-lookup.mjs";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  if (!(await canAccessDispatch())) return Response.json({ error: "Dispatch administrator access required." }, { status: 403 });
  try {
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
      const result = await lookupDispatchOrderForSerial({ jobNo, serialNumber: String(Number(serialNumber)), date, partyName: params.get('partyName') || '',
        itemCode: (params.get('itemCode') || '').slice(0, 100), itemName: (params.get('itemName') || '').slice(0, 300) }, { findFmsEntries, listDispatchOrders });
      return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
    }
    const [cards, orders] = await Promise.all([findErpJobCards(jobNo), listDispatchOrders({ jobCardNo: jobNo })]);
    const exactCards = cards.filter((card) => String(card.jobCardNumber ?? card.jobCardNo ?? "") === jobNo);
    const exactOrders = orders.filter((order) => String(order.jobCardNo) === jobNo);
    return Response.json({ confirmed: exactCards.length > 0 || exactOrders.length > 0, cards: exactCards.slice(0, 10).map((card) => ({ id: card.id, jobCardNumber: card.jobCardNumber ?? card.jobCardNo, clientName: card.clientName ?? card.partyName, jobNames: card.jobNames || [] })), orders: exactOrders.slice(0, 50).map((order) => ({ id: order.id, jobCardNo: order.jobCardNo, orderQty: order.orderQty, itemName: order.itemName, partyName: order.partyName, poNo: order.poNo, pendingQty: order.pendingQty })) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return errorResponse(error); }
}
