import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerGreet(server: McpServer): void {
  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      // The model reads this to decide when to call the tool.
      description:
        "Return a friendly greeting for a person. Use it when the user asks to greet or welcome someone by name.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe("The name of the person to greet, for example 'Ayesha'."),
      }),
      outputSchema: z.object({ greeting: z.string() }),
      // Hints for the client: this tool changes nothing and calls no outside system.
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );
}
