// The purchase-order tools: ones that read in small pieces, and the ones that
// write. No tool accepts SQL, a company or a user. Those come from the verified
// sign-in. Where the chat app supports MCP Apps, some also show a screen.
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ApprovalService } from "../approvals/service";
import { RunNotStarted } from "../approvals/service";
import {
  createPurchaseOrder,
  decodeCursor,
  findPurchaseOrder,
  listPurchaseOrders,
  PO_STATUSES,
  reorderFormOptions,
} from "../inventory/orders";
import { readApprovalThreshold } from "../company/settings";
import { confirmationFields, type Confirm } from "../security/confirm";
import type { Tenant } from "../tenant";
import { WIDGETS } from "../widgets/uris";
import { asTable, type InventoryDatabase } from "./database";
import { databaseError, onScreen, toolError } from "./results";

const READ_ONLY = { readOnlyHint: true, openWorldHint: false };

const part = (about: string) => z.string().trim().min(1).max(100).optional().describe(about);
const poRef = z
  .string()
  .trim()
  .max(12)
  .regex(/^[Pp][Oo]-[0-9]{1,9}$/, "An order number looks like PO-1001")
  .describe("The purchase order's number, such as PO-1001.");

const savedOrder = z.object({
  po_ref: z.string().max(40),
  created_date: z.string(),
  supplier: z.string(),
  status: z.enum(PO_STATUSES),
  items: z.array(z.object({ product: z.string(), quantity: z.number(), unit_cost: z.number() })),
  total: z.number(),
  /** What happens next, in words. */
  next: z.string(),
});

export function registerOrderTools(
  server: McpServer,
  db: InventoryDatabase,
  { orgId, userId, role }: Tenant,
  /** Asks the user before an order is saved. */
  confirm: Confirm,
  /** The database, for a change that raises events. */
  saving: InventoryDatabase = db,
  /** Starts the approval run for a new order. */
  approvals: Pick<ApprovalService, "start">,
): void {
  registerAppTool(
    server,
    "list_purchase_orders",
    {
      title: "List purchase orders",
      _meta: { ui: { resourceUri: WIDGETS.purchaseOrders } },
      description:
        "List the user's company's purchase orders, newest first, one page at a time, shown as a table with each order's status (waiting for approval, approved, sent, received and so on). Use it when the user wants to see orders: what is on order, what is waiting for approval, what hasn't arrived. Filter by status, supplier or product. To see one order in full, use get_purchase_order. For the next page, call again with the same filters and the returned next_cursor.",
      inputSchema: z.strictObject({
        status: z.enum(PO_STATUSES).optional().describe("Only orders in this status."),
        supplier: part("Part of a supplier's name."),
        product: part("Part of a product's name. Orders containing it are listed."),
        limit: z.number().int().min(1).max(50).default(20).describe("Orders on a page."),
        cursor: z.string().max(100).optional().describe("next_cursor from the previous page."),
      }),
      outputSchema: z.object({
        orders: z.array(
          z.object({
            po_ref: z.string().max(40),
            created_date: z.string(),
            supplier: z.string(),
            status: z.enum(PO_STATUSES),
            progress: z.string(),
            reason: z.string().nullable(),
            products: z.string(),
            total: z.number(),
          }),
        ),
        next_cursor: z.string().nullable(),
      }),
      annotations: READ_ONLY,
    },
    async ({ limit, cursor, ...filters }) => {
      const after = cursor ? decodeCursor(cursor) : null;
      if (cursor && after === null) {
        return toolError("That cursor isn't valid. Call again without a cursor to start over.");
      }
      try {
        const { orders, nextCursor } = await db((query) => listPurchaseOrders(query, orgId, filters, limit, after));
        const more = nextCursor
          ? `There are more orders. For the next page use cursor "${nextCursor}".`
          : "That is the last page.";
        const text = orders.length
          ? `${onScreen("an interactive table")}\n\n${asTable(orders.map((order) => ({ ...order })))}\n${more}`
          : "No purchase orders match those filters.";
        return { content: [{ type: "text", text }], structuredContent: { orders, next_cursor: nextCursor } };
      } catch (error) {
        return databaseError("list the purchase orders", error, { orgId });
      }
    },
  );

  registerAppTool(
    server,
    "get_purchase_order",
    {
      title: "Show one purchase order",
      _meta: { ui: { resourceUri: WIDGETS.poCard } },
      description:
        "Show one purchase order as a card: its supplier, lines, total, status, what happens next and, for an order waiting for a manager, a button for a manager to approve it. Use it when the user asks about a specific order (\"where is PO-1002?\", \"is the Acme order approved?\"), or after creating an order. Ask for the order by its number; list_purchase_orders finds it.",
      inputSchema: z.strictObject({ po_ref: poRef }),
      outputSchema: z.object({
        po_ref: z.string().max(40),
        created_date: z.string(),
        supplier: z.string(),
        supplier_email: z.string(),
        lead_days: z.number(),
        status: z.enum(PO_STATUSES),
        progress: z.string(),
        reason: z.string().nullable(),
        total: z.number(),
        lines: z.array(z.object({ sku: z.string(), product: z.string(), quantity: z.number(), unit_cost: z.number() })),
        // Whether this user may approve it from the card: an admin, and it is waiting.
        can_approve: z.boolean(),
        can_record_delivery: z.boolean(),
      }),
      annotations: READ_ONLY,
    },
    async ({ po_ref }) => {
      try {
        const order = await db((query) => findPurchaseOrder(query, orgId, po_ref));
        if (!order) {
          return toolError(`No purchase order is numbered ${po_ref.toUpperCase()}. Use list_purchase_orders to see the company's orders.`);
        }
        const { po_id: _a, created_by: _b, approved_by: _c, run_id: _d, products: _e, ...shown } = order;
        // The role comes from the verified sign-in. The card's button only asks:
        // approve_purchase_order checks the role again.
        const result = {
          ...shown,
          can_approve: role === "admin" && order.status === "pending_approval",
          can_record_delivery: order.status === "sent",
        };
        const text = [
          onScreen("a purchase-order card"),
          "",
          `${order.po_ref} to ${order.supplier}, ${order.created_date}: ${order.status.replaceAll("_", " ")}. ${order.progress}`,
          asTable(order.lines.map((line) => ({ ...line }))),
          `Total ${order.total}.${order.reason ? ` Reason: ${order.reason}` : ""}`,
        ].join("\n");
        return { content: [{ type: "text", text }], structuredContent: result };
      } catch (error) {
        return databaseError("read the purchase order", error, { orgId });
      }
    },
  );

  const choice = z.string().trim().min(1).max(200);
  registerAppTool(
    server,
    "open_reorder_form",
    {
      title: "Open the reorder form",
      _meta: { ui: { resourceUri: WIDGETS.reorderForm } },
      description:
        "Show a form in which the user checks and saves a new purchase order themselves, with each product's stock and the quantity to reorder filled in for low products. Use it, and nothing else, when the user wants to reorder or order stock but hasn't said exactly which products and quantities, or asks for a form (\"reorder what's low\", \"I haven't decided the quantities\"). Don't answer such a request with the dashboard or a stock table. When the user says to start or build an order and names the supplier or products, use add_to_draft instead. Pass anything they already said to fill it in. It saves nothing: the form saves when the user presses its button, so don't also call create_purchase_order.",
      inputSchema: z.strictObject({
        supplier: choice.optional().describe("Part of the supplier's name or email, to preselect."),
        items: z
          .array(
            z.strictObject({
              product: choice.describe("A product's SKU or part of its name, to preselect."),
              quantity: z.number().int().min(1).max(100_000).default(1),
            }),
          )
          .max(20)
          .optional()
          .describe("Order lines to fill in ahead."),
      }),
      outputSchema: z.object({
        suppliers: z.array(z.object({ name: z.string(), email: z.string(), city: z.string() })),
        products: z.array(
          z.object({
            sku: z.string(),
            name: z.string(),
            supplier: z.string(),
            unit_cost: z.number(),
            on_hand: z.number(),
            suggested_qty: z.number(),
          }),
        ),
        cut: z.boolean(),
      }),
      annotations: READ_ONLY,
    },
    async () => {
      try {
        const options = await db((query) => reorderFormOptions(query, orgId));
        if (!options.suppliers.length || !options.products.length) {
          return toolError(
            "This company has no suppliers or products yet, so it can't make purchase orders. Don't retry. Tell the user an administrator needs to load them.",
          );
        }
        const list = (names: string[]) => names.slice(0, 30).join("; ") + (names.length > 30 ? "; and more" : "");
        const low = options.products.filter((p) => p.suggested_qty > 0);
        return {
          content: [
            {
              type: "text",
              text: [
                "The reorder form is ready. Nothing has been saved. Apps that show screens, including Claude and ChatGPT, are showing it to the user now.",
                "Don't repeat the order's details as a table or list. Reply in one sentence asking them to check the form and save it there.",
                "Only if your app shows no screens, or the user says they can't see the form, ask for the supplier, products and quantities, confirm them, then call create_purchase_order.",
                `Suppliers: ${list(options.suppliers.map((s) => s.name))}`,
                `Products: ${list(options.products.map((p) => p.name))}`,
                `To reorder now: ${low.map((p) => `${p.name} x ${p.suggested_qty}`).join("; ") || "nothing is low"}`,
              ].join("\n"),
            },
          ],
          structuredContent: { ...options },
        };
      } catch (error) {
        return databaseError("open the reorder form", error, { orgId });
      }
    },
  );

  // What both ways of saving an order take: the supplier, the lines and a key.
  const orderInput = {
    supplier: z.string().trim().min(1).max(200).describe("The supplier's full name or email."),
    items: z
      .array(
        z.strictObject({
          product: z.string().trim().min(1).max(200).describe("The product's SKU or full name."),
          quantity: z.number().int().min(1).max(100_000),
        }),
      )
      .min(1)
      .max(20)
      .describe("Each product once, with its quantity. All must be supplied by this supplier."),
    idempotency_key: z
      .string()
      .min(8)
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/)
      .describe("Required. A new random value for each new order, such as a UUID. Send the same one to retry."),
  };
  const writes = {
    readOnlyHint: false,
    destructiveHint: false,
    // Safe to retry with the same idempotency_key.
    idempotentHint: true,
    openWorldHint: false,
  };

  async function save(input: { supplier: string; items: { product: string; quantity: number }[] }, key: string) {
    try {
      const result = await saving((query) => createPurchaseOrder(query, orgId, userId, input, null, key));
      if ("problem" in result) return toolError(`Nothing was saved. ${result.problem}`);
      const { order, created } = result;
      // Only a new order starts a run: a retry finds the order and its run.
      if (created) await approvals.start(order.po_id);
      const threshold = await db((query) => readApprovalThreshold(query, orgId));
      const next =
        order.status !== "pending_approval"
          ? `It is ${order.status.replaceAll("_", " ")}.`
          : threshold > 0 && order.total < threshold
            ? "It is under the company's approval amount, so it goes to the supplier without a manager."
            : "It waits for a manager's approval (approve_purchase_order).";
      const { po_id: _, ...shown } = order;
      return {
        content: [
          {
            type: "text" as const,
            text: `Saved purchase order ${order.po_ref} to ${order.supplier}.\n${asTable(order.items.map((i) => ({ ...i })))}\nTotal: ${order.total}. ${next}`,
          },
        ],
        structuredContent: { ...shown, next },
      };
    } catch (error) {
      if (error instanceof RunNotStarted) {
        return toolError("The order was saved, but its approval couldn't be started, so it is marked failed. Make a new order with a new idempotency_key.");
      }
      // The order may have been saved before the answer was lost.
      databaseError("record the purchase order", error, { orgId });
      return toolError(
        "The database failed while recording the order. You can try again with the same idempotency_key: it can't record the order twice.",
      );
    }
  }

  // The model's way: the server asks the user first, so an order is never saved
  // because the model assumed a yes.
  server.registerTool(
    "create_purchase_order",
    {
      title: "Make a new purchase order",
      description:
        "Make a new purchase order to one of the user's company's suppliers. It saves real data and starts the order's approval, so the user confirms the supplier, products and quantities before it is saved. The server sets each cost from the product and the order number. One order goes to one supplier, so every product must be one that supplier sells. An order under the company's approval amount goes ahead by itself, and a larger one waits for a manager. Always send the required idempotency_key: a new random value (for example a UUID) for each new order, and the same value again if you must retry after an error or a lost answer.",
      inputSchema: z.strictObject({ ...orderInput, ...confirmationFields }),
      outputSchema: savedOrder,
      annotations: writes,
    },
    async ({ idempotency_key, confirmation_token, typed_confirmation, ...input }, ctx) => {
      const lines = input.items.map((i) => `${i.quantity} x ${i.product}`).join(", ");
      const gate = await confirm(
        ctx,
        {
          tool: "create_purchase_order",
          // The order itself, not the key: a retry with a new key is still the same order.
          args: input,
          summary: `This makes a new purchase order to ${input.supplier}: ${lines}, at the products' current costs. It then goes for approval.`,
          word: "order",
        },
        { confirmation_token, typed_confirmation },
      );
      if (!gate.go) return gate.result;
      return save(input, idempotency_key);
    },
  );

  // The reorder form's way. The person has already checked the order on the
  // form's review screen and pressed Save, so it isn't asked twice. Only the form
  // can call it: the app hides it from the model.
  registerAppTool(
    server,
    "save_reorder_form",
    {
      title: "Save the reorder form",
      _meta: { ui: { resourceUri: WIDGETS.reorderForm, visibility: ["app"] } },
      description:
        "Used only by the reorder form screen, after the user reviewed the order and pressed Save. Models use create_purchase_order instead.",
      inputSchema: z.strictObject(orderInput),
      outputSchema: savedOrder,
      annotations: writes,
    },
    async ({ idempotency_key, ...input }) => save(input, idempotency_key),
  );
}
