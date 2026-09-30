import { finishGoogleOAuth } from "@/lib/google-oauth";
import { isErpAdmin } from "@/lib/erp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  const url = new URL(request.url);
  const target = new URL("/", request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state") || "";
  if (url.searchParams.get("error") || !code) {
    target.searchParams.set("google", "denied");
    return Response.redirect(target);
  }
  try {
    if (!(await isErpAdmin())) throw new Error("ERP admin session required.");
    await finishGoogleOAuth(request, code, state);
    target.searchParams.set("google", "connected");
  } catch {
    target.searchParams.set("google", "callback-error");
  }
  return Response.redirect(target);
}
