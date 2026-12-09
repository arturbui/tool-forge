#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  NAME_RE, createDraft, getCode, getMeta, getTests, listTools, logEvent, saveMeta, saveTests, type Review,
} from "./registry.js";
import { runInSandbox, type TestCase } from "./sandbox.js";

// Never write to stdout in an MCP stdio server: it's the protocol channel. Log to stderr.
const log = (...a: unknown[]) => console.error("[forge]", ...a);

// ---------- Meta-tools: how the agent grows its own toolset ----------

const META_TOOLS = [
  {
    name: "forge_list",
    description:
      "List every tool in the forge registry with status, version, usage and failure counts. Call this BEFORE building anything: reuse or combine existing tools when possible.",
    inputSchema: { type: "object", properties: {} },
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
      "Attach test cases to a tool's current draft (replaces any existing draft tests). At least 3 tests, including edge cases. Each test: {name, input, expect} for an exact deep-equal result, or {name, input, expectError: true}.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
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
    name: "forge_run",
    description:
      "Call a published tool by name. Use this if a freshly published tool doesn't appear in your tool list yet.",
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
  .min(3, "add at least 3 tests")
  .max(50);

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
  await logEvent("call", { tool: name, version: meta.published, ok: res.ok, error: res.error });
  return res.ok ? ok(res.result) : fail(`Tool "${name}" failed: ${res.error}`);
}

// ---------- meta-tool handlers ----------

async function handleMeta(tool: string, args: Record<string, unknown>, server: Server): Promise<Reply> {
  switch (tool) {
    case "forge_list": {
      const tools = await listTools();
      if (tools.length === 0) return ok("The registry is empty. No tools have been built yet.");
      return ok(
        tools.map((m) => {
          const v = m.versions[m.published ?? m.draft ?? 0];
          return {
            name: m.name,
            description: v?.description,
            published_version: m.published,
            open_draft: m.draft,
            draft_review: m.draft === null ? undefined : reviewState(m.versions[m.draft].review),
            calls: m.calls,
            failures: m.failures,
          };
        }),
      );
    }

    case "forge_inspect": {
      const name = Name.parse(args.name);
      const meta = await requireMeta(name);
      const show = async (v: number | null) =>
        v === null ? null : { ...meta.versions[v], code: await getCode(name, v), tests: await getTests(name, v) };
      const result = { name, published: await show(meta.published), draft: await show(meta.draft) };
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
      const carriedTests = before?.draft != null ? await getTests(a.name, before.draft) : [];
      const meta = await createDraft(a.name, a.description, a.input_schema, a.code);
      if (carriedTests.length) await saveTests(a.name, meta.draft!, carriedTests);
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
      const tests = Tests.parse(args.tests) as TestCase[];
      for (const t of tests) {
        if (!t.expectError && !("expect" in t)) throw new Error(`Test "${t.name}" needs either expect or expectError: true`);
      }
      const meta = await requireMeta(name);
      if (meta.draft === null) return fail(`"${name}" has no open draft to attach tests to.`);
      await saveTests(name, meta.draft, tests);
      await logEvent("tests_added", { tool: name, version: meta.draft, count: tests.length });
      return ok(`Saved ${tests.length} tests to draft v${meta.draft} of "${name}".`);
    }

    case "forge_publish": {
      const name = Name.parse(args.name);
      const meta = await requireMeta(name);
      const draft = meta.draft;
      if (draft === null) return fail(`"${name}" has no open draft.`);
      const newTests = await getTests(name, draft);
      if (newTests.length < 3) return fail(`Draft v${draft} has ${newTests.length} tests; add at least 3 with forge_add_tests first.`);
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

      if (meta.published !== null) meta.versions[meta.published].status = "superseded";
      meta.versions[draft].status = "published";
      meta.versions[draft].publishedAt = new Date().toISOString();
      meta.published = draft;
      meta.draft = null;
      await saveMeta(meta);
      await logEvent("published", { tool: name, version: draft, tests: report.total });
      await server.sendToolListChanged().catch(() => {});
      return ok(`Published "${name}" v${draft} (${report.total}/${report.total} tests passed). It is now callable as "${name}" or via forge_run.`);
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
    .filter((m) => m.published !== null)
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
