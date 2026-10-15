import { cookies } from "next/headers";
import { erpSession } from "@/lib/erp";
import { workspaceAccess } from './workspace-access.mjs';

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

export async function canAccessWorkspace(mode, session) {
  session ||= await erpSession();
  return (await workspaceAccess(session)).modes.includes(mode);
}

export async function canAccessDispatch() {
  return canAccessWorkspace(APP_MODES.DISPATCH);
}
