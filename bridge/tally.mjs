import { createHash, randomUUID } from "node:crypto";
import { gzipSync } from 'node:zlib';
import { withXmlExport } from "./xml-export.mjs";
import { dispatchReferences as parseDispatchReferences } from "./dispatch-references.mjs";
import { invoiceHeaderDetails, invoiceItemDetails, xmlValues } from "./invoice-details.mjs";
import { tallyTransport } from './tally-http.mjs';

export function dispatchReferences(text) {
  const { challanNo, linkedDnNos } = parseDispatchReferences(text);
  return { challanNo, linkedDnNos };
}

export const BRIDGE_VERSION = "1.0.12";
const DOCUMENTS_FROM = "2026-04-01";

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

function originalVoucherSource(xml) {
  const bytes = Buffer.from(xml, 'utf8');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const packed = `~dispatch-gzip-v1:${bytes.length}:${sha256}:${gzipSync(bytes).toString('base64')}`;
  return { tallyXml: Buffer.byteLength(packed) < bytes.length ? packed : xml, sha256 };
}

async function postTally(tallyUrl, xml, configuredTimeoutSeconds, consumeExport, stage = 'Tally request', onDownload) {
  const requestedTimeout = Number(configuredTimeoutSeconds);
  const timeoutSeconds = Number.isFinite(requestedTimeout) && requestedTimeout >= 25
    ? Math.min(3600, requestedTimeout)
    : 300;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutSeconds * 1000);
  let exportDownloaded = false;
  let response;
  try {
    response = await tallyTransport.request(tallyUrl, { method: "POST", headers: { "Content-Type": "text/xml; charset=utf-8" }, body: xml, signal: controller.signal });
    if (!response.ok) throw new Error(`Tally returned HTTP ${response.status}.`);
    if (consumeExport) return await withXmlExport(response, controller.signal, async (records) => {
      clearTimeout(timeout); // The download finished; uploads have their own timeout.
      exportDownloaded = true;
      return consumeExport(records);
    }, onDownload);
    const body = await response.text();
    const error = tagValue(body, "LINEERROR");
    if (error) throw new Error(`Tally: ${error}`);
    return body;
  } catch (error) {
    if (exportDownloaded) throw error; // Preserve hosted upload errors as upload errors.
    const info = response?.tallyReadInfo || error.tallyReadInfo;
    const detail = info ? ` ${info.status ? `HTTP ${info.status}` : info.connected ? 'TCP connected; no HTTP response headers' : 'No HTTP connection completed'}; ${info.bytes} response bytes.` : '';
    if (controller.signal.aborted) throw Object.assign(new Error(`${stage}: Tally did not respond within ${timeoutSeconds} seconds.${detail} The request was stopped; the watermark was not advanced.`), { code: 'TALLY_READ_TIMEOUT' });
    if (error.code || /fetch failed|terminated/i.test(error.message)) throw Object.assign(new Error(`${stage}: Tally connection failed (${error.code || error.cause?.code || 'connection interrupted'}).${detail}`), { code: 'TALLY_READ_CONNECTION' });
    throw error;
  } finally { clearTimeout(timeout); }
}

function collectionRequest(companyName, watermark = 0, companies = false, { index = false, selected = [] } = {}) {
  const collection = companies ? "BridgeCompanies" : index ? 'BridgeVoucherIndex' : "BridgeVouchers";
  const type = companies ? "Company" : "Voucher";
  const fetch = companies ? "NAME,GUID,ALTERID" : index ? 'GUID,MASTERID,ALTERID,DATE,VOUCHERTYPENAME,VOUCHERNUMBER' : "*,GUID,MASTERID,ALTERID,DATE,VOUCHERTYPENAME,VOUCHERNUMBER,PARTYLEDGERNAME,REFERENCE,NARRATION,BASICORDERTERMS,BASICORDERREF,BASICSHIPDOCUMENTNO,DISPATCHDOCNO,CHALLANNO,ISOPTIONAL,ISCANCELLED,ALLINVENTORYENTRIES.*,INVENTORYENTRIES.*,ALLLEDGERENTRIES.*,LEDGERENTRIES.*,BASICORDERDETAILS.*,EWAYBILLDETAILS.*";
  if (!companies && !index && (!selected.length || selected.length > 20)) throw new Error('Tally detail requests require 1 to 20 selected vouchers.');
  const detailFetch = `${fetch},${['ALLINVENTORYENTRIES', 'INVENTORYENTRIES'].flatMap(prefix =>
    ['BASICUSERDESCRIPTION', 'BATCHALLOCATIONS', 'ORDERALLOCATIONS', 'ACCOUNTINGALLOCATIONS', 'RATEDETAILS', 'GSTDETAILS'].map(child => `${prefix}.${child}.*`)).join(',')},ALLLEDGERENTRIES.BILLALLOCATIONS.*,LEDGERENTRIES.BILLALLOCATIONS.*,BASICORDERTERMS.*,BASICBUYERADDRESS.*,CONSIGNEEADDRESS.*,ADDRESS.*,EWAYBILLDETAILS.TRANSPORTERDETAILS.*`;
  const selection = selected.map(item => {
    if (/^[1-9]\d*$/.test(item.masterId)) return `($$Number:$MasterID = ${item.masterId})`;
    if (!/^[A-Za-z0-9._:-]{1,300}$/.test(item.guid)) throw new Error('Tally returned an unsafe voucher identifier; the watermark was not advanced.');
    return `($GUID = "${item.guid}")`;
  }).join(' OR ');
  const filterName = index ? 'BridgeChanged' : 'BridgeSelected';
  const filter = companies ? "" : `<FILTER>${filterName}</FILTER>`;
  const formula = companies ? "" : `<SYSTEM TYPE="Formulae" NAME="${filterName}">${index ? `$$Number:$AlterID &gt; ${Math.max(0, Number(watermark) || 0)}` : escapeXml(selection)}</SYSTEM>`;
  const methods = (companies || index ? fetch : detailFetch).split(',').map(name => `<NATIVEMETHOD>${name}</NATIVEMETHOD>`).join('');
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>${collection}</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${companyName ? `<SVCURRENTCOMPANY>${escapeXml(companyName)}</SVCURRENTCOMPANY>` : ""}</STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION NAME="${collection}" ISINITIALIZE="Yes"><TYPE>${type}</TYPE>${methods}${filter}</COLLECTION>${formula}</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}

export async function testTally(config) {
  const xml = await postTally(config.tallyUrl, collectionRequest("", 0, true), config.tallyTimeoutSeconds, undefined, 'Company connection test');
  const companies = blocks(xml, "COMPANY").map((block) => ({ name: tagValue(block, "NAME"), guid: tagValue(block, "GUID"), alterId: Number(tagValue(block, "ALTERID")) || 0 })).filter((item) => item.name);
  return { ok: true, companies };
}

export function compareDocumentOrder(a, b) {
  return a.date.localeCompare(b.date) || a.number.localeCompare(b.number, 'en', { numeric: true }) || a.guid.localeCompare(b.guid);
}

export async function readChangedVouchers(config, { onBatch, onProgress = () => {}, documentsFrom = DOCUMENTS_FROM, afterDocument = null, maxDocuments = Infinity } = {}) {
  if (!config.companyName.trim()) throw new Error("Choose the exact Tally company name first.");
  onProgress({ stage: 'company', message: 'Checking the Tally company connection' });
  const companyResult = await testTally(config);
  const company = companyResult.companies.find((item) => item.name.trim().toLowerCase() === config.companyName.trim().toLowerCase());
  if (!company) throw new Error(`Company “${config.companyName}” is not open or was not returned by Tally.`);
  if (!company.guid && config.reportOnly === false) throw new Error("Tally did not expose a stable company GUID. Live dispatch sync is blocked until the XML/TDL feed supplies it.");
  const acceptedTypes = new Set(config.voucherTypes.map((item) => item.trim().toLowerCase()).filter(Boolean));
  let maxAlterId = Number(config.watermark) || 0;
  let documents = [];
  let lineCount = 0;
  let documentBytes = 0;
  let documentCount = 0;
  let hasMore = false;
  let resumeCursor = afterDocument;
  const diagnostics = { vouchersRead: 0, matchingType: 0, missingRequiredFields: 0, voucherTypes: [] };
  const observedTypes = new Set();
  const consumeDetails = async (records) => {
  for await (const voucher of records) {
    const alterId = Number(tagValue(voucher, "ALTERID")) || 0;
    const voucherTypeName = tagValue(voucher, "VOUCHERTYPENAME");
    if (!acceptedTypes.has(voucherTypeName.toLowerCase())) continue;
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
    const document = {
      voucherGuid, masterId: tagValue(voucher, "MASTERID"), alterId, voucherTypeName, voucherNumber, date,
      partyName: tagValue(voucher, "PARTYLEDGERNAME"), reference: tagValue(voucher, "REFERENCE"),
      challanNo: voucherRefs.challanNo, linkedDnNos: voucherRefs.linkedDnNos,
      isCancelled: /^yes$/i.test(tagValue(voucher, "ISCANCELLED")), isOptional: /^yes$/i.test(tagValue(voucher, "ISOPTIONAL")),
      sourceVersion: String(alterId), source: { narration: tagValue(header, "NARRATION"), invoice, tallyXml: header,
        // Keep the exact returned voucher, including UDFs and unnamed inventory
        // entries, independently of the dispatch projection. Compression readers
        // already round-trip nested tallyXml fields with checksum verification.
        originalVoucher: originalVoucherSource(voucher),
        inventoryEntriesRead: rawLines.length, inventoryEntriesMapped: lines.length }, lines,
    };
    const bytes = Buffer.byteLength(JSON.stringify(document), 'utf8');
    if (bytes > 3 * 1024 * 1024) throw new Error(`Voucher ${voucherNumber} exceeds the safe single-voucher upload size. No source was truncated and the watermark was not advanced.`);
    if (onBatch && documents.length && (documents.length >= 20 || lineCount + lines.length > 100 || documentBytes + bytes > 3 * 1024 * 1024)) await flushPending();
    documents.push(document);
    documentBytes += bytes;
    lineCount += lines.length;
    documentCount += 1;
  }
  };
  const flushPending = async () => {
    if (!onBatch || !documents.length) return;
    await onBatch({ bridgeId: config.bridgeId, bridgeVersion: BRIDGE_VERSION, company: config.companyName,
      companyIdentity: company.guid || `unverified:${company.name}`, documents });
    documents = [];
    lineCount = 0;
    documentBytes = 0;
  };
  let pageNumber = 0;
  const readPage = async selected => {
    await flushPending();
    const page = ++pageNumber;
    const stage = `Tally detail batch ${page} (${selected.length} vouchers)`;
    onProgress({ stage: 'details', message: stage, fetched: documentCount, indexed: diagnostics.vouchersRead });
    // Validate the complete response before any of this page is uploaded.
    // Missing, duplicated, unexpected or changed vouchers must never advance
    // the final checkpoint or become an apparently successful partial read.
    const found = new Map();
    let pageCharacters = 0;
    try {
      await postTally(config.tallyUrl, collectionRequest(config.companyName, 0, false, { selected }), config.tallyTimeoutSeconds, async records => {
        for await (const voucher of records) {
          pageCharacters += voucher.length;
          if (pageCharacters > 8 * 1024 * 1024) throw Object.assign(new Error(`${stage}: response exceeds the in-memory page limit.`), { code: 'TALLY_READ_PAGE_SIZE' });
          const guid = tagValue(voucher, 'GUID') || attribute(voucher, 'REMOTEID');
          const expected = selected.find(item => item.guid === guid);
          if (!expected || found.has(guid)) throw new Error(`${stage}: Tally returned an unexpected or duplicate voucher. No checkpoint was advanced.`);
          if (Number(tagValue(voucher, 'ALTERID')) !== expected.alterId
            || tagValue(voucher, 'VOUCHERNUMBER') !== expected.number || tagValue(voucher, 'VOUCHERTYPENAME') !== expected.type
            || tallyDate(tagValue(voucher, 'DATE')) !== expected.date) throw new Error(`${stage}: a voucher changed while reading. Retry to obtain a fresh index; no checkpoint was advanced.`);
          found.set(guid, voucher);
        }
      }, stage, bytes => onProgress({ stage: 'details_download', message: `Downloading ${stage}`, bytes }));
    } catch (error) {
      if (['TALLY_READ_TIMEOUT', 'TALLY_READ_CONNECTION', 'TALLY_READ_PAGE_SIZE'].includes(error.code) && selected.length > 1) {
        found.clear();
        const middle = Math.ceil(selected.length / 2);
        onProgress({ stage: 'retry', message: `${stage} failed. Retrying smaller read-only requests of at most ${middle} vouchers.` });
        await readPage(selected.slice(0, middle));
        await readPage(selected.slice(middle));
        return;
      }
      throw error;
    }
    if (found.size !== selected.length) throw new Error(`${stage}: Tally returned ${found.size} of ${selected.length} requested vouchers. No checkpoint was advanced.`);
    await consumeDetails(selected.map(item => found.get(item.guid)));
    onProgress({ stage: 'details_complete', message: `${stage} received`, fetched: documentCount, indexed: diagnostics.vouchersRead });
  };
  onProgress({ stage: 'index', message: 'Reading the lightweight voucher index (IDs and dates only)' });
  await postTally(config.tallyUrl, collectionRequest(config.companyName, config.watermark, false, { index: true }), config.tallyTimeoutSeconds, async records => {
    const indexed = [];
    const seen = new Set();
    for await (const voucher of records) {
      diagnostics.vouchersRead++;
      const alterId = Number(tagValue(voucher, 'ALTERID')) || 0;
      maxAlterId = Math.max(maxAlterId, alterId);
      const type = tagValue(voucher, 'VOUCHERTYPENAME');
      if (observedTypes.size < 50) observedTypes.add(type || '(missing type name)');
      if (!acceptedTypes.has(type.toLowerCase())) continue;
      diagnostics.matchingType++;
      const item = { guid: tagValue(voucher, 'GUID') || attribute(voucher, 'REMOTEID'), masterId: tagValue(voucher, 'MASTERID'),
        alterId, type, number: tagValue(voucher, 'VOUCHERNUMBER'), date: tallyDate(tagValue(voucher, 'DATE')) };
      if (!item.guid || !item.number || !item.date) { diagnostics.missingRequiredFields++; continue; }
      if (item.date < DOCUMENTS_FROM || item.date < documentsFrom) continue;
      if (afterDocument && compareDocumentOrder(item, afterDocument) <= 0) continue;
      if (seen.has(item.guid)) throw new Error('Tally index contains duplicate voucher IDs. No checkpoint was advanced.');
      seen.add(item.guid);
      indexed.push(item);
      if (indexed.length > 100000) throw new Error('Tally index exceeds the safe voucher limit. No checkpoint was advanced.');
    }
    indexed.sort(compareDocumentOrder);
    hasMore = indexed.length > maxDocuments;
    const selected = indexed.slice(0, maxDocuments);
    for (let offset = 0; offset < selected.length; offset += 20) await readPage(selected.slice(offset, offset + 20));
    resumeCursor = selected.at(-1) || afterDocument;
  }, 'Lightweight voucher index', bytes => onProgress({ stage: 'index_download', message: 'Downloading the lightweight voucher index', bytes }));
  diagnostics.voucherTypes = [...observedTypes];
  return {
    syncId: randomUUID(), bridgeId: config.bridgeId, bridgeVersion: BRIDGE_VERSION, company: config.companyName,
    companyIdentity: company.guid || `unverified:${company.name}`, previousAlterId: Number(config.watermark) || 0,
    maxAlterId, reportOnly: config.reportOnly !== false, documents, documentCount, diagnostics, hasMore, resumeCursor,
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
