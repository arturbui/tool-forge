import { z } from "zod";
import { listTools } from "../registry.js";
import { ok, reviewState, type Reply, type ToolDefinition } from "./shared.js";

export const definition: ToolDefinition = {
  name: "forge_list",
  description:
    "List every tool in the forge registry with status, version, usage and failure counts. Call this BEFORE building anything: reuse or combine existing tools when possible. Deprecated tools are hidden unless include_deprecated is true.",
  inputSchema: {
    type: "object",
    properties: { include_deprecated: { type: "boolean", description: "Also list deprecated tools. Default false." } },
  },
};

export async function handle(args: Record<string, unknown>): Promise<Reply> {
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
