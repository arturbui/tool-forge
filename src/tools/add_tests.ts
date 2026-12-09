import { z } from "zod";
import { getTests, logEvent, saveMeta, saveTests } from "../registry.js";
import type { TestCase } from "../sandbox.js";
import { Name, fail, ok, requireMeta, type Reply, type ToolDefinition } from "./shared.js";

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

export const definition: ToolDefinition = {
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
};

export async function handle(args: Record<string, unknown>): Promise<Reply> {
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
