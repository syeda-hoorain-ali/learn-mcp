// Risk 9 in SECURITY.md: no tool takes input without a limit. This reads every
// tool's input schema as a client sees it, so a new tool can't skip the rule.
import { describe, expect, it } from "vitest";
import { callTool, rpc } from "../client";
import { connect, signUp } from "../oauth";

interface Schema {
  type?: string | string[];
  properties?: Record<string, Schema>;
  items?: Schema;
  enum?: unknown[];
  const?: unknown;
  pattern?: string;
  format?: string;
  anyOf?: Schema[];
  oneOf?: Schema[];
  additionalProperties?: boolean | Schema;
  maxLength?: number;
  maximum?: number;
  minimum?: number;
  exclusiveMaximum?: number;
  maxItems?: number;
}

const kinds = (s: Schema) => (Array.isArray(s.type) ? s.type : s.type ? [s.type] : []);

/** What is missing from one schema, and from everything inside it. */
function problems(path: string, s: Schema): string[] {
  const found: string[] = [];
  const open = kinds(s);
  if (s.anyOf || s.oneOf) for (const part of [...(s.anyOf ?? []), ...(s.oneOf ?? [])]) found.push(...problems(path, part));
  if (open.includes("string") && s.maxLength === undefined && !s.enum && s.const === undefined) {
    // An email format is bounded by its own rules, but we want the number.
    found.push(`${path}: a string with no maxLength`);
  }
  if ((open.includes("number") || open.includes("integer")) && s.maximum === undefined && s.exclusiveMaximum === undefined && !s.enum) {
    found.push(`${path}: a number with no maximum`);
  }
  if ((open.includes("number") || open.includes("integer")) && s.minimum === undefined && !s.enum) {
    found.push(`${path}: a number with no minimum`);
  }
  if (open.includes("array")) {
    if (s.maxItems === undefined) found.push(`${path}: an array with no maxItems`);
    if (s.items) found.push(...problems(`${path}[]`, s.items));
  }
  if (open.includes("object")) {
    if (s.additionalProperties !== false) found.push(`${path}: an object that accepts extra keys`);
    for (const [key, child] of Object.entries(s.properties ?? {})) found.push(...problems(`${path}.${key}`, child));
  }
  return found;
}

describe("the input of every tool", () => {
  it("has a limit on every string, number and list, and refuses extra keys", async () => {
    const { result } = await rpc("tools/list");
    const found = result.tools.flatMap((tool: { name: string; inputSchema: Schema }) =>
      problems(tool.name, tool.inputSchema),
    );
    expect(found).toEqual([]);
  });
});

describe("input that is too big or the wrong shape", () => {
  it("is refused before anything runs, with a message the model can act on", async () => {
    const { token } = await connect(await signUp("oversize"));
    const cases: [string, Record<string, unknown>][] = [
      ["list_purchase_orders", { limit: 10_000_000 }],
      ["list_purchase_orders", { supplier: "x".repeat(5000) }],
      ["list_purchase_orders", { status: "next tuesday" }],
      ["remove_member", { email: `${"a".repeat(300)}@example.com` }],
      ["create_purchase_order", { supplier: "A", items: Array.from({ length: 1000 }, () => ({ product: "P", quantity: 1 })) }],
      ["bulk_import_stock", { csv: "x".repeat(500_000) }],
      ["describe_schema", { company: "someone-else" }],
      ["list_recent_events", { limit: 5000 }],
    ];
    for (const [name, args] of cases) {
      const reply = await callTool(name, args, token);
      expect(reply.isError, name).toBe(true);
      expect(reply.content[0]!.text, name).toMatch(/Input validation error/);
    }
  });
});
