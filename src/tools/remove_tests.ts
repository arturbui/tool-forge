import { z } from "zod";
import { getTests, logEvent, saveMeta, saveTests } from "../registry.js";
import { Name, fail, ok, requireMeta, type Reply, type ToolDefinition } from "./shared.js";

export const definition: ToolDefinition = {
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
};

export async function handle(args: Record<string, unknown>): Promise<Reply> {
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
