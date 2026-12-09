// End-to-end test: drives the real MCP server through an MCP client, using a throwaway registry.
// Needs the sandbox image (npm run sandbox:build). Run with: npm test
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";

const registry = mkdtempSync(path.join(tmpdir(), "forge-e2e-"));
const env = Object.fromEntries(Object.entries({ ...process.env, FORGE_REGISTRY: registry })
  .filter((e): e is [string, string] => e[1] !== undefined));
const client = new Client({ name: "e2e", version: "1" });
let listChanged = 0;
client.setNotificationHandler(ToolListChangedNotificationSchema, () => { listChanged++; });
await client.connect(new StdioClientTransport({ command: "node", args: ["dist/server.js"], env }));

type R = { isError?: boolean; content: { text: string }[] };
const call = async (name: string, args: Record<string, unknown>) =>
  (await client.callTool({ name, arguments: args })) as unknown as R;
const text = (r: R) => r.content[0].text;
const approve = async (name: string) => {
  await call("forge_inspect", { name });
  return call("forge_review", { name, approved: true, notes: "pure, general, no I/O" });
};
let step = 0;
const check = (label: string, cond: boolean, detail = "") => {
  step++;
  assert.ok(cond, `${label} ${detail}`);
  console.log(`ok ${step} - ${label}`);
};

const schema = { type: "object", properties: { text: { type: "string" } }, required: ["text"] };
const tests = [
  { name: "basic", input: { text: "Hello World" }, expect: "hello-world" },
  { name: "trim", input: { text: "  Hi  " }, expect: "hi" },
  { name: "diacritics", input: { text: "Ąžuolas" }, expect: "azuolas" },
  { name: "bad input", input: {}, expectError: true },
];
const buggy = `export default function (i: { text: string }): string { return i.text.toLowerCase().replace(/[^a-z0-9]+/g, "-"); }`;
const fixed = `export default function (i: { text: string }): string {
  if (typeof i?.text !== "string") throw new Error("text must be a string");
  return i.text.normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}`;

try {
  check("empty registry", text(await call("forge_list", {})).includes("empty"));
  check("create draft", !(await call("forge_create_tool", { name: "slugify", description: "Turn text into a URL slug.", input_schema: schema, code: buggy })).isError);
  check("publish refused without tests", !!(await call("forge_publish", { name: "slugify" })).isError);
  check("add tests", !(await call("forge_add_tests", { name: "slugify", tests })).isError);
  check("publish refused without review", text(await call("forge_publish", { name: "slugify" })).includes("has not been reviewed"));
  check("review refused before inspect", text(await call("forge_review", { name: "slugify", approved: true, notes: "looks fine" })).includes("forge_inspect"));
  await call("forge_inspect", { name: "slugify" });
  check("review needs notes", !!(await call("forge_review", { name: "slugify", approved: true, notes: "" })).isError);
  check("rejecting review recorded", !(await call("forge_review", { name: "slugify", approved: false, notes: "strips diacritics wrongly" })).isError);
  check("draft_review shown in forge_list", text(await call("forge_list", {})).includes('"draft_review": "changes_requested"'));
  const blocked = await call("forge_publish", { name: "slugify" });
  check("rejected review blocks publish", !!blocked.isError && text(blocked).includes("strips diacritics wrongly"));
  check("approving review recorded", !(await call("forge_review", { name: "slugify", approved: true, notes: "pure, no I/O" })).isError);
  check("buggy draft fails", !!(await call("forge_publish", { name: "slugify" })).isError);
  check("fixed draft carries tests over", text(await call("forge_create_tool", { name: "slugify", description: "Turn text into a URL slug.", input_schema: schema, code: fixed })).includes("Carried over 4"));
  check("new draft needs a new review", text(await call("forge_publish", { name: "slugify" })).includes("has not been reviewed"));
  await approve("slugify");
  const pub = await call("forge_publish", { name: "slugify" });
  check("fixed draft publishes", !pub.isError, text(pub));
  await new Promise((r) => setTimeout(r, 200));
  check("list_changed sent", listChanged >= 1);
  check("tool appears in list", (await client.listTools()).tools.some((t) => t.name === "slugify"));
  check("direct call works", text(await call("slugify", { text: "Ąžuolas & Beržas: 2026" })) === "azuolas-berzas-2026");
  check("forge_run works", text(await call("forge_run", { name: "slugify", input: { text: " A  b " } })) === "a-b");
  // v3 that breaks v2 behaviour must be blocked by regression tests
  await call("forge_create_tool", { name: "slugify", description: "Turn text into a URL slug.", input_schema: schema, code: buggy });
  await call("forge_add_tests", { name: "slugify", tests: tests.slice(0, 1).concat(tests.slice(0, 1), tests.slice(0, 1)) });
  await approve("slugify");
  const reg = await call("forge_publish", { name: "slugify" });
  check("regression tests block a worse v3", !!reg.isError && text(reg).includes("[regression v2]"));
  check("reserved names refused", !!(await call("forge_create_tool", { name: "forge_x", description: "reserved name", input_schema: schema, code: "x" })).isError);
  const net = `export default async function () { return (await fetch("https://example.com")).status; }`;
  await call("forge_create_tool", { name: "net_probe", description: "tries the network", input_schema: { type: "object" }, code: net });
  await call("forge_add_tests", { name: "net_probe", tests: [1, 2, 3].map((n) => ({ name: `t${n}`, input: {}, expect: 200 })) });
  await approve("net_probe");
  check("sandbox blocks network", !!(await call("forge_publish", { name: "net_probe" })).isError);
  const reviews = readFileSync(path.join(registry, "log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l))
    .filter((e) => e.event === "reviewed");
  check("reviewed events logged", reviews.length === 5 && reviews.filter((e) => !e.approved).length === 1
    && reviews.every((e) => e.tool && e.version && typeof e.notes === "string"));
  console.log(`\nAll ${step} checks passed.`);
} finally {
  await client.close();
  rmSync(registry, { recursive: true, force: true });
}
