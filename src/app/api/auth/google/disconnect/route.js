import { clearGoogleOAuthSession } from "@/lib/google-oauth";

export const runtime = "nodejs";

export async function POST() {
  await clearGoogleOAuthSession();
  return Response.json({ message: "Google Drive disconnected." });
}
