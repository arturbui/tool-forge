import { z } from "zod";
import { createDraft, getMeta, getTests, logEvent, saveMeta, saveTests } from "../registry.js";
import { Name, fail, ok, type Reply, type ToolDefinition } from "./shared.js";

export const definition: ToolDefinition = {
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
};

export async function handle(args: Record<string, unknown>): Promise<Reply> {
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
