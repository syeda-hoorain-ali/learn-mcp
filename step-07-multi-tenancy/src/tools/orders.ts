// The order tools: two that read in small pieces, and the one that writes. No
// tool accepts SQL, a company or a user. Those come from the verified sign-in.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createOrder, decodeCursor, GROUPING_NAMES, listOrders, salesSummary } from "../sales/orders";
import type { Tenant } from "../tenant";
import { databaseError, toolError } from "./results";
import { asTable, type SalesDatabase } from "./sales";

const READ_ONLY = { readOnlyHint: true, openWorldHint: false };

const day = (about: string) => z.iso.date().optional().describe(`${about} As YYYY-MM-DD.`);
const from = day("Only orders on or after this day.");
const to = day("Only orders on or before this day.");
const part = (about: string) => z.string().trim().min(1).max(100).optional().describe(about);
const BACKWARDS = "'from' is after 'to'. Swap them and try again.";

const totals = { orders: z.number(), units: z.number(), revenue: z.number() };

export function registerOrderTools(
  server: McpServer,
  db: SalesDatabase,
  { orgId, userId }: Tenant,
): void {
  server.registerTool(
    "list_orders",
    {
      title: "List orders",
      description:
        "List the user's company's orders, newest first, one page at a time. Filter by date range, customer or product. For totals, use get_sales_summary instead of adding up pages. For the next page, call again with the same filters and the returned next_cursor.",
      inputSchema: z.object({
        from,
        to,
        customer: part("Part of a customer's name."),
        product: part("Part of a product's name. Orders containing it are listed."),
        limit: z.number().int().min(1).max(50).default(20).describe("Orders on a page."),
        cursor: z.string().max(100).optional().describe("next_cursor from the previous page."),
      }),
      outputSchema: z.object({
        orders: z.array(
          z.object({
            order_ref: z.string(),
            order_date: z.string(),
            customer: z.string(),
            city: z.string(),
            products: z.string(),
            total: z.number(),
          }),
        ),
        next_cursor: z.string().nullable(),
      }),
      annotations: READ_ONLY,
    },
    async ({ limit, cursor, ...filters }) => {
      if (filters.from && filters.to && filters.from > filters.to) return toolError(BACKWARDS);
      const after = cursor ? decodeCursor(cursor) : null;
      if (cursor && !after) {
        return toolError("That cursor isn't valid. Call again without a cursor to start over.");
      }
      try {
        const { orders, nextCursor } = await db((query) =>
          listOrders(query, orgId, filters, limit, after),
        );
        const more = nextCursor
          ? `There are more orders. For the next page use cursor "${nextCursor}".`
          : "That is the last page.";
        const text = orders.length
          ? `${asTable(orders.map((order) => ({ ...order })))}\n${more}`
          : "No orders match those filters.";
        return {
          content: [{ type: "text", text }],
          structuredContent: { orders, next_cursor: nextCursor },
        };
      } catch (error) {
        return databaseError("list the orders", error, { orgId });
      }
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Summarize sales",
      description:
        "Totals of orders, units and revenue for the user's company, grouped by month, product or customer, optionally within a date range. Months are newest first; products and customers are highest revenue first.",
      inputSchema: z.object({
        group_by: z.enum(GROUPING_NAMES).describe("What each row of the summary is."),
        from,
        to,
        limit: z.number().int().min(1).max(50).default(12).describe("Most rows to return."),
      }),
      outputSchema: z.object({
        group_by: z.enum(GROUPING_NAMES),
        rows: z.array(z.object({ label: z.string(), ...totals })),
        // How many groups there are, including any left out.
        groups: z.number(),
        totals: z.object(totals),
      }),
      annotations: READ_ONLY,
    },
    async ({ group_by, limit, ...range }) => {
      if (range.from && range.to && range.from > range.to) return toolError(BACKWARDS);
      try {
        const result = await db((query) => salesSummary(query, orgId, group_by, range, limit));
        const { rows, groups, totals: all } = result;
        const text = rows.length
          ? `${asTable(rows.map((r) => ({ ...r })))}\nShowing ${rows.length} of ${groups} groups. Whole range: ${all.orders} orders, ${all.units} units, revenue ${all.revenue}.`
          : "No sales in that range.";
        return {
          content: [{ type: "text", text }],
          structuredContent: { group_by, ...result },
        };
      } catch (error) {
        return databaseError("summarize the sales", error, { orgId });
      }
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Record a new order",
      description:
        "Record a new sales order for one of the user's company's customers, dated today (UTC). It saves real data and can't be undone from here, so first confirm the customer, products and quantities with the user. The server sets the price from the catalog and the order number. Always send the required idempotency_key: a new random value (for example a UUID) for each new order, and the same value again if you must retry after an error or a lost answer. A retry with the same key and order returns the order already saved instead of recording another.",
      inputSchema: z.strictObject({
        customer: z.string().trim().min(1).max(200).describe("The customer's full name or email."),
        items: z
          .array(
            z.strictObject({
              product: z.string().trim().min(1).max(200).describe("The product's full name."),
              quantity: z.number().int().min(1).max(10_000),
            }),
          )
          .min(1)
          .max(20)
          .describe("Each product once, with its quantity."),
        idempotency_key: z
          .string()
          .min(8)
          .max(64)
          .regex(/^[A-Za-z0-9_-]+$/)
          .describe("Required. A new random value for each new order, such as a UUID. Send the same one to retry."),
      }),
      outputSchema: z.object({
        order_ref: z.string(),
        order_date: z.string(),
        customer: z.string(),
        items: z.array(
          z.object({ product: z.string(), quantity: z.number(), unit_price: z.number() }),
        ),
        total: z.number(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        // Safe to retry with the same idempotency_key.
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ idempotency_key, ...input }) => {
      try {
        const result = await db((query) => createOrder(query, orgId, userId, input, idempotency_key));
        if ("problem" in result) return toolError(`Nothing was saved. ${result.problem}`);
        const { order } = result;
        return {
          content: [
            {
              type: "text",
              text: `Saved order ${order.order_ref} for ${order.customer} on ${order.order_date}.\n${asTable(order.items.map((i) => ({ ...i })))}\nTotal: ${order.total}`,
            },
          ],
          structuredContent: { ...order },
        };
      } catch (error) {
        // The order may have been saved before the answer was lost.
        databaseError("record the order", error, { orgId });
        return toolError(
          "The database failed while recording the order. You can try again with the same idempotency_key: it can't record the order twice.",
        );
      }
    },
  );
}
