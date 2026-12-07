// A record of every tool call: who, which tool, when and how it ended.
//
// Logged as one JSON line to Workers Logs, where it can be searched. It holds
// ids and a result word only: never the arguments, the result, an email, a name
// or a token, because those can hold personal data or secrets. It is added where
// tools are registered, so a new tool can't forget it.
import type { McpServer } from "@modelcontextprotocol/server";
import { span } from "../observability";
import type { Tenant } from "../tenant";

type Handler = (...args: unknown[]) => unknown;
type Register = (name: string, config: unknown, handler: Handler) => unknown;

export type Outcome = "ok" | "asked" | "refused_or_failed" | "threw";

// The kind of an error, never its message, which can hold values.
const errorType = (error: unknown) => (error instanceof Error ? error.name : "unknown");

export function outcomeOf(reply: unknown): Outcome {
  const r = reply as { resultType?: string; isError?: boolean } | undefined;
  if (r?.resultType === "input_required") return "asked";
  return r?.isError ? "refused_or_failed" : "ok";
}

/** Call before registering any tool, and before the others so it sees their refusals. */
export function auditTools(server: McpServer, who: Pick<Tenant, "orgId" | "userId" | "role">): void {
  const register = (server.registerTool as unknown as Register).bind(server);
  const audited: Register = (name, config, handler) =>
    register(name, config, async (...args) => {
      const started = Date.now();
      let result: Outcome = "threw";
      let error: string | undefined;
      try {
        // A span per tool call: the database, queue and workflow spans nest inside it.
        return await span("tool.call", { tool: name, "tenant.org": who.orgId, role: who.role }, async (s) => {
          try {
            const reply = await handler(...args);
            result = outcomeOf(reply);
            s?.setAttributes({ result });
            return reply;
          } catch (thrown) {
            error = errorType(thrown);
            throw thrown;
          }
        });
      } finally {
        console.log(
          JSON.stringify({
            audit: "tool_call",
            at: new Date(started).toISOString(),
            org: who.orgId,
            user: who.userId,
            role: who.role,
            tool: name,
            result,
            ...(error ? { error } : {}),
            ms: Date.now() - started,
          }),
        );
      }
    });
  server.registerTool = audited as unknown as McpServer["registerTool"];
}
