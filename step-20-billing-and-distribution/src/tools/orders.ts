// The order tools: three that read in small pieces, and the one that writes. No
// tool accepts SQL, a company or a user. Those come from the verified sign-in.
// Where the chat app supports MCP Apps, some also show a screen with the result.
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  createOrder,
  decodeCursor,
  GROUPING_NAMES,
  listOrders,
  orderFormOptions,
  salesSummary,
} from "../sales/orders";
import { readLargeSale } from "../company/settings";
import { confirmationFields, type Confirm } from "../security/confirm";
import type { Tenant } from "../tenant";
import { WIDGETS } from "../widgets/uris";
import { databaseError, onScreen, toolError } from "./results";
import { asTable, type SalesDatabase } from "./sales";

const READ_ONLY = { readOnlyHint: true, openWorldHint: false };

const day = (about: string) => z.iso.date().max(10).optional().describe(`${about} As YYYY-MM-DD.`);
const from = day("Only orders on or after this day.");
const to = day("Only orders on or before this day.");
const part = (about: string) => z.string().trim().min(1).max(100).optional().describe(about);
const BACKWARDS = "'from' is after 'to'. Swap them and try again.";

const totals = { orders: z.number(), units: z.number(), revenue: z.number() };

export function registerOrderTools(
  server: McpServer,
  db: SalesDatabase,
  { orgId, userId }: Tenant,
  /** Asks the user before an order is saved. */
  confirm: Confirm,
  /** The database, for a change that raises events. */
  saving: SalesDatabase = db,
): void {
  registerAppTool(
    server,
    "list_orders",
    {
      title: "List orders",
      _meta: { ui: { resourceUri: WIDGETS.orders } },
      description:
        "List the user's company's orders, newest first, one page at a time, shown as a table the user can page through, with orders at or over the company's large-sale amount marked. Use it when the user wants to see individual orders. Filter by date range, customer or product. For totals, use get_sales_summary instead of adding up pages. For the next page, call again with the same filters and the returned next_cursor.",
      inputSchema: z.strictObject({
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
        // The company's large-sale amount, so the table can mark those orders.
        large_order: z.number().nullable(),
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
        const { orders, nextCursor, large } = await db(async (query) => ({
          ...(await listOrders(query, orgId, filters, limit, after)),
          large: await readLargeSale(query, orgId),
        }));
        const more = nextCursor
          ? `There are more orders. For the next page use cursor "${nextCursor}".`
          : "That is the last page.";
        const marked = large === null ? "" : ` Orders of ${large} or more count as large for this company.`;
        const text = orders.length
          ? `${onScreen("an interactive table")}\n\n${asTable(orders.map((order) => ({ ...order })))}\n${more}${marked}`
          : "No orders match those filters.";
        return {
          content: [{ type: "text", text }],
          structuredContent: { orders, next_cursor: nextCursor, large_order: large },
        };
      } catch (error) {
        return databaseError("list the orders", error, { orgId });
      }
    },
  );

  registerAppTool(
    server,
    "get_sales_summary",
    {
      title: "Sales breakdown chart by month, product or customer",
      _meta: { ui: { resourceUri: WIDGETS.salesChart } },
      description:
        "Totals of orders, units and revenue for the user's company broken down one way, by month, product or customer, optionally within a date range, shown as a chart. Use it for one breakdown in detail: revenue month by month, which products sold best, the biggest customers (more than five), or a chart of one of these. Not for a period's totals, average order or how it compares: for how the company did or is doing over a period (named or between two dates), use show_sales_dashboard instead, which already includes the top five products and customers. Amounts are in the company's currency, which get_company_settings gives; don't name a currency or a target you haven't read. Months are newest first; products and customers are highest revenue first.",
      inputSchema: z.strictObject({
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
          ? `${onScreen("a bar chart")}\n\n${asTable(rows.map((r) => ({ ...r })))}\nShowing ${rows.length} of ${groups} groups. Whole range: ${all.orders} orders, ${all.units} units, revenue ${all.revenue}.`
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

  const choice = z.string().trim().min(1).max(200);
  registerAppTool(
    server,
    "open_order_form",
    {
      title: "Open the order form",
      _meta: { ui: { resourceUri: WIDGETS.orderForm } },
      description:
        "Show a form in which the user fills in, checks and saves a new order themselves. Use it when the user wants to enter an order but hasn't said which customer and products, or asks for a form. When the user says to start or build an order and names the customer or products, use add_to_draft instead. Pass anything they already said to fill it in. It saves nothing: the form saves when the user presses its button, so don't also call create_order.",
      inputSchema: z.strictObject({
        customer: choice.optional().describe("Part of the customer's name or email, to preselect."),
        items: z
          .array(
            z.strictObject({
              product: choice.describe("Part of a product's name, to preselect."),
              quantity: z.number().int().min(1).max(10_000).default(1),
            }),
          )
          .max(20)
          .optional()
          .describe("Order lines to fill in ahead."),
      }),
      outputSchema: z.object({
        customers: z.array(z.object({ name: z.string(), email: z.string(), city: z.string() })),
        products: z.array(z.object({ name: z.string(), price: z.number() })),
        cut: z.boolean(),
      }),
      annotations: READ_ONLY,
    },
    async () => {
      try {
        const options = await db((query) => orderFormOptions(query, orgId));
        if (!options.customers.length || !options.products.length) {
          return toolError(
            "This company has no customers or products yet, so it can't take orders. Don't retry. Tell the user an administrator needs to load them.",
          );
        }
        const list = (names: string[]) =>
          names.slice(0, 30).join("; ") + (names.length > 30 ? "; and more" : "");
        return {
          content: [
            {
              type: "text",
              text: [
                "The order form is ready. Nothing has been saved. Apps that show screens, including Claude and ChatGPT, are showing it to the user now.",
                "Don't repeat the order's details as a table or list. Reply in one sentence asking them to check the form and save it there.",
                "Only if your app shows no screens, or the user says they can't see the form, ask for the customer, products and quantities, confirm them, then call create_order.",
                `Customers: ${list(options.customers.map((c) => c.name))}`,
                `Products: ${list(options.products.map((p) => p.name))}`,
              ].join("\n"),
            },
          ],
          structuredContent: { ...options },
        };
      } catch (error) {
        return databaseError("open the order form", error, { orgId });
      }
    },
  );

  // What both ways of saving an order take: the customer, the lines and a key.
  const orderInput = {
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
  };
  const savedOrder = z.object({
    order_ref: z.string(),
    order_date: z.string(),
    customer: z.string(),
    items: z.array(z.object({ product: z.string(), quantity: z.number(), unit_price: z.number() })),
    total: z.number(),
  });
  const writes = {
    readOnlyHint: false,
    destructiveHint: false,
    // Safe to retry with the same idempotency_key.
    idempotentHint: true,
    openWorldHint: false,
  };

  async function save(input: { customer: string; items: { product: string; quantity: number }[] }, key: string) {
    try {
      const result = await saving((query) => createOrder(query, orgId, userId, input, null, key));
      if ("problem" in result) return toolError(`Nothing was saved. ${result.problem}`);
      const { order } = result;
      return {
        content: [
          {
            type: "text" as const,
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
  }

  // The model's way: the server asks the user first, so an order is never saved
  // because the model assumed a yes.
  server.registerTool(
    "create_order",
    {
      title: "Record a new order",
      description:
        "Record a new sales order for one of the user's company's customers, dated today (UTC). It saves real data, so the user confirms the customer, products and quantities before it is saved. The server sets the price from the catalog and the order number. Always send the required idempotency_key: a new random value (for example a UUID) for each new order, and the same value again if you must retry after an error or a lost answer. A retry with the same key and order returns the order already saved instead of recording another.",
      inputSchema: z.strictObject({ ...orderInput, ...confirmationFields }),
      outputSchema: savedOrder,
      annotations: writes,
    },
    async ({ idempotency_key, confirmation_token, typed_confirmation, ...input }, ctx) => {
      const lines = input.items.map((i) => `${i.quantity} x ${i.product}`).join(", ");
      const gate = await confirm(
        ctx,
        {
          tool: "create_order",
          // The order itself, not the key: a retry with a new key is still the same order.
          args: input,
          summary: `This records a new order for ${input.customer}: ${lines}, priced from the catalog and dated today.`,
          word: "order",
        },
        { confirmation_token, typed_confirmation },
      );
      if (!gate.go) return gate.result;
      return save(input, idempotency_key);
    },
  );

  // The order form's way. The person has already checked the order on the form's
  // review screen and pressed Save, so it isn't asked twice. Only the form can
  // call it: the app hides it from the model.
  registerAppTool(
    server,
    "save_order_form",
    {
      title: "Save the order form",
      _meta: { ui: { resourceUri: WIDGETS.orderForm, visibility: ["app"] } },
      description:
        "Used only by the order form screen, after the user reviewed the order and pressed Save. Models use create_order instead.",
      inputSchema: z.strictObject(orderInput),
      outputSchema: savedOrder,
      annotations: writes,
    },
    async ({ idempotency_key, ...input }) => save(input, idempotency_key),
  );
}
