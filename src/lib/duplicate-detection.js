import "server-only";
import { createHash } from "node:crypto";
import { rowLocationKey } from "./row-identity.mjs";

const normalized = (value) => String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");

export function pdfContentHash(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

export function sourceFingerprint(entry) {
  const evidence = [
    rowLocationKey(entry),
    entry.sourceMachineName,
    entry.workDate,
    entry.shift,
    entry.jobNumber,
    entry.quantity,
    entry.processType,
    entry.reference,
    entry.side,
    entry.colour,
    entry.printSpec,
    entry.rawText,
  ].map(normalized).join("|");
  return createHash("sha256").update(evidence).digest("hex");
}

export function sourceSignature(fingerprints) {
  return createHash("sha256").update([...fingerprints].sort().join("|")).digest("hex");
}
