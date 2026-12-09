// Puts the per-user rate limits in front of every tool. It is done where tools
// are registered, so a new tool can't forget it:
//   a tool not marked read-only counts as a write      20 a minute
//   a search by meaning counts apart (it uses AI)      20 a minute
//   any other read-only tool                           120 a minute
import type { McpServer } from "@modelcontextprotocol/server";
import { toolError } from "../tools/results";
import {
  READS_PER_MINUTE,
  SEARCHES_PER_MINUTE,
  WRITES_PER_MINUTE,
  type Allowance,
  type ReadKind,
} from "./user-state";

type Handler = (...args: unknown[]) => unknown;
type Register = (name: string, config: { annotations?: { readOnlyHint?: boolean } }, handler: Handler) => unknown;

/** The tools that call Workers AI on every use. */
const SEARCHES = new Set(["search_supplier_terms", "find_products"]);

export interface Limits {
  allowWrite: () => Promise<Allowance>;
  allowRead: (kind: ReadKind) => Promise<Allowance>;
}

/** Call before registering any tool. */
export function limitWrites(server: McpServer, limits: Limits): void {
  const register = (server.registerTool as unknown as Register).bind(server);
  const limited: Register = (name, config, handler) => {
    const reading = config.annotations?.readOnlyHint === true;
    const kind: ReadKind = SEARCHES.has(name) ? "searches" : "reads";
    return register(name, config, async (...args) => {
      let allowance: Allowance;
      try {
        allowance = await (reading ? limits.allowRead(kind) : limits.allowWrite());
      } catch (error) {
        // Without a count, nothing runs.
        console.error("Could not check the rate limit:", (error as Error).name);
        return toolError("Could not check your rate limit just now, so nothing was done. Try again shortly.");
      }
      if (allowance.allowed) return handler(...args);
      const wait = `Wait ${allowance.retryAfterSeconds} seconds, then try again, and tell the user why you are waiting.`;
      if (!reading) {
        return toolError(
          `Rate limit reached: at most ${WRITES_PER_MINUTE} changes a minute for each user. Nothing was changed by this call. ${wait}`,
        );
      }
      const most = kind === "searches" ? SEARCHES_PER_MINUTE : READS_PER_MINUTE;
      return toolError(`Rate limit reached: at most ${most} ${kind === "searches" ? "searches" : "reads"} a minute for each user. ${wait}`);
    });
  };
  server.registerTool = limited as unknown as McpServer["registerTool"];
}
