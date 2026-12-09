// Helpers shared by the meta-tool modules. Never write to stdout here: it's the MCP protocol channel.
import { z } from "zod";
import { NAME_RE, getCode, getMeta, logEvent, saveMeta, type Review } from "../registry.js";
import { runInSandbox } from "../sandbox.js";

export type Reply = { content: { type: "text"; text: string }[]; isError?: boolean };

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** What a meta-tool handler may do besides touching the registry. */
export interface ToolContext {
  /** Tell the client the tool list changed (a tool was published or deprecated). Never throws. */
  notifyToolListChanged(): Promise<void>;
}

export interface MetaTool {
  definition: ToolDefinition;
  handle(args: Record<string, unknown>, ctx: ToolContext): Promise<Reply>;
}

export const ok = (data: unknown): Reply => ({
  content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }],
});
export const fail = (msg: string, data?: unknown): Reply => ({
  content: [{ type: "text", text: data === undefined ? msg : `${msg}\n${JSON.stringify(data, null, 2)}` }],
  isError: true,
});

export const Name = z.string().regex(NAME_RE, "name must be snake_case, 3-41 chars");

export const reviewState = (r: Review | undefined) => (!r ? "pending" : r.approved ? "approved" : "changes_requested");

export async function requireMeta(name: string) {
  const meta = await getMeta(name);
  if (!meta) throw new Error(`No tool named "${name}". Use forge_list to see what exists.`);
  return meta;
}

/** Runs a published tool (deprecated ones included) in the sandbox. Used by forge_run and direct tool calls. */
export async function callPublished(name: string, input: unknown): Promise<Reply> {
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
