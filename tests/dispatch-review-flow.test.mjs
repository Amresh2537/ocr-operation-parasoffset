import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const require = createRequire(import.meta.url);
const { transform, loadBindings } = require("next/dist/build/swc");
await loadBindings();
let active;
globalThis.__dispatchHooks = {
  useState: initial => active.useState(initial), useEffect: () => {}, useCallback: fn => fn, useMemo: fn => fn(),
};
let source = (await readFile(new URL("../src/components/DispatchDashboard.js", import.meta.url), "utf8"))
  .replace(/['"]@\/lib\/client-request.mjs['"]/g, JSON.stringify(new URL('../src/lib/client-request.mjs', import.meta.url).href))
  .replace('import { useCallback, useEffect, useMemo, useState } from "react";', 'const { useCallback, useEffect, useMemo, useState } = globalThis.__dispatchHooks;')
  .replace('import { useRouter } from "next/navigation";', 'const useRouter = () => ({});')
  .replace(/import (\w+) from ["'](?:@\/components\/[^"']+|next\/image)["'];/g, (_, name) => `const ${name} = '${name}';`)
  .replace('"@/lib/dispatch-pipeline.mjs"', JSON.stringify(new URL("../src/lib/dispatch-pipeline.mjs", import.meta.url).href));
const transformed = await transform(source, { filename: "DispatchDashboard.jsx", jsc: { target: "es2022", parser: { syntax: "ecmascript", jsx: true }, transform: { react: { runtime: "automatic" } } }, module: { type: "es6" } });
const compiled = transformed.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve("react/jsx-runtime")).href));
const Dashboard = (await import(`data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`)).default;
const originalFetch = globalThis.fetch;
after(() => { globalThis.fetch = originalFetch; delete globalThis.__dispatchHooks; });
const text = node => node == null ? "" : Array.isArray(node) ? node.map(text).join("") : typeof node !== "object" ? String(node) : text(node.props?.children);
const nodes = node => node == null || typeof node !== "object" ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
const row = id => ({ id, voucherNumber: `INV/${id}`, itemName: `Item ${id}`, processingState: "READY_TO_POST", version: 2, sourceAlterId: 1, challanNo: "77", jobReference: "100", serialReference: "", linkedDnNos: "", syncMode: "LIVE", quantity: 20 });
function harness({ reportOnly = false, outcome = "POSTED" } = {}) {
  let index = 0;
  const state = [], requests = [];
  let data = { configured: { writesEnabled: true }, stats: { states: {} }, connections: [], runs: [], commands: [], auditRows: [], reviewRows: [row("a"), row("b")].map(item => ({ ...item, reportOnly })), entryRows: [] };
  const context = { useState(initial) {
    const key = index++;
    if (!(key in state)) state[key] = initial?.reviewRows ? data : typeof initial === "function" ? initial() : initial;
    return [state[key], value => { state[key] = typeof value === "function" ? value(state[key]) : value; }];
  } };
  globalThis.fetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    requests.push({ url, body });
    if (body?.action === "post") data = { ...data, reviewRows: [{ ...data.reviewRows[0], processingState: outcome }, data.reviewRows[1]] };
    return Response.json(body ? { state: body.action === "post" ? outcome : "READY_TO_POST", version: 3 } : data);
  };
  const render = () => { active = context; index = 0; return Dashboard({ user: {} }); };
  const button = name => nodes(render()).find(node => node.type === "button" && text(node) === name);
  const open = async () => {
    const pipeline = nodes(render()).find(node => node.type === "DispatchPipeline");
    await pipeline.props.onReview("a");
  };
  return { render, button, open, requests };
}

test("write and next advances only after the server confirms a completed ERP outcome", async () => {
  const app = harness(); await app.open();
  await app.button("Write to ERP & next").props.onClick();
  assert.deepEqual(app.requests.filter(item => item.body).map(item => item.body.action), ["evaluate", "post"]);
  assert.equal(nodes(app.render()).find(node => node.type === "DispatchSource").props.lineId, "b");
  assert.ok(text(app.render()).includes("Dispatch verified in ERP"));
});

test("an uncertain write remains selected for verification rather than being marked done", async () => {
  const app = harness({ outcome: "VERIFICATION_REQUIRED" }); await app.open();
  await app.button("Write to ERP & next").props.onClick();
  assert.equal(nodes(app.render()).find(node => node.type === "DispatchSource").props.lineId, "a");
  assert.ok(app.button("Verify ERP outcome"));
});

test("report-only review never requests an ERP post and skip keeps the row pending", async () => {
  const app = harness({ reportOnly: true }); await app.open();
  await app.button("Save & recheck").props.onClick();
  assert.ok(app.requests.every(item => item.body?.action !== "post"));
  const before = app.requests.length;
  app.button("Skip for now").props.onClick();
  assert.equal(app.requests.length, before);
  assert.equal(nodes(app.render()).find(node => node.type === "DispatchSource").props.lineId, "b");
  assert.ok(text(app.render()).includes("This entry remains in the review queue"));
});
