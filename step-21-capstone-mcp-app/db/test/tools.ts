// Runs the real tool handlers against the test database, and holds the second
// company's data that the tests share.
import type { McpServer } from "@modelcontextprotocol/server";
import { registerOrderTools } from "../../src/tools/orders";
import { registerStockTools } from "../../src/tools/stock";
import type { InventoryDatabase } from "../../src/tools/database";
import { registerSearchTools } from "../../src/tools/search";
import type { Embedder } from "../../src/search/embeddings";

// Points at the vector every test row holds, so a search finds what it may see.
const near: Embedder = {
  model: "test-words-v1",
  thresholds: { policy: -1, product: -1 },
  embed: async (texts) => texts.map(() => new Array<number>(1024).fill(0.1)),
};

// A second company with easy to spot stock. Its ids repeat demo's, so a join
// that forgot org_id would mix the two up. Its purchase order is the newest, and
// its number the highest.
export const RIVAL = `
INSERT INTO suppliers VALUES ('rival', 1, 'Rival Secret Supplier', 'secret@rival.example', 'Secretville', 3);
INSERT INTO categories VALUES ('rival', 1, 'Secret Goods');
INSERT INTO products VALUES ('rival', 1, 'RIVAL-SECRET', 1, 1, 'Secret Widget', 999999, 5, 20);
INSERT INTO purchase_orders (org_id, po_id, po_ref, supplier_id, status, progress, created_at)
  VALUES ('rival', 1, 'PO-9999', 1, 'sent', 'Sent', '2027-03-15');
INSERT INTO purchase_order_lines VALUES ('rival', 1, 1, 9, 999999);
INSERT INTO stock_movements (org_id, product_id, quantity, reason, note) VALUES ('rival', 1, 3, 'count', 'first count');`;

interface ToolAnswer {
  isError?: boolean;
  content: { text: string }[];
  structuredContent?: any; // any: each tool returns a different shape.
}

type Handler = (input: unknown) => Promise<ToolAnswer>;

/** Registers the database tools for a company and returns a way to call them. */
export function toolsFor(orgId: string, db: InventoryDatabase) {
  const tools = new Map<string, { parse: (args: unknown) => unknown; handler: Handler }>();
  const server = {
    registerTool(name: string, config: { inputSchema: { parse(a: unknown): unknown } }, handler: Handler) {
      tools.set(name, { parse: (args) => config.inputSchema.parse(args), handler });
    },
  } as unknown as McpServer;
  const tenant = { orgId, userId: "tester", role: "member" as const, tier: "shared" as const, database: "HYPERDRIVE" };
  // These tests are about the data. Confirmations are tested in test/security/.
  const go = async () => ({ go: true as const });
  registerStockTools(server, db, tenant, go);
  registerOrderTools(server, db, tenant, go, db, { start: async () => {} } as never);
  registerSearchTools(server, db, near, tenant, go);

  return (name: string, args: object) => {
    const tool = tools.get(name)!;
    // Input is checked first, as the SDK does.
    const withKey = name === "create_purchase_order" && !("idempotency_key" in args) ? { ...args, idempotency_key: crypto.randomUUID() } : args;
    return tool.handler(tool.parse(withKey));
  };
}
