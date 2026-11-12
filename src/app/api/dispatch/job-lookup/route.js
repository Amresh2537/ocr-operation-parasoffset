import { canAccessDispatch } from "@/lib/mode";
import { findErpJobCards, listDispatchOrders } from "@/lib/dispatch-erp-client";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  if (!(await canAccessDispatch())) return Response.json({ error: "Dispatch administrator access required." }, { status: 403 });
  try {
    const inputJob = new URL(request.url).searchParams.get("jobNo")?.trim() || "";
    if (!/^\d{1,10}$/.test(inputJob)) return Response.json({ error: "Enter a numeric job card number." }, { status: 400 });
    const jobNo = String(Number(inputJob));
    const [cards, orders] = await Promise.all([findErpJobCards(jobNo), listDispatchOrders({ jobCardNo: jobNo })]);
    const exactCards = cards.filter((card) => String(card.jobCardNumber ?? card.jobCardNo ?? "") === jobNo);
    const exactOrders = orders.filter((order) => String(order.jobCardNo) === jobNo);
    return Response.json({ confirmed: exactCards.length > 0 || exactOrders.length > 0, cards: exactCards.slice(0, 10).map((card) => ({ id: card.id, jobCardNumber: card.jobCardNumber ?? card.jobCardNo, clientName: card.clientName ?? card.partyName, jobNames: card.jobNames || [] })), orders: exactOrders.slice(0, 50).map((order) => ({ id: order.id, jobCardNo: order.jobCardNo, orderQty: order.orderQty, itemName: order.itemName, partyName: order.partyName, poNo: order.poNo, pendingQty: order.pendingQty })) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return errorResponse(error); }
}
