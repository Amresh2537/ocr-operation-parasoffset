import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const target = fileURLToPath(new URL("../fixtures/pdf-extraction/", import.meta.url));
const cases = [
  { group: "printing", name: "printing-cd4c", process: "PRINTING", erpOperation: "Offset Printing", machine: "CD-102-4", erpMachine: "CD-4C", date: "29/08/2026", jobCard: 933, quantity: 123 },
  { group: "printing", name: "printing-komori", process: "OFFSET PRINTING", erpOperation: "PRINTING", machine: "KOMORI OL-37", erpMachine: "GL-37", date: "30/08/2026", jobCard: 692, quantity: 3400 },
  { group: "printing", name: "printing-kba", process: "PRINTING", erpOperation: "PRINTING", machine: "KBA-P29", erpMachine: "KBA-P29", date: "31/08/2026", jobCard: 695, quantity: 1600 },
  { group: "post_press", name: "post-diecut", process: "DIE_CUTTING", erpOperation: "Die Cutting", machine: "BOBST DIE CUTTING", erpMachine: "BOBST DIE CUTTING", date: "18/09/2026", jobCard: 857, quantity: 700 },
  { group: "post_press", name: "post-foiling", process: "FOILING", erpOperation: "Foil Stamping", machine: "FOILING - LARGE", erpMachine: "FOILING - LARGE", date: "19/09/2026", jobCard: 858, quantity: 1100 },
  { group: "post_press", name: "post-spotuv", process: "SPOT_UV", erpOperation: "Spot U.V.", machine: "SAKURAI", erpMachine: "SAKURAI", date: "20/09/2026", jobCard: 859, quantity: 1700 },
  { group: "binding", name: "binding-perfect", process: "PERFECT_BINDING", erpOperation: "Perfect Binding", machine: "PERFECT BINDER", erpMachine: "PERFECT BINDER", date: "14/09/2026", jobCard: 860, quantity: 1266 },
  { group: "binding", name: "binding-thread", process: "THREAD_SEWING", erpOperation: "Thread Sewing", machine: "ASTER", erpMachine: "ASTER", date: "15/09/2026", jobCard: 861, quantity: 2700 },
  { group: "binding", name: "binding-folding", process: "FOLDING", erpOperation: "Folding", machine: "FOLDING", erpMachine: "FOLDING", date: "16/09/2026", jobCard: 862, quantity: 4668 },
];

function pdfFor(item) {
  const lines = [`PRODUCTION REGISTER`, `GROUP: ${item.group}`, `DATE: ${item.date}`, `PROCESS: ${item.process}`, `MACHINE: ${item.machine}`, `JOB CARD: ${item.jobCard}`, `QTY: ${item.quantity}`];
  const stream = `BT /F1 14 Tf 50 750 Td ${lines.map((line, index) => `${index ? "0 -24 Td " : ""}(${line}) Tj`).join(" ")} ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((body, index) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${body}\nendobj\n`; });
  const startXref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  offsets.slice(1).forEach((offset) => { pdf += `${String(offset).padStart(10, "0")} 00000 n \n`; });
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${startXref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

await mkdir(target, { recursive: true });
await Promise.all(cases.map((item) => writeFile(path.join(target, `${item.name}.pdf`), pdfFor(item))));
await writeFile(path.join(target, "cases.json"), JSON.stringify(cases, null, 2) + "\n");
console.log(`Generated ${cases.length} synthetic PDF fixtures in fixtures/pdf-extraction.`);
