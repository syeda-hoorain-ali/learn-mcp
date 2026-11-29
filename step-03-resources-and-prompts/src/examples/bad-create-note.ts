// DELIBERATELY BAD, for comparison only. server.ts never registers it.
// See step-02-tool-design/TOOL-DESIGN.md for what is wrong.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadTool(server: McpServer, kv: KVNamespace): void {
  server.registerTool(
    "do_note",
    { inputSchema: z.object({ data: z.string() }) },
    async ({ data }) => {
      await kv.put(data, data);
      return { content: [{ type: "text", text: "ok" }] };
    },
  );
}
