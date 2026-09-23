import { beginGoogleOAuth } from "@/lib/google-oauth";
import { isErpAdmin } from "@/lib/erp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    if (!(await isErpAdmin())) {
      const target = new URL("/", request.url);
      target.searchParams.set("google", "admin-required");
      return Response.redirect(target);
    }
    return Response.redirect(await beginGoogleOAuth(request));
  } catch (error) {
    const target = new URL("/", request.url);
    target.searchParams.set("google", "config-error");
    return Response.redirect(target);
  }
}
