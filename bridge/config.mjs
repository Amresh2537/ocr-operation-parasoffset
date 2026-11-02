import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const bridgeDirectory = path.dirname(fileURLToPath(import.meta.url));
const dataDirectory = process.env.TALLY_BRIDGE_DATA_DIR
  ? path.resolve(process.env.TALLY_BRIDGE_DATA_DIR)
  : path.join(bridgeDirectory, "bridge-data");
const configPath = path.join(dataDirectory, "config.json");

function generatedToken() {
  return `tly_${randomBytes(32).toString("base64url")}`;
}

function defaults() {
  return {
    bridgeId: `tally-${hostname().replace(/[^a-z0-9-]/gi, "-").toLowerCase()}-${randomUUID().slice(0, 8)}`,
    token: generatedToken(),
    appUrl: "https://ocr-operation-parasoffset.vercel.app",
    tallyUrl: "http://127.0.0.1:9000",
    tallyTimeoutSeconds: 300,
    companyName: "PARAS OFFSET (P) LTD (KUNDLI UNIT) - (from 1-Apr-2019) - (from 1-Apr-22)",
    voucherTypes: ["Delivery Note", "Sales"],
    reportOnly: true,
    autoSync: false,
    syncIntervalMinutes: 10,
    watermark: 0,
    companyIdentity: "",
    lastSuccessfulSyncAt: null,
    lastSyncAttemptAt: null,
    lastSyncError: "",
    consecutiveFailures: 0,
    lastSyncResult: null,
  };
}

export async function loadConfig() {
  await mkdir(dataDirectory, { recursive: true });
  try {
    const parsed = JSON.parse(await readFile(configPath, "utf8"));
    return { ...defaults(), ...parsed, voucherTypes: Array.isArray(parsed.voucherTypes) ? parsed.voucherTypes : defaults().voucherTypes };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const created = defaults();
    await saveConfig(created);
    return created;
  }
}

export async function saveConfig(config) {
  await mkdir(dataDirectory, { recursive: true });
  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  return config;
}

export async function rotateToken() {
  const config = await loadConfig();
  config.token = generatedToken();
  config.tokenGeneratedAt = new Date().toISOString();
  await saveConfig(config);
  return config;
}

export { configPath };
