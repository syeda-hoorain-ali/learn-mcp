import { createMcpHandler } from "agents/mcp/server";
import { iconResponse } from "./brand";
import { createServer } from "./server";

// Created once, when the Worker starts. None of our own module variables hold
// anything about a request. The handler serves /mcp by default and calls the
// factory again for every request.
//
// handler.notify.resourcesChanged() sends notifications/resources/list_changed
// to clients that hold a subscriptions/listen stream open. The handler keeps
// those streams in the memory of this copy of the Worker, so a client connected
// to another copy hears nothing. That is acceptable here: the message is only a
// hint to list again, and every resources/list reads the notes from KV.
const handler = createMcpHandler(() =>
  createServer(() => handler.notify.resourcesChanged()),
);

export default {
  // The handler is wrapped in an object: Wrangler would treat a bare function
  // as the default export as a class.
  fetch(request, env, ctx) {
    const icon = iconResponse(new URL(request.url).pathname);
    if (icon) return icon;
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
