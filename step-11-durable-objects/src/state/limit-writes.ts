// Puts the per-user rate limit in front of every tool that can change something.
// It is done where tools are registered, so a new write tool can't forget it:
// any tool not marked read-only is counted.
import type { McpServer } from "@modelcontextprotocol/server";
import { toolError } from "../tools/results";
import { WRITES_PER_MINUTE, type Allowance } from "./user-state";

type Handler = (...args: unknown[]) => unknown;
type Register = (name: string, config: { annotations?: { readOnlyHint?: boolean } }, handler: Handler) => unknown;

/** Call before registering any tool. */
export function limitWrites(server: McpServer, allowWrite: () => Promise<Allowance>): void {
  const register = (server.registerTool as unknown as Register).bind(server);
  const limited: Register = (name, config, handler) => {
    if (config.annotations?.readOnlyHint === true) return register(name, config, handler);
    return register(name, config, async (...args) => {
      let allowance: Allowance;
      try {
        allowance = await allowWrite();
      } catch (error) {
        // Without a count, nothing is written.
        console.error("Could not check the rate limit:", (error as Error).name);
        return toolError("Could not check your rate limit just now, so nothing was changed. Try again shortly.");
      }
      if (allowance.allowed) return handler(...args);
      return toolError(
        `Rate limit reached: at most ${WRITES_PER_MINUTE} changes a minute for each user. Nothing was changed by this call. Wait ${allowance.retryAfterSeconds} seconds, then try again, and tell the user why you are waiting.`,
      );
    });
  };
  server.registerTool = limited as unknown as McpServer["registerTool"];
}
