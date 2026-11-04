import { createHash, randomUUID } from "node:crypto";
import { withXmlExport } from "./xml-export.mjs";
import { dispatchReferences as parseDispatchReferences } from "./dispatch-references.mjs";
import { invoiceHeaderDetails, invoiceItemDetails, xmlValues } from "./invoice-details.mjs";

export function dispatchReferences(text) {
  const { challanNo, linkedDnNos } = parseDispatchReferences(text);
  return { challanNo, linkedDnNos };
}

const BRIDGE_VERSION = "1.0.6";

function escapeXml(value) {
  return String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

function decodeXml(value) {
  return String(value || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&apos;", "'").replaceAll("&amp;", "&")
    .trim();
}

function tagValue(xml, tag) {
  const match = String(xml || "").match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return decodeXml(match?.[1] || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function blocks(xml, tag) {
  return [...String(xml || "").matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*?<\\/${tag}>`, "gi"))].map((match) => match[0]);
}

function attribute(xml, name) {
  return decodeXml(String(xml || "").match(new RegExp(`${name}="([^"]+)"`, "i"))?.[1] || "");
}

function tallyDate(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (/^\d{8}$/.test(digits)) return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
  return "";
}

function numericQuantity(value) {
  const match = String(value || "").replaceAll(",", "").match(/-?\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : null;
}

function quantityUnit(value) {
  return String(value || "").replace(/-?[\d,.]+/g, "").trim().replace(/^[=\s]+/, "").slice(0, 100);
}

function reference(text, pattern) {
  return String(text || "").match(pattern)?.[1]?.trim() || "";
}

function stableLineIdentity(block, itemName, occurrence) {
  const tallyIdentity = ['GUID', 'OLDAUDITENTRYID', 'ORDERNO', 'TRACKINGNUMBER']
    .map(tag => tagValue(block, tag).replace(/&#(?:0*4|x0*4);/gi, '').replace(/[\u0000-\u001f]/g, '').trim())
    .find(value => value && !/^(?:not\s*applicable|n\/?a|none|0|-+)$/i.test(value));
  if (tallyIdentity) return `tally:${tallyIdentity}`;
  return `derived:${createHash("sha256").update(`${itemName.trim().toLowerCase()}|${occurrence}`).digest("hex").slice(0, 24)}`;
}

async function postTally(tallyUrl, xml, configuredTimeoutSeconds, consumeExport) {
  const requestedTimeout = Number(configuredTimeoutSeconds);
  const timeoutSeconds = Number.isFinite(requestedTimeout) && requestedTimeout >= 25
    ? Math.min(3600, requestedTimeout)
    : 300;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutSeconds * 1000);
  let exportDownloaded = false;
  try {
    const response = await fetch(tallyUrl, { method: "POST", headers: { "Content-Type": "text/xml; charset=utf-8" }, body: xml, signal: controller.signal });
    if (!response.ok) throw new Error(`Tally returned HTTP ${response.status}.`);
    if (consumeExport) return await withXmlExport(response, controller.signal, async (records) => {
      clearTimeout(timeout); // The download finished; uploads have their own timeout.
      exportDownloaded = true;
      return consumeExport(records);
    });
    const body = await response.text();
    const error = tagValue(body, "LINEERROR");
    if (error) throw new Error(`Tally: ${error}`);
    return body;
  } catch (error) {
    if (exportDownloaded) throw error; // Preserve hosted upload errors as upload errors.
    if (error.name === "AbortError") throw new Error(`Tally did not respond within ${timeoutSeconds} seconds. Check that company login is complete and no Tally dialog is blocking requests.`);
    if (/fetch failed/i.test(error.message)) throw new Error(`Cannot reach Tally at ${tallyUrl}. Start Tally Prime and enable its HTTP server.`);
    throw error;
  } finally { clearTimeout(timeout); }
}

function collectionRequest(companyName, watermark = 0, companies = false) {
  const collection = companies ? "BridgeCompanies" : "BridgeVouchers";
  const type = companies ? "Company" : "Voucher";
  const fetch = companies ? "NAME,GUID,ALTERID" : "*,GUID,MASTERID,ALTERID,DATE,VOUCHERTYPENAME,VOUCHERNUMBER,PARTYLEDGERNAME,REFERENCE,NARRATION,BASICORDERTERMS,BASICORDERREF,BASICSHIPDOCUMENTNO,DISPATCHDOCNO,CHALLANNO,ISOPTIONAL,ISCANCELLED,ALLINVENTORYENTRIES.*,INVENTORYENTRIES.*,ALLLEDGERENTRIES.*,LEDGERENTRIES.*,BASICORDERDETAILS.*,EWAYBILLDETAILS.*";
  const filter = companies ? "" : `<FILTER>BridgeChanged</FILTER>`;
  const formula = companies ? "" : `<SYSTEM TYPE="Formulae" NAME="BridgeChanged">$$Number:$AlterID &gt; ${Math.max(0, Number(watermark) || 0)}</SYSTEM>`;
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>${collection}</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${companyName ? `<SVCURRENTCOMPANY>${escapeXml(companyName)}</SVCURRENTCOMPANY>` : ""}</STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION NAME="${collection}" ISINITIALIZE="Yes"><TYPE>${type}</TYPE><FETCH>${fetch}</FETCH>${filter}</COLLECTION>${formula}</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}

export async function testTally(config) {
  const xml = await postTally(config.tallyUrl, collectionRequest("", 0, true), config.tallyTimeoutSeconds);
  const companies = blocks(xml, "COMPANY").map((block) => ({ name: tagValue(block, "NAME"), guid: tagValue(block, "GUID"), alterId: Number(tagValue(block, "ALTERID")) || 0 })).filter((item) => item.name);
  return { ok: true, companies };
}

export async function readChangedVouchers(config, { onBatch } = {}) {
  if (!config.companyName.trim()) throw new Error("Choose the exact Tally company name first.");
  const companyResult = await testTally(config);
  const company = companyResult.companies.find((item) => item.name.trim().toLowerCase() === config.companyName.trim().toLowerCase());
  if (!company) throw new Error(`Company “${config.companyName}” is not open or was not returned by Tally.`);
  if (!company.guid && config.reportOnly === false) throw new Error("Tally did not expose a stable company GUID. Live dispatch sync is blocked until the XML/TDL feed supplies it.");
  const acceptedTypes = new Set(config.voucherTypes.map((item) => item.trim().toLowerCase()).filter(Boolean));
  let maxAlterId = Number(config.watermark) || 0;
  let documents = [];
  let lineCount = 0;
  let documentCount = 0;
  const diagnostics = { vouchersRead: 0, matchingType: 0, missingRequiredFields: 0, voucherTypes: [] };
  const observedTypes = new Set();
  await postTally(config.tallyUrl, collectionRequest(config.companyName, config.watermark), config.tallyTimeoutSeconds, async (records) => {
  for await (const voucher of records) {
    diagnostics.vouchersRead += 1;
    const alterId = Number(tagValue(voucher, "ALTERID")) || 0;
    maxAlterId = Math.max(maxAlterId, alterId);
    const voucherTypeName = tagValue(voucher, "VOUCHERTYPENAME");
    if (observedTypes.size < 50) observedTypes.add(voucherTypeName || "(missing type name)");
    if (!acceptedTypes.has(voucherTypeName.toLowerCase())) continue;
    diagnostics.matchingType += 1;
    const voucherGuid = tagValue(voucher, "GUID") || attribute(voucher, "REMOTEID");
    const voucherNumber = tagValue(voucher, "VOUCHERNUMBER");
    const date = tallyDate(tagValue(voucher, "DATE"));
    if (!voucherGuid || !voucherNumber || !date) {
      diagnostics.missingRequiredFields += 1;
      continue;
    }
    const rawLines = [...blocks(voucher, "ALLINVENTORYENTRIES.LIST"), ...blocks(voucher, "INVENTORYENTRIES.LIST")];
    // Inventory-level fields must not become voucher-level evidence for siblings.
    const header = voucher.replace(/<(ALLINVENTORYENTRIES|INVENTORYENTRIES)\.LIST(?:\s[^>]*)?>[\s\S]*?<\/\1\.LIST>/gi, '');
    const invoice = invoiceHeaderDetails(header);
    const orderTerms = blocks(header, 'BASICORDERTERMS').map(block => tagValue(block, 'BASICORDERTERMS')).filter(Boolean).join('\n');
    const voucherEvidence = [tagValue(header, "REFERENCE"), tagValue(header, "NARRATION"), orderTerms, tagValue(header, 'BASICORDERREF')].filter(Boolean).join("  ");
    const voucherRefs = dispatchReferences(voucherEvidence);
    voucherRefs.challanNo = tagValue(header, "BASICSHIPDOCUMENTNO") || tagValue(header, "DISPATCHDOCNO") || tagValue(header, "CHALLANNO") || voucherRefs.challanNo;
    const occurrences = new Map();
    const lines = rawLines.map((line) => {
      const itemName = tagValue(line, "STOCKITEMNAME") || tagValue(line, "LEDGERNAME");
      if (!itemName) return null;
      const itemKey = itemName.trim().toLowerCase();
      const occurrence = (occurrences.get(itemKey) || 0) + 1;
      occurrences.set(itemKey, occurrence);
      const quantityText = tagValue(line, "ACTUALQTY");
      const billedQuantityText = tagValue(line, "BILLEDQTY");
      const description = xmlValues(line, "BASICUSERDESCRIPTION").join("\n") || tagValue(line, "NARRATION");
      const details = invoiceItemDetails(line, description);
      const evidence = `${itemName} ${description} ${voucherEvidence}`;
      const identityRefs = parseDispatchReferences(evidence);
      const lineRefs = dispatchReferences(description);
      return {
        lineIdentity: stableLineIdentity(line, itemName, occurrence), itemName, description,
        quantity: numericQuantity(quantityText), quantityText,
        billedQuantity: numericQuantity(billedQuantityText), billedQuantityText,
        unit: quantityUnit(quantityText || billedQuantityText), rate: tagValue(line, "RATE"), amount: tagValue(line, "AMOUNT"),
        poNumber: details.orderNumbers[0] || invoice.poNumber || reference(evidence, /\b(?:P\.?\s*O\.?|PURCHASE\s*ORDER)(?=\s|[:#-])\s*(?:NO\.?)?\s*[:#-]*\s*([A-Z0-9][A-Z0-9/-]*)/i),
        jobReference: identityRefs.jobReference,
        lotReference: reference(evidence, /LOT\s*(?:NO\.?)?\s*[:#-]?\s*([A-Z0-9\/-]+)/i),
        serialReference: identityRefs.serialReference,
        challanNo: tagValue(line, "BASICSHIPDOCUMENTNO") || tagValue(line, "DISPATCHDOCNO") || tagValue(line, "CHALLANNO") || lineRefs.challanNo || voucherRefs.challanNo,
        linkedDnNos: lineRefs.linkedDnNos || voucherRefs.linkedDnNos,
        source: { stockItemName: itemName, actualQty: quantityText, billedQty: billedQuantityText, description, orderTerms, details, tallyXml: line, orderNo: tagValue(line, "ORDERNO"), trackingNumber: tagValue(line, "TRACKINGNUMBER") },
      };
    }).filter(Boolean);
    // Orders/tracking numbers may be shared by multiple inventory lines.
    // Preserve unique legacy IDs; qualify only repeated IDs by item/occurrence.
    const identityCounts = new Map();
    for (const line of lines) identityCounts.set(line.lineIdentity, (identityCounts.get(line.lineIdentity) || 0) + 1);
    const repeatedItems = new Map();
    for (const line of lines) {
      if (identityCounts.get(line.lineIdentity) < 2) continue;
      const key = JSON.stringify([line.lineIdentity, line.itemName.trim().toLowerCase()]);
      const occurrence = (repeatedItems.get(key) || 0) + 1;
      repeatedItems.set(key, occurrence);
      line.lineIdentity = `qualified:${createHash('sha256').update(`${key}|${occurrence}`).digest('hex').slice(0, 32)}`;
    }
    if (onBatch && documents.length && (documents.length >= 20 || lineCount + lines.length > 100)) {
      await onBatch({ bridgeId: config.bridgeId, bridgeVersion: BRIDGE_VERSION, company: config.companyName,
        companyIdentity: company.guid || `unverified:${company.name}`, documents });
      documents = [];
      lineCount = 0;
    }
    documents.push({
      voucherGuid, masterId: tagValue(voucher, "MASTERID"), alterId, voucherTypeName, voucherNumber, date,
      partyName: tagValue(voucher, "PARTYLEDGERNAME"), reference: tagValue(voucher, "REFERENCE"),
      challanNo: voucherRefs.challanNo, linkedDnNos: voucherRefs.linkedDnNos,
      isCancelled: /^yes$/i.test(tagValue(voucher, "ISCANCELLED")), isOptional: /^yes$/i.test(tagValue(voucher, "ISOPTIONAL")),
      sourceVersion: String(alterId), source: { narration: tagValue(header, "NARRATION"), invoice, tallyXml: header }, lines,
    });
    lineCount += lines.length;
    documentCount += 1;
  }
  });
  diagnostics.voucherTypes = [...observedTypes];
  return {
    syncId: randomUUID(), bridgeId: config.bridgeId, bridgeVersion: BRIDGE_VERSION, company: config.companyName,
    companyIdentity: company.guid || `unverified:${company.name}`, previousAlterId: Number(config.watermark) || 0,
    maxAlterId, reportOnly: config.reportOnly !== false, documents, documentCount, diagnostics,
  };
}

export function emptyReconciliationMessage(batch, config) {
  const details = batch.diagnostics;
  if (!details.vouchersRead) return "Full reconciliation found no vouchers in Tally's export. Check the loaded company and its voucher history. The live watermark was not changed.";
  if (!details.matchingType) return `Tally returned ${details.vouchersRead} vouchers, but none matched the configured voucher types (${config.voucherTypes.join(", ")}). Types returned by Tally: ${details.voucherTypes.join(", ")}. Enter the exact dispatch/sales voucher type names, save settings and retry full reconciliation. The live watermark was not changed.`;
  return `Tally returned ${details.vouchersRead} vouchers; ${details.matchingType} matched the configured types, but ${details.missingRequiredFields} were missing a GUID, voucher number or valid date. No source documents were uploaded. The live watermark was not changed.`;
}

export async function sendBatch(config, batch) {
  if (!config.appUrl.trim()) throw new Error("Hosted application URL is missing.");
  const target = new URL("/api/dispatch/bridge/ingest", config.appUrl).toString();
  const response = await fetch(target, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.token}` }, body: JSON.stringify(batch), signal: AbortSignal.timeout(290_000) });
  let body;
  try { body = await response.json(); }
  catch {
    throw new Error(`Hosted application returned an invalid acknowledgement (HTTP ${response.status}). The upload will be retried without advancing the watermark.`);
  }
  if (!response.ok) {
    const error = new Error(body.error || `Hosted application returned HTTP ${response.status}.`);
    error.code = body.code;
    throw error;
  }
  const acknowledgedCounts = body && [body.documentsRecorded, body.staleDocuments ?? 0, body.alreadyKnownDocuments ?? 0];
  if (!body || typeof body !== "object" || Array.isArray(body) || !acknowledgedCounts.every((count) => Number.isInteger(count) && count >= 0) || !Number.isInteger(body.linesRecorded) || acknowledgedCounts.reduce((sum, count) => sum + count, 0) !== batch.documents?.length || body.linesRecorded < 0) {
    throw new Error("Hosted application did not acknowledge all source vouchers. The upload will be retried without advancing the watermark.");
  }
  return body;
}
