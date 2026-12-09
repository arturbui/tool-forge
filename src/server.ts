#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  NAME_RE, createDraft, getCode, getMeta, getTests, listTools, logEvent, readLog, saveMeta, saveTests, type Review,
} from "./registry.js";
import { runInSandbox, type TestCase } from "./sandbox.js";
import { findSimilar, type ToolProfile } from "./similarity.js";

// Never write to stdout in an MCP stdio server: it's the protocol channel. Log to stderr.
const log = (...a: unknown[]) => console.error("[forge]", ...a);

// ---------- Meta-tools: how the agent grows its own toolset ----------

const META_TOOLS = [
  {
    name: "forge_list",
    description:
      "List every tool in the forge registry with status, version, usage and failure counts. Call this BEFORE building anything: reuse or combine existing tools when possible. Deprecated tools are hidden unless include_deprecated is true.",
    inputSchema: {
      type: "object",
      properties: { include_deprecated: { type: "boolean", description: "Also list deprecated tools. Default false." } },
    },
  },
  {
    name: "forge_inspect",
    description: "Show a tool's source code, tests and last test report (published and draft versions).",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  },
  {
    name: "forge_create_tool",
    description:
      "Create a new tool, or a new draft version of an existing one. `code` is a TypeScript module whose default export is a pure function (input) => output. No imports of fs/net/child_process: the sandbox has no network and no writable disk. Only erasable TS syntax (no enums/namespaces). The input object matches `input_schema`; the output must be JSON-serializable.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "snake_case, 3-41 chars, must not start with forge_" },
        description: { type: "string", description: "What the tool does, when to use it, and what it returns." },
        input_schema: { type: "object", description: "JSON Schema (type: object) for the tool's input." },
        code: { type: "string" },
      },
      required: ["name", "description", "input_schema", "code"],
    },
  },
  {
    name: "forge_add_tests",
    description:
      "Add test cases to a tool's current draft. By default (mode \"append\") the tests are ADDED to the draft's existing tests, and a test whose name already exists is refused. mode \"replace\" overwrites the existing tests that have the same names (to correct a wrong test) and adds any new ones; it never deletes a test. Removing tests is a separate, logged step (forge_remove_tests). The reply states the draft's test count and lists its test names. The draft needs at least 3 tests in total to publish. Each test: {name, input, expect} for an exact deep-equal result, or {name, input, expectError: true}.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        mode: {
          type: "string",
          enum: ["append", "replace"],
          description: 'Default "append": add to the existing tests. "replace": overwrite same-named tests, add the rest, delete nothing.',
        },
        tests: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              input: {},
              expect: {},
              expectError: { type: "boolean" },
            },
            required: ["name", "input"],
          },
        },
      },
      required: ["name", "tests"],
    },
  },
  {
    name: "forge_remove_tests",
    description:
      "Delete named tests from a tool's current draft, with a reason (logged). For the main agent only, when a test contradicts the spec or tests something out of scope; to correct a test, prefer forge_add_tests mode \"replace\". This is the only way to lower the draft's test count: forge_publish refuses a draft that lost tests any other way.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        test_names: { type: "array", items: { type: "string" }, minItems: 1 },
        reason: { type: "string", description: "Why these tests should go." },
      },
      required: ["name", "test_names", "reason"],
    },
  },
  {
    name: "forge_review",
    description:
      "Record a code review of a tool's current draft: approved, or changes requested with notes. Only accepted after the draft's code has been read with forge_inspect. forge_publish requires an approved review of the current draft; a new draft needs a new review.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        approved: { type: "boolean" },
        notes: { type: "string", description: "Findings: what was checked, and for a rejection, what must change." },
      },
      required: ["name", "approved", "notes"],
    },
  },
  {
    name: "forge_publish",
    description:
      "Requires an approved forge_review of the current draft. Runs the draft's tests (plus the previous version's tests, as regression tests) in the Docker sandbox. If all pass, the draft goes live as a callable tool. Otherwise returns the failure report and the draft stays a draft.",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  },
  {
    name: "forge_reject",
    description: "Abandon a tool's current draft, with a reason (kept in the log).",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" }, reason: { type: "string" } },
      required: ["name", "reason"],
    },
  },
  {
    name: "forge_find_similar",
    description:
      "Find published tools that likely overlap, by comparing names, descriptions and input schemas (a heuristic, not proof). Returns `pairs` (two tools that look alike, with a score and reasons) and `compositions` (a tool whose job looks covered by chaining two others). Give `name` to only check one tool (it may be a draft). Confirm any overlap by inspecting the tools' tests before acting.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Only report overlaps involving this tool." },
        min_score: { type: "number", minimum: 0, maximum: 1, description: "Pair score threshold. Default 0.25." },
      },
    },
  },
  {
    name: "forge_deprecate",
    description:
      "Retire a published tool in favour of one or more published replacements. The tool disappears from the tool list and forge_list, but stays callable through forge_run so old logs keep their meaning. Refused if any replacement doesn't exist, isn't published, or is itself deprecated. Any open draft of the tool is rejected.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        reason: { type: "string", description: "Why the replacements fully cover this tool." },
        replaced_by: { type: "array", items: { type: "string" }, minItems: 1 },
        deprecated_by: { type: "string", description: 'Who is deprecating it, e.g. "tool-librarian". Default "unspecified".' },
      },
      required: ["name", "reason", "replaced_by"],
    },
  },
  {
    name: "forge_run",
    description:
      "Call a published tool by name, including a deprecated one. Use this if a freshly published tool doesn't appear in your tool list yet.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" }, input: { type: "object" } },
      required: ["name", "input"],
    },
  },
] as const;

const META_NAMES = new Set<string>(META_TOOLS.map((t) => t.name));

const Name = z.string().regex(NAME_RE, "name must be snake_case, 3-41 chars");
const Tests = z
  .array(
    z.object({
      name: z.string().min(1),
      input: z.unknown(),
      expect: z.unknown().optional(),
      expectError: z.boolean().optional(),
    }),
  )
  .min(1, "give at least one test")
  .max(50);
const MAX_TESTS = 200;

// ---------- helpers ----------

type Reply = { content: { type: "text"; text: string }[]; isError?: boolean };
const ok = (data: unknown): Reply => ({
  content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }],
});
const fail = (msg: string, data?: unknown): Reply => ({
  content: [{ type: "text", text: data === undefined ? msg : `${msg}\n${JSON.stringify(data, null, 2)}` }],
  isError: true,
});

const reviewState = (r: Review | undefined) => (!r ? "pending" : r.approved ? "approved" : "changes_requested");

async function requireMeta(name: string) {
  const meta = await getMeta(name);
  if (!meta) throw new Error(`No tool named "${name}". Use forge_list to see what exists.`);
  return meta;
}

async function callPublished(name: string, input: unknown): Promise<Reply> {
  const meta = await requireMeta(name);
  if (meta.published === null) return fail(`"${name}" has no published version yet.`);
  const code = await getCode(name, meta.published);
  const res = await runInSandbox({ mode: "run", code, input });
  meta.calls += 1;
  if (!res.ok) meta.failures += 1;
  await saveMeta(meta);
  await logEvent("call", {
    tool: name, version: meta.published, ok: res.ok, error: res.error, ...(meta.deprecated ? { deprecated: true } : {}),
  });
  const reply = res.ok ? ok(res.result) : fail(`Tool "${name}" failed: ${res.error}`);
  if (meta.deprecated) {
    reply.content.push({
      type: "text",
      text: `Note: "${name}" is deprecated (${meta.deprecated.reason}). Use ${meta.deprecated.replacedBy.join(" + ")} instead.`,
    });
  }
  return reply;
}

const LIBRARIAN_EVERY = 3;

/** New tools published since the last full forge_find_similar sweep. */
async function newToolsSinceSweep() {
  const events = await readLog();
  let n = 0;
  for (const e of events) {
    if (e.event === "similarity_checked" && e.scope === "all") n = 0;
    else if (e.event === "published" && e.new_tool === true) n++;
  }
  return n;
}

async function similarityProfiles(focus?: string): Promise<ToolProfile[]> {
  const tools = await listTools();
  const profiles = tools
    .filter((m) => m.published !== null && !m.deprecated)
    .map((m) => ({ name: m.name, description: m.versions[m.published!].description, inputSchema: m.versions[m.published!].inputSchema }));
  // A focus tool that only exists as a draft is compared too, so overlap can be caught before publishing.
  const f = focus ? tools.find((m) => m.name === focus) : undefined;
  if (f && !profiles.some((p) => p.name === f.name) && f.draft !== null && !f.deprecated) {
    profiles.push({ name: f.name, description: f.versions[f.draft].description, inputSchema: f.versions[f.draft].inputSchema });
  }
  return profiles;
}

// ---------- meta-tool handlers ----------

async function handleMeta(tool: string, args: Record<string, unknown>, server: Server): Promise<Reply> {
  switch (tool) {
    case "forge_list": {
      const includeDeprecated = z.boolean().optional().parse(args.include_deprecated) ?? false;
      const all = await listTools();
      const tools = includeDeprecated ? all : all.filter((m) => !m.deprecated);
      const hidden = all.length - tools.length;
      if (tools.length === 0) {
        return ok("The registry is empty. No tools have been built yet." + (hidden ? ` (${hidden} deprecated tools hidden.)` : ""));
      }
      const list = tools.map((m) => {
        const v = m.versions[m.published ?? m.draft ?? 0];
        return {
          name: m.name,
          description: v?.description,
          published_version: m.published,
          open_draft: m.draft,
          draft_review: m.draft === null ? undefined : reviewState(m.versions[m.draft].review),
          deprecated: m.deprecated ? { reason: m.deprecated.reason, replaced_by: m.deprecated.replacedBy, by: m.deprecated.by } : undefined,
          calls: m.calls,
          failures: m.failures,
        };
      });
      return ok(hidden ? { tools: list, deprecated_hidden: hidden } : list);
    }

    case "forge_find_similar": {
      const a = z.object({ name: Name.optional(), min_score: z.number().min(0).max(1).optional() }).parse(args);
      if (a.name) await requireMeta(a.name);
      const result = findSimilar(await similarityProfiles(a.name), { name: a.name, minScore: a.min_score });
      await logEvent("similarity_checked", {
        scope: a.name ?? "all", pairs: result.pairs.length, compositions: result.compositions.length,
      });
      if (!result.pairs.length && !result.compositions.length) return ok("No likely overlaps found.");
      return ok({ ...result, note: "Heuristic only. Compare the tools' tests before deprecating anything." });
    }

    case "forge_deprecate": {
      const a = z
        .object({
          name: Name,
          reason: z.string().trim().min(10, "explain why the replacements cover this tool"),
          replaced_by: z.array(Name).min(1, "name at least one replacement"),
          deprecated_by: z.string().trim().min(1).max(60).optional(),
        })
        .parse(args);
      const meta = await requireMeta(a.name);
      if (meta.deprecated) return fail(`"${a.name}" is already deprecated.`);
      if (meta.published === null) return fail(`"${a.name}" was never published; use forge_reject for an unpublished draft.`);
      const replacements = [...new Set(a.replaced_by)];
      for (const r of replacements) {
        if (r === a.name) return fail(`"${a.name}" cannot replace itself.`);
        const rm = await getMeta(r);
        if (!rm) return fail(`Replacement "${r}" does not exist.`);
        if (rm.published === null) return fail(`Replacement "${r}" is not published.`);
        if (rm.deprecated) return fail(`Replacement "${r}" is itself deprecated.`);
      }
      if (meta.draft !== null) {
        const d = meta.draft;
        meta.versions[d].status = "rejected";
        meta.versions[d].rejectReason = "tool deprecated";
        meta.draft = null;
        await logEvent("rejected", { tool: a.name, version: d, reason: "tool deprecated" });
      }
      const by = a.deprecated_by ?? "unspecified";
      meta.versions[meta.published].status = "deprecated";
      meta.deprecated = { at: new Date().toISOString(), by, reason: a.reason, replacedBy: replacements, version: meta.published };
      await saveMeta(meta);
      await logEvent("deprecated", { tool: a.name, version: meta.published, by, reason: a.reason, replaced_by: replacements });
      await server.sendToolListChanged().catch(() => {});
      return ok(`Deprecated "${a.name}" in favour of ${replacements.join(" + ")}. It is hidden from the tool list but still callable through forge_run.`);
    }

    case "forge_inspect": {
      const name = Name.parse(args.name);
      const meta = await requireMeta(name);
      const show = async (v: number | null) =>
        v === null ? null : { ...meta.versions[v], code: await getCode(name, v), tests: await getTests(name, v) };
      const result = {
        name, deprecated: meta.deprecated, published: await show(meta.published), draft: await show(meta.draft),
      };
      if (meta.draft !== null && !meta.versions[meta.draft].inspectedAt) {
        meta.versions[meta.draft].inspectedAt = new Date().toISOString();
        await saveMeta(meta);
      }
      return ok(result);
    }

    case "forge_review": {
      const a = z
        .object({ name: Name, approved: z.boolean(), notes: z.string().trim().min(3, "notes are required") })
        .parse(args);
      const meta = await requireMeta(a.name);
      const v = meta.draft;
      if (v === null) return fail(`"${a.name}" has no open draft to review.`);
      if (!meta.versions[v].inspectedAt) {
        return fail(`Read draft v${v} of "${a.name}" with forge_inspect before reviewing it.`);
      }
      meta.versions[v].review = { approved: a.approved, notes: a.notes, reviewedAt: new Date().toISOString() };
      await saveMeta(meta);
      await logEvent("reviewed", { tool: a.name, version: v, approved: a.approved, notes: a.notes });
      return ok(
        a.approved
          ? `Approved draft v${v} of "${a.name}". It can now be published with forge_publish.`
          : `Changes requested on draft v${v} of "${a.name}". It cannot be published; the builder must submit a new draft.`,
      );
    }

    case "forge_create_tool": {
      const a = z
        .object({
          name: Name.refine((n) => !n.startsWith("forge_"), "names starting with forge_ are reserved"),
          description: z.string().min(10),
          input_schema: z.record(z.string(), z.unknown()).refine((s) => s.type === "object", 'input_schema must have type: "object"'),
          code: z.string().min(1).max(50_000),
        })
        .parse(args);
      const before = await getMeta(a.name);
      if (before?.deprecated) {
        return fail(`"${a.name}" is deprecated; improve ${before.deprecated.replacedBy.join(" or ")} instead.`);
      }
      const carriedTests = before?.draft != null ? await getTests(a.name, before.draft) : [];
      const carriedMax = before?.draft != null ? before.versions[before.draft].maxTests : undefined;
      const meta = await createDraft(a.name, a.description, a.input_schema, a.code);
      if (carriedTests.length) await saveTests(a.name, meta.draft!, carriedTests);
      // The high-water mark travels with the tests, so a fix draft can't quietly lose any either.
      const max = Math.max(carriedMax ?? 0, carriedTests.length);
      if (max > 0) {
        meta.versions[meta.draft!].maxTests = max;
        await saveMeta(meta);
      }
      await logEvent("draft_created", { tool: a.name, version: meta.draft });
      return ok(
        `Draft v${meta.draft} of "${a.name}" saved.` +
          (carriedTests.length
            ? ` Carried over ${carriedTests.length} tests from the previous draft. Call forge_publish to re-run them.`
            : " Next: tests must be added with forge_add_tests (by the tester, without seeing this code), then forge_publish."),
      );
    }

    case "forge_add_tests": {
      const name = Name.parse(args.name);
      const mode = z.enum(["append", "replace"]).optional().parse(args.mode) ?? "append";
      const tests = Tests.parse(args.tests) as TestCase[];
      for (const t of tests) {
        if (!t.expectError && !("expect" in t)) throw new Error(`Test "${t.name}" needs either expect or expectError: true`);
      }
      const dupInCall = tests.map((t) => t.name).filter((n, i, all) => all.indexOf(n) !== i);
      if (dupInCall.length) return fail(`Test names must be unique; repeated in this call: ${[...new Set(dupInCall)].join(", ")}`);
      const meta = await requireMeta(name);
      const v = meta.draft;
      if (v === null) return fail(`"${name}" has no open draft to attach tests to.`);

      const existing = await getTests(name, v);
      const existingNames = new Set(existing.map((t) => t.name));
      const clash = tests.filter((t) => existingNames.has(t.name)).map((t) => t.name);
      if (mode === "append" && clash.length) {
        return fail(
          `Draft v${v} already has tests named ${clash.map((n) => `"${n}"`).join(", ")}. Nothing was saved. ` +
            `Rename them, or use mode "replace" to overwrite those tests.`,
        );
      }
      // Neither mode ever deletes a test: replace overwrites same-named tests in place and adds the rest.
      const byName = new Map(tests.map((t) => [t.name, t]));
      const next = [...existing.map((t) => byName.get(t.name) ?? t), ...tests.filter((t) => !existingNames.has(t.name))];
      const added = tests.length - clash.length;
      if (next.length > MAX_TESTS) return fail(`A draft can have at most ${MAX_TESTS} tests; this call would make ${next.length}.`);

      await saveTests(name, v, next);
      const info = meta.versions[v];
      info.maxTests = Math.max(info.maxTests ?? 0, next.length);
      await saveMeta(meta);
      await logEvent("tests_added", {
        tool: name, version: v, count: tests.length, mode, total: next.length, added, replaced: clash.length,
        ...(clash.length ? { replaced_names: clash } : {}),
      });
      return ok(
        `Draft v${v} now has ${next.length} tests (${added} added, ${clash.length} replaced).\n` +
          `Tests: ${next.map((t) => t.name).join(" | ")}`,
      );
    }

    case "forge_remove_tests": {
      const a = z
        .object({
          name: Name,
          test_names: z.array(z.string().min(1)).min(1, "name at least one test to remove"),
          reason: z.string().trim().min(10, "explain why these tests should go"),
        })
        .parse(args);
      const meta = await requireMeta(a.name);
      const v = meta.draft;
      if (v === null) return fail(`"${a.name}" has no open draft.`);
      const existing = await getTests(a.name, v);
      const toRemove = new Set(a.test_names);
      const unknown = [...toRemove].filter((n) => !existing.some((t) => t.name === n));
      if (unknown.length) {
        return fail(`Draft v${v} has no tests named ${unknown.map((n) => `"${n}"`).join(", ")}. Nothing was removed.`);
      }
      const next = existing.filter((t) => !toRemove.has(t.name));
      await saveTests(a.name, v, next);
      // The only way to lower the high-water mark: a deliberate, logged removal with a reason.
      meta.versions[v].maxTests = next.length;
      await saveMeta(meta);
      await logEvent("tests_removed", {
        tool: a.name, version: v, before: existing.length, after: next.length, removed: [...toRemove], reason: a.reason,
      });
      return ok(
        `Removed ${toRemove.size} tests from draft v${v} of "${a.name}". It now has ${next.length} tests.` +
          (next.length < 3 ? " It needs at least 3 to publish." : "") +
          `\nTests: ${next.map((t) => t.name).join(" | ")}`,
      );
    }

    case "forge_publish": {
      const name = Name.parse(args.name);
      const meta = await requireMeta(name);
      const draft = meta.draft;
      if (draft === null) return fail(`"${name}" has no open draft.`);
      const newTests = await getTests(name, draft);
      if (newTests.length < 3) return fail(`Draft v${draft} has ${newTests.length} tests; add at least 3 with forge_add_tests first.`);
      const maxTests = meta.versions[draft].maxTests ?? 0;
      if (newTests.length < maxTests) {
        return fail(
          `Draft v${draft} of "${name}" has ${newTests.length} tests but had ${maxTests} earlier, and they were not removed with ` +
            `forge_remove_tests. Re-add the missing tests, or remove them explicitly with a reason if dropping them is intended.`,
        );
      }
      const review = meta.versions[draft].review;
      if (!review) return fail(`Draft v${draft} of "${name}" has not been reviewed. It needs an approved forge_review first.`);
      if (!review.approved) return fail(`Draft v${draft} of "${name}" was rejected in review. Submit a new draft that addresses:\n${review.notes}`);

      // Regression: the new version must also pass the tests of the version it replaces.
      const oldTests = meta.published !== null
        ? (await getTests(name, meta.published)).map((t) => ({ ...t, name: `[regression v${meta.published}] ${t.name}` }))
        : [];
      const code = await getCode(name, draft);
      const report = await runInSandbox({ mode: "test", code, tests: [...newTests, ...oldTests] });
      meta.versions[draft].lastTestReport = report;

      const passed = report.ok && report.passed === report.total;
      if (!passed) {
        await saveMeta(meta);
        await logEvent("publish_failed", { tool: name, version: draft, passed: report.passed, total: report.total, error: report.error });
        return fail(`Draft v${draft} of "${name}" did NOT pass. It stays a draft.`, report);
      }

      const newTool = meta.published === null;
      if (meta.published !== null) meta.versions[meta.published].status = "superseded";
      meta.versions[draft].status = "published";
      meta.versions[draft].publishedAt = new Date().toISOString();
      meta.published = draft;
      meta.draft = null;
      await saveMeta(meta);
      await logEvent("published", { tool: name, version: draft, tests: report.total, new_tool: newTool });
      await server.sendToolListChanged().catch(() => {});
      const sinceSweep = await newToolsSinceSweep();
      return ok(
        `Published "${name}" v${draft} (${report.total}/${report.total} tests passed). It is now callable as "${name}" or via forge_run.` +
          (sinceSweep >= LIBRARIAN_EVERY
            ? ` ${sinceSweep} new tools have been published since the last librarian sweep: delegate to tool-librarian now.`
            : ""),
      );
    }

    case "forge_reject": {
      const name = Name.parse(args.name);
      const reason = z.string().min(3).parse(args.reason);
      const meta = await requireMeta(name);
      if (meta.draft === null) return fail(`"${name}" has no open draft.`);
      meta.versions[meta.draft].status = "rejected";
      meta.versions[meta.draft].rejectReason = reason;
      const v = meta.draft;
      meta.draft = null;
      await saveMeta(meta);
      await logEvent("rejected", { tool: name, version: v, reason });
      return ok(`Rejected draft v${v} of "${name}".`);
    }

    case "forge_run": {
      const name = Name.parse(args.name);
      return callPublished(name, args.input ?? {});
    }
  }
  return fail(`Unknown meta-tool ${tool}`);
}

// ---------- MCP wiring ----------

const server = new Server(
  { name: "tool-forge", version: "0.1.0" },
  { capabilities: { tools: { listChanged: true } } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => {
  const published = (await listTools())
    .filter((m) => m.published !== null && !m.deprecated)
    .map((m) => {
      const v = m.versions[m.published!];
      return { name: m.name, description: `[forged v${v.version}] ${v.description}`, inputSchema: v.inputSchema };
    });
  return { tools: [...META_TOOLS, ...published] as any[] };
});

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params;
  try {
    if (META_NAMES.has(name)) return await handleMeta(name, args, server);
    return await callPublished(name, args);
  } catch (e) {
    const msg = e instanceof z.ZodError ? e.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ") : (e as Error).message;
    log(`error in ${name}:`, msg);
    return fail(msg);
  }
});

await server.connect(new StdioServerTransport());
log("tool-forge MCP server running on stdio");
