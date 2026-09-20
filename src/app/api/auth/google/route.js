import { beginGoogleOAuth } from "@/lib/google-oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    return Response.redirect(await beginGoogleOAuth(request));
  } catch (error) {
    const target = new URL("/", request.url);
    target.searchParams.set("google", "config-error");
    return Response.redirect(target);
  }
}
