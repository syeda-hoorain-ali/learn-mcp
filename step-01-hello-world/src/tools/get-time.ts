import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const DEFAULT_TIMEZONE = "UTC";

export function registerGetTime(server: McpServer): void {
  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time in a timezone. Use it whenever the user asks what time or date it is, because you don't know the current time yourself. Defaults to UTC.",
      inputSchema: z.object({
        // No min(1): some clients send "" for a field the user left blank, and
        // that should mean the same as leaving it out.
        timezone: z
          .string()
          .trim()
          .max(64)
          .optional()
          .describe(
            "IANA timezone name, for example 'Asia/Karachi' or 'Europe/London'. Omit for UTC.",
          ),
      }),
      outputSchema: z.object({
        timezone: z.string(),
        iso: z.string().describe("The current instant in ISO 8601, always in UTC."),
        localTime: z.string().describe("The same instant, written in the timezone."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) => {
      // || rather than ??, so an empty string also falls back to the default.
      const timezone = args.timezone || DEFAULT_TIMEZONE;
      const now = new Date();

      let formatter: Intl.DateTimeFormat;
      try {
        formatter = new Intl.DateTimeFormat("en-GB", {
          timeZone: timezone,
          dateStyle: "full",
          timeStyle: "long",
        });
      } catch (error) {
        // Intl throws a RangeError for a timezone it doesn't know. Anything else
        // is a real bug, so let it surface.
        if (!(error instanceof RangeError)) throw error;

        // isError with a hint lets the model correct its input and try again.
        return {
          content: [
            {
              type: "text",
              text: `Unknown timezone "${timezone}". Use an IANA name such as "Asia/Karachi", "Europe/London" or "UTC".`,
            },
          ],
          isError: true,
        };
      }

      const result = {
        timezone,
        iso: now.toISOString(),
        localTime: formatter.format(now),
      };
      return {
        content: [{ type: "text", text: `${result.localTime} (${timezone})` }],
        structuredContent: result,
      };
    },
  );
}
