import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

// Download to disk before parsing/uploading. A multi-year export must never
// become one V8 string, nor stay open while hosted uploads are in progress.
export async function withXmlExport(response, signal, consume, onDownload = () => {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "paras-tally-"));
  try {
    if (!response.body) throw new Error("Tally returned an empty response.");
    const file = path.join(directory, "export.xml");
    let bytes = 0;
    const progress = new Transform({ transform(chunk, _encoding, next) {
      bytes += chunk.length;
      onDownload(bytes);
      next(null, chunk);
    } });
    await pipeline(Readable.fromWeb(response.body), progress, createWriteStream(file), { signal });
    return await consume(voucherRecords(createReadStream(file, { encoding: "utf8", highWaterMark: 64 * 1024 })));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function* voucherRecords(chunks, maxRecordCharacters = 16 * 1024 * 1024) {
  let buffer = "";
  let inVoucher = false;
  let inCompanyInfo = false;
  let closedEnvelope = false;
  for await (const chunk of chunks) {
    buffer += chunk;
    while (true) {
      // CMPINFO reports object counts using the same tag names as records,
      // e.g. <VOUCHER>14</VOUCHER>. Never emit those counters as vouchers.
      if (inCompanyInfo) {
        const end = buffer.match(/<\/CMPINFO\s*>/i);
        if (!end) { buffer = buffer.slice(-4096); break; }
        buffer = buffer.slice(end.index + end[0].length);
        inCompanyInfo = false;
        continue;
      }
      if (!inVoucher) {
        const error = buffer.match(/<LINEERROR(?:\s[^>]*)?>([\s\S]*?)<\/LINEERROR>/i);
        if (error) throw new Error(`Tally: ${error[1].slice(0, 1000)}`);
        const start = buffer.search(/<VOUCHER(?:\s[^>]*)?>/i);
        const companyInfo = buffer.match(/<CMPINFO(?:\s[^>]*)?>/i);
        if (companyInfo && (start < 0 || companyInfo.index < start)) {
          buffer = buffer.slice(companyInfo.index + companyInfo[0].length);
          inCompanyInfo = true;
          continue;
        }
        if (start < 0) {
          closedEnvelope ||= /<\/ENVELOPE\s*>/i.test(buffer);
          // Keep enough tail for tags split between input chunks.
          buffer = buffer.slice(-4096);
          break;
        }
        buffer = buffer.slice(start);
        inVoucher = true;
      }
      const end = buffer.indexOf("</VOUCHER>");
      const insensitiveEnd = end < 0 ? buffer.search(/<\/VOUCHER>/i) : end;
      if (insensitiveEnd < 0) {
        if (buffer.length > maxRecordCharacters) throw new Error("One Tally voucher exceeds the safe XML size limit. Export a smaller voucher before retrying.");
        break;
      }
      const length = insensitiveEnd + "</VOUCHER>".length;
      if (length > maxRecordCharacters) throw new Error("One Tally voucher exceeds the safe XML size limit. Export a smaller voucher before retrying.");
      yield buffer.slice(0, length);
      buffer = buffer.slice(length);
      inVoucher = false;
    }
  }
  if (inVoucher || inCompanyInfo || !closedEnvelope) throw new Error("Tally returned an incomplete XML export. The watermark was not advanced; retry the sync.");
}
