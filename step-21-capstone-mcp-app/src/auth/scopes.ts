// Checks a token's scopes before a tool runs. It is done where tools are
// registered, so a new tool can't forget it: a tool marked read-only needs
// inventory:read, and every other tool needs inventory:write.
//
// This is the first guard. The second is the role, read from the database on
// every call, which the admin tools check themselves.
import { requireScopes, type McpServer } from "@modelcontextprotocol/server";
import { READ, WRITE } from "./scope-names";

type Config = { annotations?: { readOnlyHint?: boolean } };
type Tool = { scopeChallenge?: ReturnType<typeof requireScopes> };
type Register = (name: string, config: Config, handler: unknown) => Tool;

/** Call before registering any tool. */
export function guardTools(server: McpServer): void {
  const register = (server.registerTool as unknown as Register).bind(server);
  const guarded: Register = (name, config, handler) => {
    const scope = config.annotations?.readOnlyHint === true ? READ : WRITE;
    const tool = register(name, config, handler);
    // The SDK looks at this before the tool runs and answers 403 if the token lacks it.
    tool.scopeChallenge = requireScopes(scope);
    return tool;
  };
  server.registerTool = guarded as unknown as McpServer["registerTool"];
}

/** For the Events methods, which are not registered as tools. */
export function hasScope(scopes: readonly string[] | undefined, needed: typeof READ | typeof WRITE): boolean {
  return Boolean(scopes?.includes(needed));
}
