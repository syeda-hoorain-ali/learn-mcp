// A retried create_order, against real Postgres: two copies at once make one
// order, and a key belongs to one company only.
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, rpc } from "../client";
import { createWorld, type Company } from "./world";

let alpha: Company;
let beta: Company;
beforeAll(async () => {
  ({ alpha, beta } = await createWorld());
}, 90_000);

const order = (key: string) => ({
  customer: "Sunrise Mart",
  items: [{ product: "A4 Paper Ream", quantity: 1 }],
  idempotency_key: key,
});

describe("create_order with an idempotency key", () => {
  it("refuses a call that sends no key", async () => {
    const result = await rpc("tools/call", { name: "create_order", arguments: { customer: "Sunrise Mart", items: [{ product: "A4 Paper Ream", quantity: 1 }] } }, alpha.token);
    expect(result.result.isError).toBe(true);
    expect(JSON.stringify(result.result)).toContain("idempotency_key");
  });

  it("makes one order when the same call arrives twice at once", async () => {
    const key = `key-${crypto.randomUUID()}`;
    const [a, b] = await Promise.all([
      callTool("create_order", order(key), alpha.token),
      callTool("create_order", order(key), alpha.token),
    ]);
    expect(a.isError, a.content[0]?.text).toBeFalsy();
    expect(b.isError, b.content[0]?.text).toBeFalsy();
    expect(a.structuredContent.order_ref).toBe(b.structuredContent.order_ref);
  });

  it("keeps a key inside its company", async () => {
    const key = `key-${crypto.randomUUID()}`;
    const mine = await callTool("create_order", order(key), alpha.token);
    const theirs = await callTool("create_order", order(key), beta.token);
    expect(mine.isError).toBeFalsy();
    expect(theirs.isError).toBeFalsy();
    // Beta got its own order, not Alpha's.
    const listed = await callTool("list_orders", { limit: 50, from: theirs.structuredContent.order_date }, beta.token);
    expect(listed.structuredContent.orders.map((o: { order_ref: string }) => o.order_ref)).toContain(theirs.structuredContent.order_ref);
  });
});
