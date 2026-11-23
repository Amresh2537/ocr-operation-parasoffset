import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";

const text = (max = 1000) => z.string().trim().max(max);
const optionalText = (max = 1000) => text(max).optional().default("");

export const tallyLineSchema = z.object({
  lineIdentity: text(300).min(1),
  itemName: text(1000).min(1),
  description: optionalText(4000),
  quantity: z.number().finite().nullable(),
  quantityText: optionalText(200),
  billedQuantity: z.number().finite().nullable().optional().default(null),
  billedQuantityText: optionalText(200),
  unit: optionalText(100),
  rate: optionalText(200),
  amount: optionalText(200),
  poNumber: optionalText(300),
  jobReference: optionalText(300),
  lotReference: optionalText(300),
  serialReference: optionalText(300),
  challanNo: optionalText(300),
  dispatchDocumentNumber: optionalText(300),
  linkedDnNos: optionalText(500),
  source: z.record(z.string(), z.unknown()).optional().default({}),
});

export const tallyDocumentSchema = z.object({
  voucherGuid: text(300).min(1),
  masterId: optionalText(100),
  alterId: z.number().int().nonnegative(),
  voucherTypeName: text(200).min(1),
  voucherNumber: text(300).min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  partyName: optionalText(1000),
  reference: optionalText(1000),
  challanNo: optionalText(300),
  dispatchDocumentNumber: optionalText(300),
  linkedDnNos: optionalText(500),
  isCancelled: z.boolean().default(false),
  isOptional: z.boolean().default(false),
  sourceVersion: optionalText(100),
  source: z.record(z.string(), z.unknown()).optional().default({}),
  lines: z.array(tallyLineSchema).max(500),
}).superRefine((document, context) => {
  const identities = new Set();
  document.lines.forEach((line, index) => {
    if (identities.has(line.lineIdentity)) context.addIssue({ code: 'custom', path: ['lines', index, 'lineIdentity'],
      message: 'Tally inventory line IDs must be unique within a voucher. Update the Tally bridge before retrying.' });
    identities.add(line.lineIdentity);
  });
});

export const tallyBatchSchema = z.object({
  syncId: z.string().uuid(),
  bridgeId: text(200).min(1),
  bridgeVersion: text(100).min(1),
  company: text(500).min(1),
  companyIdentity: optionalText(500),
  previousAlterId: z.number().int().nonnegative(),
  maxAlterId: z.number().int().nonnegative(),
  reportOnly: z.boolean().default(true),
  deferProcessing: z.boolean().default(false),
  syncMode: z.enum(["LIVE", "BACKFILL", "RECONCILIATION"]).default("LIVE"),
  batchGroupId: z.string().uuid().optional(),
  snapshotComplete: z.boolean().default(false),
  documents: z.array(tallyDocumentSchema).max(250),
});

export const bridgeHeartbeatSchema = z.object({
  bridgeId: text(200).min(1),
  company: text(500).min(1),
  status: z.enum(["HEALTHY", "FAILED"]),
  attemptedAt: z.string().datetime(),
  successfulAt: z.string().datetime().nullable().optional(),
  error: optionalText(1000),
  consecutiveFailures: z.number().int().nonnegative().max(100000).default(0),
  watermark: z.number().int().nonnegative().default(0),
});

function configuredTokens() {
  return [process.env.TALLY_BRIDGE_TOKEN, ...String(process.env.TALLY_BRIDGE_TOKENS || "").split(",")]
    .map((value) => String(value || "").trim())
    .filter(Boolean);
}

function digest(value) {
  return createHash("sha256").update(value).digest();
}

export function isBridgeTokenConfigured() {
  return configuredTokens().length > 0;
}

export function authenticateBridgeRequest(request) {
  const header = request.headers.get("authorization") || "";
  const supplied = header.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (!supplied || supplied.length > 300) return false;
  const suppliedDigest = digest(supplied);
  return configuredTokens().some((candidate) => {
    const expected = digest(candidate);
    return expected.length === suppliedDigest.length && timingSafeEqual(expected, suppliedDigest);
  });
}

export function companyKey(value) {
  return String(value || "").trim().toLocaleLowerCase("en-IN").replace(/\s+/g, " ");
}
