// Runs the real tool handlers against the test database, and holds the second
// company's data that the tests share.
import type { McpServer } from "@modelcontextprotocol/server";
import { registerDashboardTools } from "../../src/tools/dashboard";
import { registerOrderTools } from "../../src/tools/orders";
import { registerSalesTools, type SalesDatabase } from "../../src/tools/sales";
import { registerSearchTools } from "../../src/tools/search";
import type { Embedder } from "../../src/search/embeddings";

// Points at the vector every test row holds, so a search finds what it may see.
const near: Embedder = {
  model: "test-words-v1",
  thresholds: { policy: -1, product: -1 },
  embed: async (texts) => texts.map(() => new Array<number>(1024).fill(0.1)),
};

// A second company with easy to spot sales. Its ids repeat demo's, so a join
// that forgot org_id would mix the two up. Its order is the newest, and its order
// number the highest.
export const RIVAL = `
INSERT INTO staging.flat_sales VALUES
  ('rival', 1, 'SO-9999', '2027-03-15', 'Rival Secret Shop', 'secret@rival.example',
   'Secretville', 'Secret Widget', 'Secret Goods', '999999.00', '9');
INSERT INTO staging.sales_1nf (org_id, order_ref, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
  VALUES ('rival', 'SO-9999', '2027-03-15', 'Rival Secret Shop', 'secret@rival.example', 'Secretville', 'Secret Widget', 'Secret Goods', 999999, 9);
INSERT INTO staging.orders_2nf (org_id, order_ref, order_date, customer_name, customer_email, customer_city)
  VALUES ('rival', 'SO-9999', '2027-03-15', 'Rival Secret Shop', 'secret@rival.example', 'Secretville');
INSERT INTO staging.products_2nf (org_id, product_name, category, list_price)
  VALUES ('rival', 'Secret Widget', 'Secret Goods', 999999);
INSERT INTO staging.order_items_2nf (org_id, order_ref, product_name, quantity, unit_price)
  VALUES ('rival', 'SO-9999', 'Secret Widget', 9, 999999);
INSERT INTO customers VALUES ('rival', 1, 'Rival Secret Shop', 'secret@rival.example', 'Secretville');
INSERT INTO categories VALUES ('rival', 1, 'Secret Goods');
INSERT INTO products VALUES ('rival', 1, 1, 'Secret Widget', 999999);
INSERT INTO orders VALUES ('rival', 1, 1, 'SO-9999', '2027-03-15');
INSERT INTO order_items VALUES ('rival', 1, 1, 9, 999999);`;

interface ToolAnswer {
  isError?: boolean;
  content: { text: string }[];
  structuredContent?: any; // any: each tool returns a different shape.
}

type Handler = (input: unknown) => Promise<ToolAnswer>;

/** Registers the database tools for a company and returns a way to call them. */
export function toolsFor(orgId: string, db: SalesDatabase) {
  const tools = new Map<string, { parse: (args: unknown) => unknown; handler: Handler }>();
  const server = {
    registerTool(name: string, config: { inputSchema: { parse(a: unknown): unknown } }, handler: Handler) {
      tools.set(name, { parse: (args) => config.inputSchema.parse(args), handler });
    },
  } as unknown as McpServer;
  const tenant = { orgId, userId: "tester", role: "member" as const, tier: "shared" as const, database: "HYPERDRIVE" };
  registerSalesTools(server, db, tenant);
  registerOrderTools(server, db, tenant, async () => ({ go: true }));
  registerDashboardTools(server, db, tenant);
  // These tests are about the data. Confirmations are tested in test/security/.
  registerSearchTools(server, db, near, tenant, async () => ({ go: true }));

  return (name: string, args: object) => {
    const tool = tools.get(name)!;
    // Input is checked first, as the SDK does.
    const withKey = name === "create_order" && !("idempotency_key" in args) ? { ...args, idempotency_key: crypto.randomUUID() } : args;
    return tool.handler(tool.parse(withKey));
  };
}
