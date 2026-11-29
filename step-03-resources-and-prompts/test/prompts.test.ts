import { describe, expect, it } from "vitest";
import { rpc } from "./client";

async function promptText(args?: Record<string, string>): Promise<string> {
  const { result } = await rpc("prompts/get", {
    name: "summarize_notes",
    ...(args ? { arguments: args } : {}),
  });
  expect(result.messages).toHaveLength(1);
  expect(result.messages[0].role).toBe("user");
  return result.messages[0].content.text;
}

describe("summarize_notes", () => {
  it("is the only prompt, with an optional tag", async () => {
    const { result } = await rpc("prompts/list");

    expect(result.prompts).toHaveLength(1);
    expect(result.prompts[0]).toMatchObject({
      name: "summarize_notes",
      arguments: [{ name: "tag", required: false }],
    });
    expect(result.prompts[0].arguments[0].description).toContain("meeting");
  });

  it.each([
    ["no arguments", undefined],
    ["an empty object", {}],
    ["a blank tag", { tag: "" }],
    ["a tag of spaces", { tag: "  " }],
  ])("covers every type of note with %s", async (_label, args) => {
    const text = await promptText(args);

    expect(text).toContain("list_notes");
    expect(text).toContain("get_note");
    expect(text).toContain("note://{id}");
    expect(text).not.toContain("Include only");
  });

  it("filters by tag, ignoring case and spaces", async () => {
    const text = await promptText({ tag: " Call " });

    expect(text).toContain('Include only notes of type "call"');
    expect(text).toContain('limit 50 and type "call"');
  });

  it("explains which tags exist when given an unknown one", async () => {
    const { error } = await rpc("prompts/get", {
      name: "summarize_notes",
      arguments: { tag: "visit" },
    });

    expect(error?.code).toBe(-32602);
    expect(error?.message).toContain("call, meeting, email, task, other");
  });
});
