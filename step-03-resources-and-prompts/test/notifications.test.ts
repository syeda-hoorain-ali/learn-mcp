// These tests check that the server offers list-changed notifications and that
// the tools raise them. They don't read a notification off an open stream: in
// this test runtime, writing to a stream opened by another request fails with
// "Cannot perform I/O on behalf of a different request". Check delivery with
// `npm run dev` and a client that sends subscriptions/listen.
import { createMcpHandler } from "agents/mcp/server";
import { describe, expect, it, vi } from "vitest";
import { createServer } from "../src/server";
import { mcpRequest, send } from "./client";

describe("resource list changes", () => {
  it("accepts a subscription to resource list changes", async () => {
    const response = await send("subscriptions/listen", {
      notifications: { resourcesListChanged: true },
    });
    const reader = response.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();

    expect(first).toContain("notifications/subscriptions/acknowledged");
    expect(first).toContain('"resourcesListChanged":true');
  });

  it("is raised when a note is created or deleted, and only then", async () => {
    const changed = vi.fn();
    const handler = createMcpHandler(() => createServer(changed));
    const call = async (name: string, args: Record<string, unknown>) => {
      const response = await handler.fetch(
        mcpRequest("tools/call", { name, arguments: args }),
      );
      return ((await response.json()) as { result: any }).result; // any: per tool
    };

    const created = await call("create_note", {
      account: "Quetta Supplies",
      type: "task",
      text: "Check stock.",
    });
    expect(changed).toHaveBeenCalledTimes(1);

    const { id } = created.structuredContent;
    await call("get_note", { id });
    await call("list_notes", {});
    expect(changed).toHaveBeenCalledTimes(1);

    await call("delete_note", { id });
    expect(changed).toHaveBeenCalledTimes(2);

    // Nothing changes when the note is already gone or the input is rejected.
    await call("delete_note", { id });
    await call("create_note", { account: "", type: "task", text: "rejected" });
    expect(changed).toHaveBeenCalledTimes(2);
  });
});
