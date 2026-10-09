import { cookies } from "next/headers";
import { erpSession, isErpAdminSession } from "@/lib/erp";

export const APP_MODES = Object.freeze({ PDF: "pdf", DISPATCH: "dispatch", PLATES: "plates" });
const MODE_COOKIE = "paras_app_mode";

export async function selectedMode() {
  return (await cookies()).get(MODE_COOKIE)?.value || null;
}

export async function setSelectedMode(mode) {
  if (!Object.values(APP_MODES).includes(mode)) throw new Error("Unknown application mode.");
  (await cookies()).set(MODE_COOKIE, mode, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 30 * 24 * 60 * 60 });
}

export async function clearSelectedMode() {
  (await cookies()).delete(MODE_COOKIE);
}

function configuredValues(name) {
  return new Set(String(process.env[name] || "").split(",").map((value) => value.trim()).filter(Boolean));
}

export async function canAccessDispatch() {
  if (String(process.env.DISPATCH_ENABLED).toLowerCase() !== "true") return false;
  const session = await erpSession();
  if (!session?.user) return false;
  const phones = configuredValues("DISPATCH_ADMIN_PHONES");
  const userIds = configuredValues("DISPATCH_ADMIN_USER_IDS");
  if (!phones.size && !userIds.size) return isErpAdminSession(session);
  return phones.has(String(session.user.phone)) || userIds.has(String(session.user.userId));
}
