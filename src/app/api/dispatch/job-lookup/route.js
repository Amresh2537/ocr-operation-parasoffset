import { canAccessDispatch } from "@/lib/mode";
import { findErpJobCards, listDispatchOrders } from "@/lib/dispatch-erp-client";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    if (!(await canAccessDispatch())) return Response.json({ error: "Dispatch access required." }, { status: 403 });
    const inputJob = new URL(request.url).searchParams.get("jobNo")?.trim() || "";
    if (!/^\d{1,10}$/.test(inputJob)) return Response.json({ error: "Enter a numeric job card number." }, { status: 400 });
    const jobNo = String(Number(inputJob));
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
