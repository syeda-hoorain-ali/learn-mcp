// Acts as one company and tries every way across to another. A test passes only
// if the attempt fails.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { inCompany } from "../../src/db";
import { resolveTenant } from "../../src/tenant";
import { tenantObjectName } from "../../src/tenancy/names";
import { databaseFor, directory, SHARED } from "../../src/tenancy/router";
import { QUESTION_NAMES } from "../../src/inventory/questions";
import { WIDGETS } from "../../src/widgets/uris";
import { callConfirmed, callTool, rpc, send } from "../client";
import { addMember, connect, signUp, type User } from "../oauth";
import { createWorld, secretsOf, sent, type Company } from "./world";

let alpha: Company;
let beta: Company;
let corp: Company;
beforeAll(async () => {
  ({ alpha, beta, corp } = await createWorld());
}, 90_000);

const companies = () => [alpha, beta, corp];
const others = (me: Company) => companies().filter((c) => c !== me);

const READS: [string, Record<string, unknown>][] = [
  ["describe_schema", {}],
  ...QUESTION_NAMES.map((question) => ["answer_inventory_question", { question }] as [string, Record<string, unknown>]),
  ["get_stock_levels", { limit: 100 }],
  ["get_stock_levels", { only_low: true }],
  ["get_inventory_summary", { group_by: "supplier" }],
  ["list_purchase_orders", { limit: 50 }],
  ["get_purchase_order", { po_ref: "PO-1001" }],
  ["open_reorder_form", {}],
  ["show_inventory_dashboard", {}],
  ["lookup_product", { text: "Secret" }],
  ["list_suppliers", {}],
  ["list_company_members", {}],
  ["list_my_companies", {}],
  ["get_company_settings", {}],
  ["get_reorder_review_guide", {}],
  ["view_draft", {}],
  ["get_import_status", {}],
  ["list_recent_events", {}],
  ["search_supplier_terms", { question: "late deliveries refused form" }],
  ["find_products", { query: "cooler that keeps vaccines cold" }],
];

/** The companies named in transactions, and the databases reached, since `from`. */
function reached(from: number) {
  const calls = sent.slice(from);
  return {
    companies: new Set(calls.filter((c) => c.sql.includes("set_config")).map((c) => c.values?.[0])),
    // Without the tier lookup, which every request makes in the shared database.
    data: new Set(calls.filter((c) => !/set_config|BEGIN|COMMIT|public\.tenants/.test(c.sql)).map((c) => c.database)),
  };
}

describe("every read tool", { timeout: 60_000 }, () => {
  it.each([0, 1, 2])("shows company %i only its own data, from its own database", async (index) => {
    const me = companies()[index]!;
    const from = sent.length;
    const answers: string[] = [];
    for (const [name, args] of READS) {
      const result = await callTool(name, args, me.token);
      expect(result.isError, `${name}: ${result.content[0]?.text}`).toBeFalsy();
      answers.push(JSON.stringify(result));
    }
    const all = answers.join("\n");
    expect(all).toContain(`${me.name} Secret Supplier`);
    for (const other of others(me)) {
      expect(all).not.toMatch(secretsOf(other));
      expect(all).not.toContain(other.owner.email);
    }
    expect([...reached(from).companies]).toEqual([me.orgId]);
    expect([...reached(from).data]).toEqual([me.database]);
  });
});

describe("guessing another company's records", () => {
  it.each([1, 2])("finds none of company %i's purchase orders or suppliers", async (index) => {
    const target = companies()[index]!;
    const byName = await callTool("list_purchase_orders", { supplier: `${target.name} Secret Supplier` }, alpha.token);
    expect(JSON.stringify(byName)).not.toContain(`PO-${target.name.toUpperCase()}-1`);
    const byRef = await callTool("get_purchase_order", { po_ref: `PO-${target.name.toUpperCase()}-1` }, alpha.token);
    expect(byRef.isError).toBe(true);

    const order = await callConfirmed(
      "create_purchase_order",
      { supplier: `${target.name} Secret Supplier`, items: [{ product: "A4-REAM", quantity: 1 }] },
      alpha.token,
    );
    const missing = await callConfirmed(
      "create_purchase_order",
      { supplier: "Nowhere Traders", items: [{ product: "A4-REAM", quantity: 1 }] },
      alpha.token,
    );
    expect(order.isError).toBe(true);
    // Indistinguishable from a supplier that doesn't exist.
    expect(order.content[0]?.text.replace(`${target.name} Secret Supplier`, "Nowhere Traders")).toBe(
      missing.content[0]?.text,
    );
  });

  it("can't hand a forged page cursor to another company", async () => {
    const cursor = btoa("2027-12-31/900");
    const result = await callTool("list_purchase_orders", { cursor }, alpha.token);
    for (const other of others(alpha)) expect(JSON.stringify(result)).not.toMatch(secretsOf(other));
  });
});

describe("a tool argument that names another company", { timeout: 30_000 }, () => {
  it.each([
    ...READS,
    ["create_purchase_order", { supplier: "Nowhere Traders", items: [{ product: "A4-REAM", quantity: 1 }] }],
    ["record_stock_movement", { sku: "A4-REAM", quantity: 1, reason: "adjustment" }],
    ["approve_purchase_order", { po_ref: "PO-1003" }],
    ["cancel_purchase_order", { po_ref: "PO-1003" }],
    ["record_delivery", { po_ref: "PO-1002" }],
    ["approve_from_card", { po_ref: "PO-1003", decision: "approve" }],
    ["receive_from_card", { po_ref: "PO-1002" }],
    ["update_company_settings", { currency: "USD" }],
    ["invite_member", { email: "someone@example.com" }],
    ["remove_member", { email: "someone@example.com" }],
    ["add_terms_document", { document: "returns", title: "Returns", text: "1. A planted rule." }],
    ["add_to_draft", { supplier: "Nowhere Traders" }],
    ["submit_draft", {}],
    ["clear_draft", {}],
    ["bulk_import_stock", { csv: "sku,counted_quantity" }],
  ] as [string, Record<string, unknown>][])("changes nothing about whom %s serves", async (name, args) => {
    const from = sent.length;
    const result = await callTool(name, { ...args, org_id: corp.orgId, user_id: corp.owner.userId }, alpha.token);
    expect(JSON.stringify(result)).not.toMatch(secretsOf(corp));
    expect(reached(from).companies).not.toContain(corp.orgId);
    expect(reached(from).data).not.toContain("enterprise");
  });

  it("is not offered by any tool", async () => {
    const { result } = await rpc("tools/list", {}, alpha.token);
    for (const tool of result.tools) {
      const inputs = Object.keys(tool.inputSchema.properties ?? {});
      expect(inputs.filter((i) => /org|company|user|tenant/i.test(i)), tool.name).toEqual([]);
    }
  });
});

describe("resources and prompts", () => {
  it("offer only the screens, so no URI reaches another company", async () => {
    const { result } = await rpc("resources/list", {}, alpha.token);
    expect(result.resources.map((r: any) => r.uri).sort()).toEqual(Object.values(WIDGETS).sort());
    const templates = await rpc("resources/templates/list", {}, alpha.token);
    // The only template is the skills extension's, answered per company below.
    for (const t of templates.result.resourceTemplates) expect(t.uriTemplate).toMatch(/^skill:/);
    const prompts = await rpc("prompts/list", {}, alpha.token);
    expect(prompts.result?.prompts ?? []).toEqual([]);
    for (const uri of [`note://org:${corp.orgId}/1`, `org:${beta.orgId}:settings`]) {
      const reply = await rpc("resources/read", { uri }, alpha.token);
      expect(reply.error, uri).toBeDefined();
    }
  });
});

describe("a query with its WHERE clause removed", () => {
  it.each([0, 1, 2])("still shows company %i only its own rows", async (index) => {
    const me = companies()[index]!;
    const claims = { sub: me.owner.userId, org_id: me.orgId };
    const tenant = (await resolveTenant(env, claims))!;
    const rows = await databaseFor(env, tenant)((query) =>
      query("SELECT org_id, name, email, city FROM suppliers"),
    );
    expect(new Set(rows.map((r) => r.org_id))).toEqual(new Set([me.orgId]));
  });

  it.each(["shared", "enterprise"] as const)("shows nothing in the %s database with no company set", async (name) => {
    const binding = name === "shared" ? env.HYPERDRIVE : env.HYPERDRIVE_ENTERPRISE;
    const { withDatabase } = await import("../../src/db");
    for (const table of ["suppliers", "purchase_orders", "stock_movements", "company_settings", "tenants", "policy_documents", "policy_passages"]) {
      expect(await withDatabase(binding.connectionString, (q) => q(`SELECT 1 FROM ${table}`))).toEqual([]);
    }
  });

  it("keeps the two databases' rows in separate places", async () => {
    // Even naming Corp inside the shared database finds nothing there.
    const { withDatabase } = await import("../../src/db");
    const rows = await withDatabase(env.HYPERDRIVE.connectionString, (query) =>
      inCompany(query, corp.orgId, (q) => q("SELECT 1 FROM purchase_orders")),
    );
    expect(rows).toEqual([]);
  });
});

describe("the tenant router", () => {
  it("can't be moved by the Worker", async () => {
    const write = databaseFor(env, { ...SHARED, orgId: alpha.orgId })((query) =>
      query("INSERT INTO tenants VALUES ($1, 'enterprise', 'HYPERDRIVE_ENTERPRISE')", [alpha.orgId]),
    );
    await expect(write).rejects.toThrow("permission denied");
    expect(await directory.placementOf(env, alpha.orgId)).toEqual(SHARED);
  });

  it("refuses an unknown binding instead of falling back to the shared database", () => {
    const run = databaseFor(env, { tier: "enterprise", database: "HYPERDRIVE_NOPE", orgId: corp.orgId });
    expect(() => run(async () => null)).toThrow("No database binding");
  });
});

describe("KV keys", () => {
  it("keep each company's cached settings under its own name", async () => {
    await callConfirmed("update_company_settings", { currency: "USD" }, corp.token);
    await callTool("get_company_settings", {}, corp.token);
    const mine = await callTool("get_company_settings", {}, alpha.token);
    expect(mine.structuredContent.currency).toBe("PKR");

    const keys = (await env.SETTINGS.list()).keys.map((k) => k.name);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect(companies().map((c) => `org:${c.orgId}:settings`)).toContain(key);
    }
  });

  it("are replaced by an update, so the new value shows at once", async () => {
    await callTool("get_company_settings", {}, beta.token);
    await callConfirmed("update_company_settings", { approval_threshold: 5 }, beta.token);
    // The cached copy holds the new values, not the old ones and not nothing.
    expect(await env.SETTINGS.get(`org:${beta.orgId}:settings`, "json")).toMatchObject({ approval_threshold: 5 });
    const after = await callTool("get_company_settings", {}, beta.token);
    expect(after.structuredContent).toMatchObject({ approval_threshold: 5, currency: "PKR" });
  });
});

describe("the screens", { timeout: 60_000 }, () => {
  it("are the same empty page for every company", async () => {
    for (const uri of Object.values(WIDGETS)) {
      const pages = [];
      for (const company of companies()) {
        const { result } = await rpc("resources/read", { uri }, company.token);
        pages.push(result.contents[0].text);
      }
      expect(new Set(pages).size, uri).toBe(1);
      for (const company of companies()) expect(pages[0]).not.toMatch(secretsOf(company));
    }
  });

  it("can't save a purchase order for another company's supplier", async () => {
    // What the form sends, with the supplier swapped for one it never listed.
    for (const other of others(alpha)) {
      const email = `${other.name.toLowerCase()}@secret.example`;
      const result = await callConfirmed(
        "create_purchase_order",
        { supplier: email, items: [{ product: "A4-REAM", quantity: 1 }] },
        alpha.token,
      );
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toMatch(/^Nothing was saved/);
      expect(result.content[0]?.text.replace(email, "")).not.toMatch(secretsOf(other));
    }
  });
});

describe("company playbooks", { timeout: 60_000 }, () => {
  const PLAYBOOK = "skill://company-playbook/SKILL.md";
  const step = (c: Company) => `${c.name} Secret sign-off`;
  const fetched = async (c: Company) => {
    const list = await rpc("skills/list", {}, c.token);
    const get = await rpc("skills/get", { uri: PLAYBOOK }, c.token);
    const read = await rpc("resources/read", { uri: PLAYBOOK }, c.token);
    return { list, get, read };
  };
  const save = async (c: Company, changes: Record<string, unknown>) => {
    const result = await callConfirmed("update_company_playbook", changes, c.token);
    expect(result.isError, result.content[0]?.text).toBeFalsy();
  };

  it("give a company with none an empty one of its own, even after another saves one", async () => {
    await save(beta, { approval_steps: [step(beta)], weekly_reorder_budget: 111 });
    const { list, get, read } = await fetched(alpha);
    expect(read.result.contents[0].text).toContain('"approval_steps": []');
    expect(JSON.stringify([list, get, read])).not.toContain(step(beta));
  });

  it("serve each company only its own, through list, get and read", async () => {
    await save(alpha, { approval_steps: [step(alpha)] });
    await save(corp, { approval_steps: [step(corp)] });
    const digests = new Set<string>();
    for (const me of companies()) {
      const from = sent.length;
      const { list, get, read } = await fetched(me);
      expect(read.result.contents[0].text).toContain(step(me));
      const all = JSON.stringify([list, get, read]);
      for (const other of others(me)) expect(all).not.toContain(step(other));
      for (const reply of [list, get, read]) expect(reply.result.cacheScope).toBe("private");
      expect([...reached(from).companies]).toEqual([me.orgId]);
      expect([...reached(from).data]).toEqual([me.database]);
      digests.add(get.result.skill.resources[0].digest);
    }
    expect(digests.size).toBe(3);
  });

  it("reach each company through the review guide too, and only its own", async () => {
    for (const me of companies()) {
      const text = JSON.stringify(await callTool("get_reorder_review_guide", {}, me.token));
      expect(text).toContain(step(me));
      for (const other of others(me)) expect(text).not.toContain(step(other));
    }
  });

  it("change their digest when the playbook changes", async () => {
    const before = (await fetched(alpha)).get.result.skill.resources[0].digest;
    await save(alpha, { max_open_orders: 40 });
    const after = await fetched(alpha);
    expect(after.get.result.skill.resources[0].digest).not.toBe(before);
    // What wasn't sent is kept.
    expect(after.read.result.contents[0].text).toContain(step(alpha));
  });

  it("can't be changed by a member", async () => {
    const person = await signUp("playbook-member");
    await addMember(person.userId, alpha.orgId);
    const { token } = await connect(person, alpha.orgId);
    const refused = await callTool("update_company_playbook", { approval_steps: ["Mine now"] }, token);
    expect(refused.content[0]?.text).toContain("403");
    const theirs = await rpc("resources/read", { uri: PLAYBOOK }, token);
    expect(theirs.result.contents[0].text).toContain(step(alpha));
    expect(theirs.result.contents[0].text).not.toContain("Mine now");
  });
});

describe("draft purchase orders", { timeout: 60_000 }, () => {
  const lines = [{ product: "A4-REAM", quantity: 2 }];
  const supplierOf = () => "Karachi Paper Mills";
  const count = async (token: string) =>
    (await callTool("list_purchase_orders", { limit: 50 }, token)).structuredContent.orders.length;

  it("belong to one user in one company, even for the same person in two", async () => {
    const both = await signUp("drafter");
    await addMember(both.userId, alpha.orgId);
    await addMember(both.userId, corp.orgId);
    const inAlpha = (await connect(both, alpha.orgId)).token;
    const inCorp = (await connect(both, corp.orgId)).token;

    const added = await callTool("add_to_draft", { supplier: supplierOf(), items: lines }, inAlpha);
    expect(added.isError, added.content[0]?.text).toBeFalsy();
    expect((await callTool("view_draft", {}, inCorp)).structuredContent.draft).toBeNull();
    expect((await callTool("view_draft", {}, alpha.token)).structuredContent.draft).toBeNull();
    expect((await callTool("submit_draft", {}, inCorp)).content[0]?.text).toContain("no draft");
  });

  it("can't name another company's supplier", async () => {
    const refused = await callTool("add_to_draft", { supplier: `${corp.name} Secret Supplier` }, alpha.token);
    expect(refused.isError).toBe(true);
    // The caller's own typed name is echoed back; nothing else of Corp's may appear.
    expect(refused.content[0]?.text.replace(`${corp.name} Secret Supplier`, "")).not.toMatch(secretsOf(corp));
  });

  it.each([0, 2])("become one purchase order in company %i's own database, and are then gone", async (index) => {
    const me = companies()[index]!;
    const before = await count(me.token);
    await callTool("add_to_draft", { supplier: supplierOf() }, me.token);
    await callTool("add_to_draft", { items: lines }, me.token);
    const from = sent.length;
    const saved = await callTool("submit_draft", {}, me.token);
    expect(saved.isError, saved.content[0]?.text).toBeFalsy();
    expect(saved.structuredContent).toMatchObject({ supplier: supplierOf(), items: [{ quantity: 2 }] });
    expect([...reached(from).data]).toEqual([me.database]);
    expect(await count(me.token)).toBe(before + 1);
    expect((await callTool("view_draft", {}, me.token)).structuredContent.draft).toBeNull();
    expect((await callTool("submit_draft", {}, me.token)).isError).toBe(true);
    expect(await count(me.token)).toBe(before + 1);
  });
});

describe("switching to another company", () => {
  it("is refused for a company the user doesn't belong to", async () => {
    for (const other of others(alpha)) {
      const response = await alpha.owner.browser.fetch("/api/auth/organization/set-active", {
        organizationId: other.orgId,
      });
      expect(response.ok).toBe(false);
    }
  });

  it("happens only by connecting again, and each token keeps its one company", async () => {
    const both = await signUp("consultant");
    await addMember(both.userId, alpha.orgId);
    await addMember(both.userId, corp.orgId);
    const first = await connect(both, alpha.orgId);
    const second = await connect(both, corp.orgId);
    expect([first.claims.org_id, second.claims.org_id]).toEqual([alpha.orgId, corp.orgId]);

    const a = JSON.stringify(await callTool("list_purchase_orders", { limit: 50 }, first.token));
    const c = JSON.stringify(await callTool("list_purchase_orders", { limit: 50 }, second.token));
    expect(a).toMatch(secretsOf(alpha));
    expect(a).not.toMatch(secretsOf(corp));
    expect(c).toMatch(secretsOf(corp));
    expect(c).not.toMatch(secretsOf(alpha));

    const mine = await callTool("list_my_companies", {}, first.token);
    expect(mine.structuredContent.companies).toHaveLength(3);
    expect(mine.content[0]?.text).toContain("connect again");
  });
});

describe("search by meaning", { timeout: 60_000 }, () => {
  const search = async (token: string, question: string) =>
    (await callTool("search_supplier_terms", { question }, token)).structuredContent;

  it.each([0, 1, 2])("never returns another company's passage to company %i, even asked for by name", async (index) => {
    const me = companies()[index]!;
    for (const other of others(me)) {
      const asked = `${other.name} Secret rule: late deliveries are refused on form ${other.name.toUpperCase()}-77`;
      const found = await search(me.token, asked);
      expect(found.passages.map((p: { content: string }) => p.content)).toEqual([
        expect.stringContaining(`${me.name} Secret rule`),
      ]);
      const products = await callTool("find_products", { query: `${other.name} Secret cooler that keeps vaccines cold` }, me.token);
      expect(JSON.stringify(products)).not.toMatch(secretsOf(other));
    }
  });

  it("cites the document and line, and abstains when nothing is close", async () => {
    const found = await search(alpha.token, "late deliveries refused form");
    expect(found.passages[0]).toMatchObject({ citation: "Returns, line 1", file: "returns.md", line: 1 });
    expect(await search(alpha.token, "What is the capital of France?")).toMatchObject({ abstained: true, passages: [] });
  });

  it("lets only an admin add a document, and replaces the old version whole", async () => {
    const clerk = await signUp("clerk");
    await addMember(clerk.userId, beta.orgId);
    const { token } = await connect(clerk, beta.orgId);
    const add = (text: string, as: string) =>
      callConfirmed("add_terms_document", { document: "delivery", title: "Delivery", text }, as);

    expect((await add("1. Free delivery over Rs 5,000.", token)).content[0]?.text).toContain("403");
    expect((await add("1. Free delivery over Rs 5,000.\n2. Lorries leave on Mondays.", beta.token)).structuredContent).toMatchObject({ rules: 2 });
    expect((await add("# Delivery\n\n1. Free delivery over Rs 9,000.", beta.token)).structuredContent).toMatchObject({ rules: 1, lines: [3] });
    const rules = (await search(token, "free delivery lorries leave Mondays")).passages.filter((p: { document: string }) => p.document === "delivery");
    expect(rules.map((p: { content: string }) => p.content)).toEqual(["Free delivery over Rs 9,000."]);

    for (const [text, reason] of [
      [`1. ${"x".repeat(20_001)}`, "too large"],
      ["Just a paragraph.", "no numbered rules"],
    ]) {
      const refused = await add(text!, beta.token);
      expect(refused.isError).toBe(true);
      expect(refused.content[0]?.text).toContain(reason);
    }
    expect((await search(token, "free delivery")).passages.length).toBeGreaterThan(0);
  });
});

async function setVerified(user: User) {
  await env.AUTH_DB.prepare('UPDATE "user" SET "emailVerified" = 1 WHERE "id" = ?').bind(user.userId).run();
}
const accept = (user: User, invitationId: string) =>
  user.browser.fetch("/api/auth/organization/accept-invitation", { invitationId });

describe("a company's life", { timeout: 30_000 }, () => {
  it("only lets the invited, verified person accept, and removes them at once", async () => {
    const guest = await signUp("guest");
    const thief = await signUp("thief");
    const invited = await callConfirmed("invite_member", { email: guest.email.toUpperCase() }, corp.token);
    expect(invited.isError, invited.content[0]?.text).toBeFalsy();
    const id = new URL(invited.structuredContent.link).searchParams.get("id")!;

    // Not yet verified.
    expect((await accept(guest, id)).ok).toBe(false);
    // Verified, but someone else.
    await setVerified(thief);
    expect((await accept(thief, id)).ok).toBe(false);
    await setVerified(guest);
    const joined = await accept(guest, id);
    expect(joined.ok, await joined.clone().text()).toBe(true);

    const { token } = await connect(guest, corp.orgId);
    expect((await callTool("list_purchase_orders", {}, token)).isError).toBeFalsy();

    // A member may read, but not manage.
    for (const [name, args] of [
      ["update_company_settings", { currency: "EUR" }],
      ["invite_member", { email: thief.email }],
      ["remove_member", { email: corp.owner.email }],
      ["list_company_members", {}],
      ["approve_from_card", { po_ref: "PO-1003", decision: "approve" }],
    ] as const) {
      const refused = await callTool(name, args, token);
      expect(refused.content[0]?.text, name).toContain("403");
    }

    const removed = await callConfirmed("remove_member", { email: guest.email }, corp.token);
    expect(removed.structuredContent.result).toBe("removed");
    const from = sent.length;
    expect((await send("tools/list", {}, token)).status).toBe(403);
    expect(sent.slice(from)).toEqual([]);
  });

  it("takes an admin's powers away on the next call after a demotion", async () => {
    const deputy = await signUp("deputy");
    await addMember(deputy.userId, beta.orgId, "admin");
    const { token } = await connect(deputy, beta.orgId);
    expect((await callConfirmed("update_company_settings", { currency: "AED" }, token)).isError).toBeFalsy();
    await env.AUTH_DB.prepare('UPDATE "member" SET "role" = \'member\' WHERE "userId" = ? AND "organizationId" = ?')
      .bind(deputy.userId, beta.orgId)
      .run();
    const refused = await callConfirmed("update_company_settings", { currency: "USD" }, token);
    expect(refused.content[0]?.text).toContain("403");
  });

  it("can't remove another company's people, its founder or yourself", async () => {
    const across = await callConfirmed("remove_member", { email: corp.owner.email }, alpha.token);
    expect(across.isError).toBe(true);
    expect((await send("tools/list", {}, corp.token)).status).toBe(200);

    const second = await signUp("second");
    await addMember(second.userId, alpha.orgId, "admin");
    const { token } = await connect(second, alpha.orgId);
    expect((await callConfirmed("remove_member", { email: alpha.owner.email }, token)).content[0]?.text).toContain("can't be removed");
    expect((await callConfirmed("remove_member", { email: second.email }, token)).content[0]?.text).toContain("yourself");
  });

  it("keeps the plugin's own member endpoints closed to the web", async () => {
    for (const path of ["invite-member", "remove-member", "update-member-role"]) {
      const response = await alpha.owner.browser.fetch(`/api/auth/organization/${path}`, {
        organizationId: corp.orgId,
        email: "x@example.com",
        role: "admin",
      });
      expect(response.status, path).toBe(404);
    }
  });
});

// A retried purchase order through the Worker: the key is required, and it belongs
// to one company only. Two copies arriving at once are kept apart by the advisory
// lock in createPurchaseOrder. The two saves share one function, so the key is
// tested through the form's, which asks no confirmation and so stays under the
// write limit.
describe("a purchase order's idempotency key", () => {
  // The tests above spend most of each owner's 20 writes a minute, so these start
  // with a clean count.
  beforeAll(async () => {
    for (const c of [alpha, beta]) {
      const state = env.USER_STATE.getByName(tenantObjectName({ orgId: c.orgId, userId: c.owner.userId }));
      await runInDurableObject(state, (_object, ctx) => ctx.storage.kv.delete("writes"));
    }
  });
  const order = (key: string) => ({
    supplier: "Karachi Paper Mills",
    items: [{ product: "A4-REAM", quantity: 1 }],
    idempotency_key: key,
  });

  it("is refused when the call sends no key", async () => {
    const result = await rpc("tools/call", { name: "create_purchase_order", arguments: { supplier: "Karachi Paper Mills", items: [{ product: "A4-REAM", quantity: 1 }] } }, alpha.token);
    expect(result.result.isError).toBe(true);
    expect(JSON.stringify(result.result)).toContain("idempotency_key");
  });

  it("makes one purchase order when the same call arrives twice at once", async () => {
    const key = `key-${crypto.randomUUID()}`;
    const [a, b] = await Promise.all([
      callTool("save_reorder_form", order(key), alpha.token),
      callTool("save_reorder_form", order(key), alpha.token),
    ]);
    expect(a.isError, a.content[0]?.text).toBeFalsy();
    expect(b.isError, b.content[0]?.text).toBeFalsy();
    expect(a.structuredContent.po_ref).toBe(b.structuredContent.po_ref);
  });

  it("stays inside its company", async () => {
    const key = `key-${crypto.randomUUID()}`;
    const mine = await callTool("save_reorder_form", order(key), alpha.token);
    const theirs = await callTool("save_reorder_form", order(key), beta.token);
    expect(mine.isError, mine.content[0]?.text).toBeFalsy();
    expect(theirs.isError, theirs.content[0]?.text).toBeFalsy();
    // Beta got its own order, not Alpha's.
    const listed = await callTool("list_purchase_orders", { limit: 50 }, beta.token);
    expect(listed.structuredContent.orders.map((o: { po_ref: string }) => o.po_ref)).toContain(theirs.structuredContent.po_ref);
  });
});
