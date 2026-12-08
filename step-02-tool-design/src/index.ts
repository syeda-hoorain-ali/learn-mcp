import { createMcpHandler } from "agents/mcp/server";
import { iconResponse } from "./brand";
import { createServer } from "./server";

// Created once, when the Worker starts. It holds only the factory, so nothing
// about any request lives in module scope. The handler serves /mcp by default
// and calls createServer() again for every request.
const handler = createMcpHandler(createServer);

export default {
  // The handler is wrapped in an object: Wrangler would treat a bare function
  // as the default export as a class.
  fetch(request, env, ctx) {
    const icon = iconResponse(new URL(request.url).pathname);
    if (icon) return icon;
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
