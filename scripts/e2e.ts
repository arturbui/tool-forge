// End-to-end test: drives the real MCP server through an MCP client, using a throwaway registry.
// Needs the sandbox image (npm run sandbox:build). Run with: npm test
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { request } from "node:http";
import { computeMetrics, parseLog } from "../src/metrics.js";
import { createDashboardServer, displayPath, type MetricsResponse } from "../dashboard/server.js";
import { benchChecks, promptChecks } from "./e2e-bench.js";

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
const gap = async (decision: string, tools_considered: string[] = [], extra: Record<string, unknown> = {}) => {
  const r = await call("forge_report_gap", {
    task: "e2e task", missing_capability: "something the toolset lacks", decision, tools_considered, reason: "needed by the e2e test", ...extra,
  });
  return JSON.parse(text(r)).gap_id as string;
};
const readEvents = () => readFileSync(path.join(registry, "log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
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
  // ---------- gap logging: every draft needs a matching forge_report_gap ----------
  const slug = (code: string, gap_id?: string) =>
    call("forge_create_tool", { name: "slugify", description: "Turn text into a URL slug.", input_schema: schema, code, gap_id });
  const noGap = await slug(buggy);
  check("create_tool refused without a gap_id", !!noGap.isError && text(noGap).includes("forge_report_gap"), text(noGap));
  const composeGap = await gap("compose", ["word_count", "title_case"], { task_id: "task-7" });
  const skipGap = await gap("skip", [], { task_id: "task-7" });
  const wrongDecision = await slug(buggy, composeGap);
  check("create_tool refused with a wrong decision", !!wrongDecision.isError && text(wrongDecision).includes('needs a gap with decision "build"'), text(wrongDecision));
  check("create_tool refused with an unknown gap_id", text(await slug(buggy, "gap_nope")).includes("Unknown gap_id"));
  const emptyExtend = await call("forge_report_gap", { task: "add a flag", missing_capability: "more options", decision: "extend", tools_considered: [], reason: "needs a new flag" });
  check("extend and compose gaps must name tools", !!emptyExtend.isError && text(emptyExtend).includes("tools_considered"), text(emptyExtend));
  const gapEvents = readEvents().filter((e) => e.event === "gap_reported");
  check("compose and skip gaps logged, nothing built",
    gapEvents.length === 2 && gapEvents[0].gap_id === composeGap && gapEvents[0].decision === "compose"
    && gapEvents[0].tools_considered.join() === "word_count,title_case" && gapEvents[0].task_id === "task-7"
    && gapEvents[1].gap_id === skipGap && gapEvents[1].decision === "skip" && gapEvents[1].reason === "needed by the e2e test"
    && gapEvents[1].task === "e2e task" && gapEvents[1].missing_capability === "something the toolset lacks"
    && text(await call("forge_list", {})).includes("empty"), JSON.stringify(gapEvents));
  const slugGap = await gap("build");
  check("create draft", !(await slug(buggy, slugGap)).isError);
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
  check("fixed draft carries tests over", text(await slug(fixed, slugGap)).includes("Carried over 4"));
  const slugDrafts = readEvents().filter((e) => e.event === "draft_created" && e.tool === "slugify");
  check("fix drafts reuse the gap", slugDrafts.length === 2 && slugDrafts.every((e) => e.gap_id === slugGap), JSON.stringify(slugDrafts));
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
  check("a used gap can't start a new version", text(await slug(buggy, slugGap)).includes("already used"));
  check("a build gap can't start a new version of a published tool", text(await slug(buggy, await gap("build"))).includes('decision "extend"'));
  const wrongExtend = await slug(buggy, await gap("extend", ["word_count"]));
  check("extend refused if tools_considered lacks the tool", !!wrongExtend.isError && text(wrongExtend).includes('doesn\'t include "slugify"'), text(wrongExtend));
  check("extend gap naming the tool starts a new version", text(await slug(buggy, await gap("extend", ["slugify"]))).startsWith("Draft v3"));
  await call("forge_add_tests", { name: "slugify", tests: [1, 2, 3].map((n) => ({ ...tests[0], name: `basic ${n}` })) });
  await approve("slugify");
  const reg = await call("forge_publish", { name: "slugify" });
  check("regression tests block a worse v3", !!reg.isError && text(reg).includes("[regression v2]"));
  check("reserved names refused", !!(await call("forge_create_tool", { name: "forge_x", description: "reserved name", input_schema: schema, code: "x" })).isError);
  const net = `export default async function () { return (await fetch("https://example.com")).status; }`;
  await call("forge_create_tool", { name: "net_probe", description: "tries the network", input_schema: { type: "object" }, code: net, gap_id: await gap("build") });
  await call("forge_add_tests", { name: "net_probe", tests: [1, 2, 3].map((n) => ({ name: `t${n}`, input: {}, expect: 200 })) });
  await approve("net_probe");
  check("sandbox blocks network", !!(await call("forge_publish", { name: "net_probe" })).isError);
  const reviews = readFileSync(path.join(registry, "log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l))
    .filter((e) => e.event === "reviewed");
  check("reviewed events logged", reviews.length === 5 && reviews.filter((e) => !e.approved).length === 1
    && reviews.every((e) => e.tool && e.version && typeof e.notes === "string"));

  // ---------- librarian: similarity, deprecation ----------
  const publishNew = async (name: string, description: string, input_schema: object, code: string, t: object[]) => {
    await call("forge_create_tool", { name, description, input_schema, code, gap_id: await gap("build") });
    await call("forge_add_tests", { name, tests: t });
    await approve(name);
    return call("forge_publish", { name });
  };
  const dup = await publishNew("make_slug", "Convert text into a URL slug.", schema, fixed, tests);
  check("duplicate tool publishes (2nd new tool)", !dup.isError && !text(dup).includes("tool-librarian"), text(dup));
  const wc = `export default function (i: { text: string }) { return i.text.trim() ? i.text.trim().split(/\\s+/).length : 0; }`;
  const third = await publishNew("word_count", "Count the words in a piece of text, split on whitespace.", schema, wc,
    [{ name: "two", input: { text: "a b" }, expect: 2 }, { name: "empty", input: { text: " " }, expect: 0 }, { name: "one", input: { text: "x" }, expect: 1 }]);
  check("3rd new tool prompts a librarian sweep", !third.isError && text(third).includes("tool-librarian"), text(third));
  const sim = JSON.parse(text(await call("forge_find_similar", {})));
  check("find_similar flags the duplicate pair",
    sim.pairs.length === 1 && [sim.pairs[0].a, sim.pairs[0].b].sort().join() === "make_slug,slugify" && sim.pairs[0].reasons.length > 0,
    JSON.stringify(sim));
  check("find_similar scoped to one tool", text(await call("forge_find_similar", { name: "word_count" })).includes("No likely overlaps"));
  check("deprecation refused: missing replacement",
    text(await call("forge_deprecate", { name: "make_slug", reason: "slugify does the same", replaced_by: ["no_such_tool"] })).includes("does not exist"));
  check("deprecation refused: unpublished replacement",
    text(await call("forge_deprecate", { name: "make_slug", reason: "slugify does the same", replaced_by: ["net_probe"] })).includes("not published"));
  check("deprecation refused: tool never published",
    !!(await call("forge_deprecate", { name: "net_probe", reason: "never worked anyway", replaced_by: ["slugify"] })).isError);
  const changesBefore = listChanged;
  const dep = await call("forge_deprecate", {
    name: "make_slug", reason: "slugify passes every make_slug test", replaced_by: ["slugify"], deprecated_by: "tool-librarian",
  });
  check("deprecation accepted", !dep.isError, text(dep));
  await new Promise((r) => setTimeout(r, 200));
  check("deprecation sends list_changed", listChanged > changesBefore);
  const names = (await client.listTools()).tools.map((t) => t.name);
  check("deprecated tool hidden from tool list", !names.includes("make_slug") && names.includes("slugify"));
  check("deprecated tool hidden from forge_list", !text(await call("forge_list", {})).includes("make_slug"));
  const withDep = text(await call("forge_list", { include_deprecated: true }));
  check("include_deprecated shows it, with replacement", withDep.includes("make_slug") && withDep.includes('"tool-librarian"'));
  const old = await call("forge_run", { name: "make_slug", input: { text: " A  b " } });
  check("forge_run still works on a deprecated tool", !old.isError && text(old) === "a-b" && old.content[1]?.text.includes("slugify"));
  check("no new drafts of a deprecated tool",
    text(await call("forge_create_tool", { name: "make_slug", description: "Convert text into a URL slug.", input_schema: schema, code: fixed })).includes("deprecated"));
  const log = readFileSync(path.join(registry, "log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const depEv = log.filter((e) => e.event === "deprecated");
  check("deprecated event logged", depEv.length === 1 && depEv[0].tool === "make_slug" && depEv[0].by === "tool-librarian"
    && depEv[0].replaced_by.join() === "slugify" && log.some((e) => e.event === "call" && e.tool === "make_slug" && e.deprecated === true));

  // ---------- forge_add_tests: append by default, explicit replace, no silent test loss ----------
  const tc = `export default function (i: { text: string }): string {
  if (typeof i?.text !== "string") throw new Error("text must be a string");
  return i.text.toLowerCase().replace(/\\b\\w/g, (c) => c.toUpperCase());
}`;
  const T = {
    t1: { name: "t1", input: { text: "hello world" }, expect: "Hello World" },
    t2: { name: "t2", input: { text: "a" }, expect: "A" },
    t3: { name: "t3", input: { text: "" }, expect: "" },
    t4: { name: "t4", input: {}, expectError: true },
    t5: { name: "t5", input: { text: "ABC def" }, expect: "Abc Def" },
    t6: { name: "t6", input: { text: "x-ray" }, expect: "X-Ray" },
  };
  await call("forge_create_tool", { name: "title_case", description: "Capitalize the first letter of every word.", input_schema: schema, code: tc, gap_id: await gap("build") });
  const first = text(await call("forge_add_tests", { name: "title_case", tests: [T.t1, T.t2, T.t3] }));
  const second = text(await call("forge_add_tests", { name: "title_case", tests: [T.t4, T.t5] }));
  check("two add_tests calls append", first.startsWith("Draft v1 now has 3 tests (3 added, 0 replaced)")
    && second.startsWith("Draft v1 now has 5 tests (2 added, 0 replaced)"), second);
  const dupName = await call("forge_add_tests", { name: "title_case", tests: [{ ...T.t6, name: "t2" }] });
  const draftTests = () => call("forge_inspect", { name: "title_case" }).then((r) => JSON.parse(text(r)).draft.tests as { name: string }[]);
  check("duplicate test name refused on append, nothing saved",
    !!dupName.isError && text(dupName).includes('"t2"') && (await draftTests()).length === 5, text(dupName));
  // Simulate the old bug: tests vanish without an explicit replace (e.g. the file is overwritten).
  writeFileSync(path.join(registry, "title_case", "v1", "tests.json"), JSON.stringify([T.t1, T.t2, T.t3]));
  await approve("title_case");
  const shrunk = await call("forge_publish", { name: "title_case" });
  check("publish blocked when tests dropped without forge_remove_tests", !!shrunk.isError && text(shrunk).includes("had 5 earlier"), text(shrunk));
  const t2fixed = { name: "t2", input: { text: "b" }, expect: "B" };
  const rep = text(await call("forge_add_tests", { name: "title_case", mode: "replace", tests: [t2fixed, T.t5, T.t6] }));
  const afterRep = await draftTests() as { name: string; input: { text: string } }[];
  check("replace overwrites same-named tests and deletes nothing", rep.startsWith("Draft v1 now has 5 tests (2 added, 1 replaced)")
    && afterRep.map((t) => t.name).join() === "t1,t2,t3,t5,t6" && afterRep[1].input.text === "b", rep);
  const unknownRm = await call("forge_remove_tests", { name: "title_case", test_names: ["t3", "nope"], reason: "testing unknown names" });
  check("remove_tests refuses unknown names, removes nothing",
    !!unknownRm.isError && text(unknownRm).includes('"nope"') && (await draftTests()).length === 5, text(unknownRm));
  const rm = text(await call("forge_remove_tests", { name: "title_case", test_names: ["t3"], reason: "empty input is out of scope for this spec" }));
  check("remove_tests removes named tests", rm.includes("It now has 4 tests") && (await draftTests()).map((t) => t.name).join() === "t1,t2,t5,t6", rm);
  const removedEv = readFileSync(path.join(registry, "log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l))
    .filter((e) => e.event === "tests_removed");
  check("remove_tests logs tests_removed with the reason", removedEv.length === 1 && removedEv[0].tool === "title_case"
    && removedEv[0].removed.join() === "t3" && removedEv[0].before === 5 && removedEv[0].after === 4
    && removedEv[0].reason.includes("out of scope"), JSON.stringify(removedEv));
  const afterRemove = await call("forge_publish", { name: "title_case" });
  check("explicit removal allows publishing with fewer tests than before", !afterRemove.isError, text(afterRemove));
  const agentTools = (file: string) => /^tools:(.*)$/m.exec(readFileSync(path.join("playground", ".claude", "agents", file), "utf8"))![1];
  check("only the main agent can remove tests", ["tool-tester.md", "tool-builder.md", "tool-reviewer.md", "tool-librarian.md"]
    .every((f) => !agentTools(f).includes("forge_remove_tests") && !/mcp__forge\s*(,|$)/.test(agentTools(f))));
  check("only the main agent can report gaps", ["tool-tester.md", "tool-builder.md", "tool-reviewer.md", "tool-librarian.md"]
    .every((f) => !agentTools(f).includes("forge_report_gap")));
  const tcExtend = await gap("extend", ["title_case"]);
  await call("forge_create_tool", { name: "title_case", description: "Capitalize the first letter of every word.", input_schema: schema, code: tc, gap_id: tcExtend });
  await call("forge_add_tests", { name: "title_case", tests: [T.t1, T.t2, T.t5, T.t6] });
  await call("forge_create_tool", { name: "title_case", description: "Capitalize the first letter of every word.", input_schema: schema, code: tc, gap_id: tcExtend });
  writeFileSync(path.join(registry, "title_case", "v3", "tests.json"), JSON.stringify([T.t1, T.t2, T.t5]));
  await approve("title_case");
  const carried = await call("forge_publish", { name: "title_case" });
  check("fix drafts inherit the test high-water mark", !!carried.isError && text(carried).includes("had 4 earlier"), text(carried));
  // 11 gaps: build 6 (slugify, a refused one, net_probe, make_slug, word_count, title_case), extend 3, compose 1, skip 1.
  // Only slugify, make_slug, word_count and title_case became new tools, so 7 of 11 didn't.
  const stats = execFileSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", "scripts/stats.ts"], { env, encoding: "utf8" });
  check("stats shows the gap decision breakdown", /Gaps reported:\s+11 \(build 6, extend 3, compose 1, skip 1\)/.test(stats)
    && /Gaps without a new tool: 7\/11 \(64%\)/.test(stats), stats);

  // ---------- metrics module (src/metrics.ts): pure, so fed synthetic logs directly ----------
  const ev = (event: string, extra: Record<string, unknown> = {}, ts = "2026-01-01T00:00:00.000Z") => ({ ts, event, ...extra });
  const zero = computeMetrics([]);
  check("metrics: empty log gives zeros and no rates", zero.events === 0 && zero.tools.active === 0 && zero.publish.rate === null
    && zero.calls.rate === null && zero.gaps.withoutNewToolRate === null && zero.firstTs === null && zero.toolCount.length === 0);
  const parsed = parseLog('{"ts":"t","event":"call","tool":"a","ok":true}\r\n\nnot json\n{"event":"no ts"}\n[1]\n{"ts":"t2","event":"x"}');
  check("metrics: parseLog skips bad lines, ignores blank ones", parsed.events.length === 2 && parsed.skipped === 3 && parseLog("").events.length === 0);
  // Old log: no new_tool, no gap_id. First publish of a tool is its birth; a later one is a new version.
  const oldLog = computeMetrics([
    ev("draft_created", { tool: "a", version: 1 }), ev("reviewed", { tool: "a", version: 1, approved: false }),
    ev("draft_created", { tool: "a", version: 2 }), ev("publish_failed", { tool: "a", version: 2, passed: 2, total: 3 }),
    ev("draft_created", { tool: "a", version: 3 }), ev("published", { tool: "a", version: 3 }),
    ev("published", { tool: "b", version: 1 }), ev("published", { tool: "a", version: 4 }),
    ev("deprecated", { tool: "b", version: 1 }), ev("call", { tool: "b", ok: true, deprecated: true }), ev("call", { tool: "a", ok: false }),
    ev("some_future_event", { tool: "a" }),
  ]);
  check("metrics: births and versions inferred without new_tool",
    oldLog.timeline.filter((e) => e.kind === "born").map((e) => e.tool).join() === "a,b" && oldLog.timeline.filter((e) => e.kind === "version").length === 1);
  check("metrics: deprecation takes one away from the tool count",
    oldLog.tools.active === 1 && oldLog.tools.published === 2 && oldLog.tools.deprecated === 1 && oldLog.toolCount.map((p) => p.active).join() === "1,2,1");
  check("metrics: publish success counts publish events, not unique tools",
    oldLog.publish.attempts === 4 && oldLog.publish.published === 3 && oldLog.publish.rate === 0.75 && oldLog.publish.series.at(-1)?.rate === 0.75);
  check("metrics: fix rounds are failures plus rejections before each publish",
    oldLog.fixRounds.map((f) => `${f.tool}${f.version}:${f.rejectedReviews}+${f.failedPublishes}`).join() === "a3:1+1,b1:0+0,a4:0+0");
  check("metrics: usage per tool with success rate and deprecated flag",
    oldLog.usage.length === 2 && oldLog.usage.some((u) => u.tool === "b" && u.deprecated && u.rate === 1) && oldLog.usage.some((u) => u.tool === "a" && u.failed === 1 && u.rate === 0));
  check("metrics: logs without gap events report no gap share", oldLog.gaps.total === 0 && oldLog.gaps.withoutNewToolRate === null);
  const partial = computeMetrics([ev("published", { tool: "c", version: 2, new_tool: false }), ev("publish_failed", { tool: "d", version: 1 })]);
  check("metrics: a log starting mid-run still counts tools it only sees as v2",
    partial.tools.active === 1 && partial.timeline[0].kind === "version" && partial.fixRounds.some((f) => f.tool === "d" && !f.published && f.rounds === 1));
  const real = computeMetrics(readEvents());
  check("metrics: this run's log", real.gaps.total === 11 && real.gaps.withoutNewTool === 7 && real.gaps.byDecision.compose === 1
    && real.tools.deprecated === 1 && real.usage.some((u) => u.tool === "make_slug" && u.deprecated)
    && real.publish.failed === readEvents().filter((e) => e.event === "publish_failed").length
    && real.fixRounds.some((f) => f.tool === "slugify" && f.rejectedReviews === 1 && f.failedPublishes === 1), JSON.stringify(real.gaps));
  const sample = computeMetrics(parseLog(readFileSync(path.join("dashboard", "sample-log.jsonl"), "utf8")).events);
  check("sample log exercises every panel", (["build", "extend", "compose", "skip"] as const).every((d) => sample.gaps.byDecision[d] > 0)
    && sample.publish.failed > 0 && sample.reviews.rejected > 0 && sample.draftsRejected > 0 && sample.tools.deprecated > 0
    && sample.fixRounds.some((f) => !f.published) && sample.usage.some((u) => u.failed > 0));

  // ---------- dashboard server: fixed routes only ----------
  const serve = async (logFile: string, isSample: boolean) => {
    const srv = createDashboardServer({ logFile, sample: isSample });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    return { srv, base: `http://127.0.0.1:${(srv.address() as { port: number }).port}` };
  };
  // fetch() normalizes "..", so send raw paths over http.request to test what the server really does with them.
  const rawGet = (base: string, p: string, method = "GET") => new Promise<number>((resolve, reject) => {
    const u = new URL(base);
    const r = request({ host: u.hostname, port: u.port, path: p, method }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    r.on("error", reject);
    r.end();
  });
  const dash = await serve(path.join(registry, "log.jsonl"), false);
  try {
    const page = await fetch(dash.base + "/");
    check("dashboard serves the page", page.status === 200 && (page.headers.get("content-type") ?? "").startsWith("text/html")
      && (await page.text()).includes("tool-forge") && (page.headers.get("content-security-policy") ?? "").includes("default-src 'none'"));
    const api = (await (await fetch(dash.base + "/api/metrics?x=1")).json()) as MetricsResponse;
    check("dashboard /api/metrics reads FORGE_REGISTRY's log", !api.source.sample && api.source.exists && api.metrics.gaps.total === 11
      && api.metrics.events === readEvents().length);
    const raw = JSON.stringify(api);
    check("dashboard shows no absolute local paths", api.source.logFile === `…/${path.basename(registry)}/log.jsonl`
      && !raw.includes(tmpdir().replace(/\\/g, "\\\\")) && !raw.includes(tmpdir()) && !raw.includes(process.cwd().replace(/\\/g, "\\\\"))
      && displayPath(path.resolve("registry", "log.jsonl")) === "registry/log.jsonl", api.source.logFile);
    const statuses = await Promise.all(["/index.html", "/server.ts", "/../package.json", "/..%2f..%2fpackage.json", "/api/metrics/x", "/sample-log.jsonl", "//etc/passwd"]
      .map((p) => rawGet(dash.base, p)));
    check("dashboard 404s every other path", statuses.every((st) => st === 404), statuses.join());
    check("dashboard 404s other methods", (await rawGet(dash.base, "/api/metrics", "POST")) === 404);
  } finally {
    dash.srv.close();
  }
  const missing = await serve(path.join(registry, "no-such-dir", "log.jsonl"), false);
  try {
    const api = (await (await fetch(missing.base + "/api/metrics")).json()) as MetricsResponse;
    check("dashboard copes with a missing log", !api.source.exists && api.metrics.events === 0);
  } finally {
    missing.srv.close();
  }
  const demo = await serve(path.resolve("dashboard", "sample-log.jsonl"), true);
  try {
    const api = (await (await fetch(demo.base + "/api/metrics")).json()) as MetricsResponse;
    const html = await (await fetch(demo.base + "/")).text();
    check("sample mode is flagged for the banner", api.source.sample && api.metrics.gaps.total > 0 && html.includes("SAMPLE DATA")
      && api.source.logFile === "dashboard/sample-log.jsonl", api.source.logFile);
    check("dashboard page has the per-task benchmark panel", html.includes('id="c-tasks"') && html.includes("function chartTasks") && Array.isArray(api.metrics.tasks));
  } finally {
    demo.srv.close();
  }
  // ---------- benchmark: grader, task file, invocation, report (no Claude calls) ----------
  benchChecks(check);
  promptChecks(check);
  console.log(`\nAll ${step} checks passed.`);
} finally {
  await client.close();
  rmSync(registry, { recursive: true, force: true });
}
