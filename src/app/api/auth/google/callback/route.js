import { finishGoogleOAuth } from "@/lib/google-oauth";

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
    await finishGoogleOAuth(request, code, state);
    target.searchParams.set("google", "connected");
  } catch {
    target.searchParams.set("google", "callback-error");
  }
  return Response.redirect(target);
}
