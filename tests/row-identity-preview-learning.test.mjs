import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { rowIdentity, rowLocationKey } from "../src/lib/row-identity.mjs";
import { locatePdfRow, correctedPdfRow } from "../src/lib/pdf-row-location.mjs";
import { nextAliasLearningState } from "../src/lib/machine-learning.mjs";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const data = JSON.parse(await readFile(new URL("../fixtures/pdf-extraction/pre-extracted-production-legacy.json", import.meta.url)));
const entries = data.documents.find((document) => document.fileName === "post press.pdf").entries;
const day = entries.find((entry) => entry.sourceRow === "Page 1 Day Row 2");
const night = entries.find((entry) => entry.sourceRow === "Page 1 Night Row 2");

test("Day Row 2 and Night Row 2 have distinct file, page, shift and row identities", () => {
  assert.equal(day.jobNumber, 373);
  assert.equal(night.jobNumber, 1924);
  assert.notEqual(rowLocationKey(day), rowLocationKey(night));
  assert.notEqual(rowIdentity({ ...day, fileId: "file-a" }), rowIdentity({ ...night, fileId: "file-a" }));
  assert.notEqual(rowIdentity({ ...day, fileId: "file-a" }), rowIdentity({ ...day, fileId: "file-b" }));
  assert.notEqual(rowLocationKey({ ...day, sourceRow: "Page 1 Row 2" }), rowLocationKey({ ...night, sourceRow: "Page 1 Row 2" }));
  const protectedRows = new Set([rowIdentity({ ...day, fileId: "file-a" })]);
  assert.equal(protectedRows.has(rowIdentity({ ...night, fileId: "file-a" })), false);
});

test("PDF text location selects Night Job 1924 instead of Day Job 373", () => {
  const items = [
    { text: "Day Job No 373 Bella Vita 3100", y: 220 },
    { text: "Night Job No 745 Baba Ji 1370", y: 630 },
    { text: "Night Job No 1924 Paygen", y: 735 },
    { text: "Sani Fresh cubes 21370", y: 759 },
  ];
  const found = locatePdfRow(items, night, 1000);
  assert.equal(found.method, "text match");
  assert.ok(found.y > 700);
  const imageOnly = locatePdfRow([], night, 1000);
  assert.equal(imageOnly, null);
  const bounded = locatePdfRow([], { ...night, rowTopFraction: 0.72, rowBottomFraction: 0.79 }, 1000);
  assert.deepEqual(bounded, { y: 720, height: 70, method: "extracted position" });
});

test("verified job and quantity override an AI box on the next handwritten row", () => {
  const entry = { jobNumber:1226, quantity:2080, sourceRow:'Page 4 Row 5', shift:'Night', rowTopFraction:.66, rowBottomFraction:.79 };
  const location = locatePdfRow([{ text:'Job no 1226 Set 153 2080', y:550 }, { text:'Job no 1209 1800', y:630 }], entry, 1000);
  assert.deepEqual(location, { y:532, height:38, method:'text match' });
  assert.equal(locatePdfRow([], { sourceRow:'Page 4 Row 5', shift:'Night' }, 1000), null);
});
test('review can show an estimated rectangle while verified-only lookup rejects unverified coordinates', () => {
  const entry={jobNumber:1259,quantity:1586,rowTopFraction:.66,rowBottomFraction:.79};
  assert.deepEqual(locatePdfRow([],entry,1000),{y:660,height:130,method:'extracted position'});
  const options={requireVerified:true};
  assert.equal(locatePdfRow([],entry,1000,options),null);
  assert.equal(locatePdfRow([{text:'Job no 1269 Set 155 1588',y:700}],entry,1000,options),null);
  assert.deepEqual(locatePdfRow([{text:'Job no 1259 Set 154 1586',y:600},{text:'Job no 1269 Set 155 1588',y:700}],entry,1000,options),{y:582,height:38,method:'text match'});
});

test("manual row bounds scale with the page and reject invalid saved values", () => {
  assert.deepEqual(correctedPdfRow({ top:.51, bottom:.57 }, 1000), { y:510, height:(.57-.51)*1000, method:'manually corrected' });
  assert.equal(correctedPdfRow({ top:.51, bottom:.57 }, 2000).y, 1020);
  for (const bounds of [null, {}, { top:-.1, bottom:.5 }, { top:.8, bottom:.5 }, { top:.5, bottom:1.2 }, { top:'0.5', bottom:.6 }]) assert.equal(correctedPdfRow(bounds, 1000), null);
});

test("PDF preview locator reads a real text-layer fixture", async () => {
  const buffer = await readFile(new URL("../fixtures/pdf-extraction/post-diecut.pdf", import.meta.url));
  const document = await getDocument({ data: new Uint8Array(buffer), useSystemFonts: true }).promise;
  const page = await document.getPage(1);
  const viewport = page.getViewport({ scale: 1 });
  const text = await page.getTextContent();
  const items = text.items.map((item) => ({ text: item.str, y: viewport.convertToViewportPoint(item.transform[4], item.transform[5])[1] }));
  const location = locatePdfRow(items, { jobNumber: 857, quantity: 700, shift: "Day", sourceRow: "Page 1 Day Row 1" }, viewport.height);
  assert.equal(location.method, "text match");
  assert.ok(location.y > 100 && location.y < viewport.height);
});

test("alias stays inactive after one row, duplicate confirmation does not count, second row activates it", () => {
  const dayId = rowIdentity({ ...day, fileId: "file-a" });
  const nightId = rowIdentity({ ...night, fileId: "file-a" });
  const first = nextAliasLearningState(null, 11, dayId);
  assert.equal(first.active, false);
  const repeated = nextAliasLearningState(first, 11, dayId);
  assert.equal(repeated.confirmationRows.length, 1);
  assert.equal(repeated.active, false);
  const second = nextAliasLearningState(repeated, 11, nightId);
  assert.equal(second.active, true);
  const changedTarget = nextAliasLearningState(second, 12, nightId);
  assert.equal(changedTarget.active, false);
  assert.deepEqual(changedTarget.confirmationRows, [nightId]);
});
