// The stock tools: what is on hand, what is low, what the database holds, and one
// small write that records a movement. The company always comes from the
// verified sign-in, and no tool accepts SQL or a company id.
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { inventoryDashboard } from "../inventory/dashboard";
import { answerQuestion, QUESTION_NAMES, QUESTIONS, type Row } from "../inventory/questions";
import { describeSchema } from "../inventory/schema";
import {
  findProducts,
  GROUPING_NAMES,
  inventorySummary,
  MOVEMENT_REASONS,
  recordMovement,
  stockLevels,
} from "../inventory/stock";
import { listSuppliers } from "../inventory/suppliers";
import { readSettings } from "../company/settings";
import { confirmationFields, type Confirm } from "../security/confirm";
import type { Tenant } from "../tenant";
import { WIDGETS } from "../widgets/uris";
import { asTable, choices, type InventoryDatabase } from "./database";
import { databaseError, onScreen, toolError } from "./results";

const READ_ONLY = { readOnlyHint: true, openWorldHint: false };

const NO_DATA =
  "This company has no stock data yet. Don't retry. Tell the user an administrator needs to load it.";

const cell = z.union([z.string(), z.number(), z.null()]);
const row = z.record(z.string(), cell);

const stockRow = z.object({
  sku: z.string(),
  name: z.string(),
  category: z.string(),
  supplier: z.string(),
  on_hand: z.number(),
  reorder_point: z.number(),
  reorder_qty: z.number(),
  on_order: z.number(),
  status: z.enum(["low", "ok"]),
  suggested_qty: z.number(),
});
const summaryRow = z.object({ label: z.string(), products: z.number(), units: z.number(), value: z.number(), low: z.number() });
const part = (about: string) => z.string().trim().min(1).max(100).optional().describe(about);

export function registerStockTools(
  server: McpServer,
  db: InventoryDatabase,
  { orgId, userId }: Tenant,
  /** Asks the user before a movement is recorded. */
  confirm: Confirm,
  /** The database, for a change that raises events. */
  saving: InventoryDatabase = db,
): void {
  server.registerTool(
    "describe_schema",
    {
      title: "Describe the inventory database",
      description:
        "Show the inventory database design: its tables, columns, primary and foreign keys, and how many rows the user's company has in each. Use it when the user asks how the data is organised, or what can be asked about.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        tables: z.array(
          z.object({
            name: z.string(),
            about: z.string(),
            rows: z.number(),
            columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
            keys: z.array(z.string()),
          }),
        ),
      }),
      annotations: READ_ONLY,
    },
    async () => {
      try {
        const tables = await db((query) => describeSchema(query, orgId));
        const text = tables
          .map(
            (t) =>
              `${t.name} (${t.rows} rows): ${t.about}\n  columns: ${t.columns
                .map((c) => `${c.name} ${c.type}`)
                .join(", ")}\n  ${t.keys.join("\n  ")}`,
          )
          .join("\n\n");
        return {
          content: [{ type: "text", text: `Every table has org_id, the company that owns the row.\n\n${text}` }],
          structuredContent: { tables },
        };
      } catch (error) {
        return databaseError("describe the database", error, { orgId });
      }
    },
  );

  registerAppTool(
    server,
    "get_stock_levels",
    {
      title: "Stock levels: what is on hand and what is low",
      _meta: { ui: { resourceUri: WIDGETS.stock } },
      description:
        "Show the user's company's stock as a table: units on hand, the reorder point, units already on order and what to reorder, lowest stock first, with low products marked. Use it whenever the user asks what is on hand, what is low or running out, what to reorder, or how much of a product there is. Filter by category, supplier, or part of a product's name or its SKU, or ask for only the low products. For a total by category or supplier, use get_inventory_summary. For how the whole stockroom is doing, use show_inventory_dashboard. To order what is low, use open_reorder_form.",
      inputSchema: z.strictObject({
        category: part("A category's exact name, such as Paper."),
        supplier: part("Part of a supplier's name."),
        search: part("Part of a product's name, or its exact SKU."),
        only_low: z.boolean().default(false).describe("True to list only products at or below their reorder point."),
        limit: z.number().int().min(1).max(100).default(25).describe("Most products to return."),
      }),
      outputSchema: z.object({
        rows: z.array(stockRow),
        // How many products match, including any left out by the limit.
        total: z.number(),
        low: z.number(),
      }),
      annotations: READ_ONLY,
    },
    async ({ category, supplier, search, only_low, limit }) => {
      try {
        const result = await db((query) => stockLevels(query, orgId, { category, supplier, search, onlyLow: only_low }, limit));
        const { rows, total, low } = result;
        const text = rows.length
          ? `${onScreen("an interactive stock table")}\n\n${asTable(rows.map((r) => ({ ...r })))}\nShowing ${rows.length} of ${total} products, ${low} low. suggested_qty is what to reorder now: a low product whose stock plus open orders is still at or below its reorder point.`
          : "No products match those filters.";
        return { content: [{ type: "text", text }], structuredContent: result };
      } catch (error) {
        return databaseError("read the stock levels", error, { orgId });
      }
    },
  );

  server.registerTool(
    "get_inventory_summary",
    {
      title: "Stock totals by category or supplier",
      description:
        "Totals for the user's company's stock grouped one way, by category or by supplier: how many products, units on hand, what the stock cost and how many products are low. Use it for a breakdown (\"how much stock do we hold in Paper?\", \"what is our stock worth by supplier?\"). For single products, use get_stock_levels. For the whole picture on one screen, use show_inventory_dashboard. Amounts are in the company's currency, which get_company_settings gives; don't name a currency you haven't read.",
      inputSchema: z.strictObject({ group_by: z.enum(GROUPING_NAMES).describe("What each row of the summary is.") }),
      outputSchema: z.object({ group_by: z.enum(GROUPING_NAMES), rows: z.array(summaryRow) }),
      annotations: READ_ONLY,
    },
    async ({ group_by }) => {
      try {
        const rows = await db((query) => inventorySummary(query, orgId, group_by));
        if (!rows.length) return { content: [{ type: "text", text: NO_DATA }], isError: true };
        return {
          content: [{ type: "text", text: asTable(rows.map((r) => ({ ...r }))) }],
          structuredContent: { group_by, rows },
        };
      } catch (error) {
        return databaseError("summarize the stock", error, { orgId });
      }
    },
  );

  registerAppTool(
    server,
    "show_inventory_dashboard",
    {
      title: "Inventory dashboard",
      _meta: { ui: { resourceUri: WIDGETS.dashboard } },
      description:
        "A dashboard of how the user's company's stockroom is doing right now: stock value, products and units, how many are low or out of stock, purchase orders still on their way, the products furthest below their reorder point, and stock by category. Use it first when the user asks for an overview, a dashboard, a stock check or \"how are we doing on stock?\". It reads the company's currency itself, so don't call get_company_settings first. This one tool is the whole overview: never build an overview from get_stock_levels, list_purchase_orders and other reads. For the full list of products, use get_stock_levels.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        currency: z.string(),
        totals: z.object({
          products: z.number(),
          units: z.number(),
          stock_value: z.number(),
          low: z.number(),
          out_of_stock: z.number(),
          open_orders: z.number(),
          open_value: z.number(),
        }),
        low_products: z.array(stockRow),
        by_category: z.array(summaryRow),
        by_supplier: z.array(summaryRow),
      }),
      annotations: READ_ONLY,
    },
    async () => {
      try {
        const result = await db(async (query) => {
          const settings = await readSettings(query, orgId);
          return { currency: settings.currency, ...(await inventoryDashboard(query, orgId)) };
        });
        const { totals: t } = result;
        const text = [
          onScreen("a dashboard"),
          "",
          `In ${result.currency}: stock worth ${t.stock_value} (${t.units} units in ${t.products} products), ${t.low} low, ${t.out_of_stock} out of stock; ${t.open_orders} purchase orders on their way, worth ${t.open_value}.`,
          `Lowest: ${result.low_products.map((p) => `${p.name} ${p.on_hand}/${p.reorder_point}`).join("; ") || "none"}.`,
        ].join("\n");
        return { content: [{ type: "text", text }], structuredContent: result };
      } catch (error) {
        return databaseError("build the dashboard", error, { orgId });
      }
    },
  );

  server.registerTool(
    "answer_inventory_question",
    {
      title: "Answer an inventory question",
      description: `Use it for late deliveries ("which deliveries are late?"), slow or fast movers, cost changes and supplier lead times. Not for stock tables, totals or the dashboard: for what is on hand or low use get_stock_levels, for totals by category or supplier use get_inventory_summary, for an overview use show_inventory_dashboard. Use this tool for the other questions these ready-made reports answer. Choose the closest one. If none fits, tell the user which reports exist; don't guess numbers. Don't name a currency unless get_company_settings gave it.\n${choices(QUESTIONS)}`,
      inputSchema: z.strictObject({ question: z.enum(QUESTION_NAMES).describe("The report to run.") }),
      outputSchema: z.object({ question: z.enum(QUESTION_NAMES), about: z.string(), rows: z.array(row) }),
      annotations: READ_ONLY,
    },
    async ({ question }) => {
      try {
        const rows: Row[] = await db((query) => answerQuestion(query, orgId, question));
        if (!rows.length) {
          const tables = await db((query) => describeSchema(query, orgId));
          if (tables.every((table) => table.rows === 0)) return { content: [{ type: "text", text: NO_DATA }], isError: true };
        }
        const { asks: about } = QUESTIONS[question];
        return { content: [{ type: "text", text: `${about}\n${asTable(rows)}` }], structuredContent: { question, about, rows } };
      } catch (error) {
        return databaseError("answer that question", error, { orgId });
      }
    },
  );

  // Listing by name or SKU with no embedding: for checking a name before an order.
  server.registerTool(
    "lookup_product",
    {
      title: "Look up a product by name or SKU",
      description:
        "Look up products whose name contains some text, or whose SKU matches, and show each one's SKU, supplier, unit cost and stock on hand. Use it to check a name or SKU before ordering or recording stock. To find products by what they are for, use find_products instead.",
      inputSchema: z.strictObject({
        text: z.string().trim().min(1).max(100).describe("Part of the product's name, or its exact SKU."),
        limit: z.number().int().min(1).max(25).default(10).describe("Most products to return."),
      }),
      outputSchema: z.object({
        products: z.array(
          z.object({ sku: z.string(), name: z.string(), category: z.string(), supplier: z.string(), unit_cost: z.number(), on_hand: z.number() }),
        ),
      }),
      annotations: READ_ONLY,
    },
    async ({ text, limit }) => {
      try {
        const products = await db((query) => findProducts(query, orgId, text, limit));
        if (!products.length) return toolError(`No product matches "${text}". Try part of the name, or use get_stock_levels to list products.`);
        return {
          content: [{ type: "text", text: asTable(products.map((p) => ({ ...p }))) }],
          structuredContent: { products },
        };
      } catch (error) {
        return databaseError("look up the product", error, { orgId });
      }
    },
  );

  server.registerTool(
    "list_suppliers",
    {
      title: "List the suppliers",
      description:
        "List the company's suppliers: name, email, city, lead time in days, how many products each supplies and how many purchase orders are still open with them. Use it for \"who are our suppliers?\", \"how long does Lahore Writing Co take?\" or \"which supplier has orders open?\", and to check a supplier's exact name before an order. For what a supplier's written terms say (minimums, payment, returns), use search_supplier_terms instead.",
      inputSchema: z.strictObject({
        text: z.string().trim().min(1).max(100).optional().describe("Part of the supplier's name or city. Leave it out to list all."),
        limit: z.number().int().min(1).max(50).default(25).describe("Most suppliers to return."),
      }),
      outputSchema: z.object({
        suppliers: z.array(
          z.object({ name: z.string(), email: z.string(), city: z.string(), lead_days: z.number(), products: z.number(), open_orders: z.number() }),
        ),
      }),
      annotations: READ_ONLY,
    },
    async ({ text, limit }) => {
      try {
        const suppliers = await db((query) => listSuppliers(query, orgId, text, limit));
        if (!suppliers.length) return toolError(text ? `No supplier matches "${text}". Call list_suppliers with no text to see them all.` : NO_DATA);
        return {
          content: [{ type: "text", text: asTable(suppliers.map((s) => ({ ...s }))) }],
          structuredContent: { suppliers },
        };
      } catch (error) {
        return databaseError("list the suppliers", error, { orgId });
      }
    },
  );

  server.registerTool(
    "record_stock_movement",
    {
      title: "Record a stock movement",
      description:
        "Record one change to a product's stock: a sale (negative quantity), an adjustment (positive or negative, such as breakage) or a count (the units counted on the shelf, which sets stock to that number). It changes real stock, so the user confirms the product and quantity before it is saved. Identify the product by SKU (lookup_product gives it). Deliveries are not recorded here: they come through record_delivery for the purchase order. If the change takes a product to or below its reorder point, a stock.low event is raised.",
      inputSchema: z.strictObject({
        sku: z.string().trim().min(2).max(32).describe("The product's SKU, such as WB-MARK-6."),
        quantity: z.number().int().min(-100_000).max(100_000).describe("For a count, the units counted. Otherwise the change: negative takes stock out."),
        reason: z.enum(MOVEMENT_REASONS),
        note: z.string().trim().max(200).optional().describe("Why, in the user's words."),
        ...confirmationFields,
      }),
      outputSchema: z.object({
        sku: z.string(),
        name: z.string(),
        change: z.number(),
        on_hand: z.number(),
        reorder_point: z.number(),
        low: z.boolean(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ confirmation_token, typed_confirmation, ...input }, ctx) => {
      const gate = await confirm(
        ctx,
        {
          tool: "record_stock_movement",
          args: input,
          summary: `This records a ${input.reason} of ${input.quantity} for ${input.sku}${input.note ? ` ("${input.note}")` : ""}. ${input.reason === "count" ? "Stock is set to the counted number." : "Stock changes by that amount."}`,
          word: "record",
        },
        { confirmation_token, typed_confirmation },
      );
      if (!gate.go) return gate.result;
      try {
        const result = await saving((query) => recordMovement(query, orgId, userId, input));
        if ("problem" in result) return toolError(`Nothing was recorded. ${result.problem}`);
        return {
          content: [
            {
              type: "text",
              text: `Recorded ${result.change > 0 ? "+" : ""}${result.change} for ${result.name} (${result.sku}). On hand: ${result.on_hand}, reorder point ${result.reorder_point}${result.low ? ". It is now low." : "."}`,
            },
          ],
          structuredContent: { ...result },
        };
      } catch (error) {
        return databaseError("record the movement", error, { orgId });
      }
    },
  );
}
