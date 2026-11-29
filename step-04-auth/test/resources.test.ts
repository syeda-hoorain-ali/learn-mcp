import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createNote } from "../src/notes/store";
import { MAX_LISTED_NOTES } from "../src/resources/notes";
import { noteScope } from "../src/tenant";
import { callTool, rpc, someToken } from "./client";

const sample = {
  account: "Lahore Mart",
  type: "meeting",
  text: "Sana wants delivery on Mondays.\nSend the new price list.",
};

describe("note resources", () => {
  it("offers a note://{id} template", async () => {
    const { result } = await rpc("resources/templates/list");

    expect(result.resourceTemplates).toMatchObject([
      { name: "note", uriTemplate: "note://{id}", mimeType: "text/plain" },
    ]);
  });

  it("lists a note and returns exactly its text", async () => {
    const created = await callTool("create_note", sample);
    const uri = `note://${created.structuredContent.id}`;

    const listed = await rpc("resources/list");
    const resource = listed.result.resources.find((r: { uri: string }) => r.uri === uri);
    expect(resource.title).toContain("Lahore Mart (meeting)");
    expect(resource.description).toContain("Sana");

    const read = await rpc("resources/read", { uri });
    expect(read.result.contents).toEqual([
      { uri, mimeType: "text/plain", text: sample.text },
    ]);
    // Notes must never be kept in a cache that other callers share.
    expect(listed.result.cacheScope).toBe("private");
    expect(read.result.cacheScope).toBe("private");
  });

  it("drops a deleted note and says how to recover", async () => {
    const created = await callTool("create_note", sample);
    const { id } = created.structuredContent;
    await callTool("delete_note", { id });

    const listed = await rpc("resources/list");
    expect(JSON.stringify(listed.result)).not.toContain(id);

    const read = await rpc("resources/read", { uri: `note://${id}` });
    expect(read.error?.code).toBe(-32602);
    expect(read.error?.message).toContain("list_notes");
  });

  it.each(["note://karachi", "note://a/b", "note://"])(
    "rejects the bad address %s",
    async (uri) => {
      const read = await rpc("resources/read", { uri });
      expect(read.error?.code).toBe(-32602);
    },
  );

  it("lists only the newest notes, but can still read an older one", async () => {
    const input = { account: "Bulk Traders", type: "other" as const, text: "oldest" };
    // Write straight into the signed-in test user's part of KV.
    const payload = (await someToken()).split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/");
    const { sub, org_id } = JSON.parse(atob(payload));
    const scope = noteScope(env.NOTES, { userId: sub, orgId: org_id, isAdmin: false });
    const oldest = await createNote(scope, input);
    // Notes made in the same millisecond have no defined order.
    await new Promise((resolve) => setTimeout(resolve, 5));
    for (let i = 0; i < MAX_LISTED_NOTES; i++) {
      await createNote(scope, { ...input, text: `newer ${i}` });
    }

    const listed = await rpc("resources/list");
    expect(listed.result.resources).toHaveLength(MAX_LISTED_NOTES);
    expect(JSON.stringify(listed.result)).not.toContain(oldest.id);

    const read = await rpc("resources/read", { uri: `note://${oldest.id}` });
    expect(read.result.contents[0].text).toBe("oldest");
  });
});
