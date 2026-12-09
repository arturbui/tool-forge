#!/usr/bin/env node
// MCP wiring only. Each forge_* meta-tool lives in its own module under src/tools/.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { listTools } from "./registry.js";
import { META_BY_NAME, META_TOOLS } from "./tools/index.js";
import { callPublished, fail, type ToolContext } from "./tools/shared.js";

// Never write to stdout in an MCP stdio server: it's the protocol channel. Log to stderr.
const log = (...a: unknown[]) => console.error("[forge]", ...a);

const server = new Server(
  { name: "tool-forge", version: "0.1.0" },
  { capabilities: { tools: { listChanged: true } } },
);

const ctx: ToolContext = {
  notifyToolListChanged: () => server.sendToolListChanged().catch(() => {}),
};

// Meta-tools first, then every published, non-deprecated tool under its own name.
server.setRequestHandler(ListToolsRequestSchema, async () => {
  const published = (await listTools())
    .filter((m) => m.published !== null && !m.deprecated)
    .map((m) => {
      const v = m.versions[m.published!];
      return { name: m.name, description: `[forged v${v.version}] ${v.description}`, inputSchema: v.inputSchema };
    });
  return { tools: [...META_TOOLS.map((t) => t.definition), ...published] as any[] };
});

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params;
  try {
    const meta = META_BY_NAME.get(name);
    if (meta) return await meta.handle(args, ctx);
    return await callPublished(name, args);
  } catch (e) {
    const msg = e instanceof z.ZodError ? e.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ") : (e as Error).message;
    log(`error in ${name}:`, msg);
    return fail(msg);
  }
});

await server.connect(new StdioServerTransport());
log("tool-forge MCP server running on stdio");
