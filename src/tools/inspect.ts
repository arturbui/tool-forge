import { getCode, getTests, saveMeta } from "../registry.js";
import { Name, ok, requireMeta, type Reply, type ToolDefinition } from "./shared.js";

export const definition: ToolDefinition = {
  name: "forge_inspect",
  description: "Show a tool's source code, tests and last test report (published and draft versions).",
  inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
};

export async function handle(args: Record<string, unknown>): Promise<Reply> {
  const name = Name.parse(args.name);
  const meta = await requireMeta(name);
  const show = async (v: number | null) =>
    v === null ? null : { ...meta.versions[v], code: await getCode(name, v), tests: await getTests(name, v) };
  const result = {
    name, deprecated: meta.deprecated, published: await show(meta.published), draft: await show(meta.draft),
  };
  // forge_review is only accepted once the draft's code has been shown here.
  if (meta.draft !== null && !meta.versions[meta.draft].inspectedAt) {
    meta.versions[meta.draft].inspectedAt = new Date().toISOString();
    await saveMeta(meta);
  }
  return ok(result);
}
