// The tools that move a purchase order along: a manager approves it, anyone on the
// team records its delivery, and its maker or a manager can cancel it. They don't
// do the work themselves. They pass the answer to the order's Workflow, which
// checks the people again before it changes anything.
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { deliveryLine } from "../approvals/params";
import type { ApprovalService } from "../approvals/service";
import { findPurchaseOrder } from "../inventory/orders";
import { confirmationFields, type Confirm } from "../security/confirm";
import type { Tenant } from "../tenant";
import { WIDGETS } from "../widgets/uris";
import type { InventoryDatabase } from "./database";
import { databaseError, forbidden, toolError } from "./results";

const poRef = z
  .string()
  .trim()
  .max(12)
  .regex(/^[Pp][Oo]-[0-9]{1,9}$/, "An order number looks like PO-1001")
  .describe("The purchase order's number, such as PO-1001.");

const answered = z.object({ po_ref: z.string().max(40), sent: z.string(), status: z.string() });
const writes = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export function registerApprovalTools(
  server: McpServer,
  db: InventoryDatabase,
  tenant: Tenant,
  approvals: ApprovalService,
  confirm: Confirm,
): void {
  const { orgId, userId, role } = tenant;
  const reply = (po_ref: string, sent: string, status: string, text: string) => ({
    content: [{ type: "text" as const, text }],
    structuredContent: { po_ref, sent, status },
  });

  /** The order and its run, as this company's, brought up to date. */
  async function find(ref: string) {
    const detail = await db((query) => findPurchaseOrder(query, orgId, ref));
    if (!detail) return null;
    const order = await approvals.look(detail.po_id);
    return order && { detail, order };
  }

  // The card's button and the model both come here: the role is read from the
  // verified sign-in, and the workflow checks it again when it acts.
  registerAppTool(
    server,
    "approve_purchase_order",
    {
      title: "Approve or refuse a purchase order",
      _meta: { ui: { resourceUri: WIDGETS.poCard } },
      description:
        "Managers (company admins) only. Approve a purchase order that is waiting for approval, or refuse it. An approved order goes to the supplier and then waits for its delivery. Use it only when the user, a manager, clearly says to approve or refuse that order. The user confirms before it is sent. The approval is passed to the order's run, which checks again that the person is still a manager.",
      inputSchema: z.strictObject({
        po_ref: poRef,
        decision: z.enum(["approve", "refuse"]).default("approve"),
        note: z.string().trim().max(200).optional().describe("Why, when refusing."),
        ...confirmationFields,
      }),
      outputSchema: answered,
      annotations: writes,
    },
    async ({ po_ref, decision, note, confirmation_token, typed_confirmation }, ctx) => {
      if (role !== "admin") return forbidden("approve or refuse a purchase order");
      try {
        const found = await find(po_ref);
        if (!found) return toolError(`No purchase order is numbered ${po_ref.toUpperCase()}. Use list_purchase_orders.`);
        const { detail, order } = found;
        if (order.status !== "pending_approval") {
          return toolError(`${order.po_ref} is ${order.status.replaceAll("_", " ")}, not waiting for approval. Nothing changed.`);
        }
        const gate = await confirm(
          ctx,
          {
            tool: "approve_purchase_order",
            args: { po_ref: order.po_ref, decision, ...(note ? { note } : {}) },
            summary: `This ${decision === "approve" ? "approves" : "refuses"} ${order.po_ref} to ${detail.supplier}, worth ${detail.total}.${decision === "approve" ? " It then goes to the supplier." : ""}`,
            word: decision,
          },
          { confirmation_token, typed_confirmation },
        );
        if (!gate.go) return gate.result;
        await approvals.answer(order, decision === "approve", note);
        return reply(
          order.po_ref,
          decision,
          "pending_approval",
          `Your ${decision === "approve" ? "approval" : "refusal"} of ${order.po_ref} was sent. It takes effect in a moment: check with get_purchase_order.`,
        );
      } catch (error) {
        return databaseError("pass on your answer", error, { orgId });
      }
    },
  );

  // The card's buttons. The manager pressed Approve, Refuse or Mark received on
  // the card itself, so the click is their confirmation and they aren't asked
  // again. The app hides these from the model, which uses the tools above and
  // confirms first. The role and the order's state are checked here as always,
  // and the workflow checks the person again when it acts.
  registerAppTool(
    server,
    "approve_from_card",
    {
      title: "Approve or refuse from the order card",
      _meta: { ui: { resourceUri: WIDGETS.poCard, visibility: ["app"] } },
      description: "Used only by the purchase-order card's Approve and Refuse buttons. Models use approve_purchase_order instead.",
      inputSchema: z.strictObject({ po_ref: poRef, decision: z.enum(["approve", "refuse"]) }),
      outputSchema: answered,
      annotations: writes,
    },
    async ({ po_ref, decision }) => {
      if (role !== "admin") return forbidden("approve or refuse a purchase order");
      try {
        const found = await find(po_ref);
        if (!found) return toolError(`No purchase order is numbered ${po_ref.toUpperCase()}.`);
        const { order } = found;
        if (order.status !== "pending_approval") {
          return toolError(`${order.po_ref} is ${order.status.replaceAll("_", " ")}, not waiting for approval. Nothing changed.`);
        }
        await approvals.answer(order, decision === "approve");
        return reply(order.po_ref, decision, "pending_approval", `${decision === "approve" ? "Approved" : "Refused"}. ${order.po_ref} updates in a moment.`);
      } catch (error) {
        return databaseError("pass on your answer", error, { orgId });
      }
    },
  );

  registerAppTool(
    server,
    "receive_from_card",
    {
      title: "Mark received from the order card",
      _meta: { ui: { resourceUri: WIDGETS.poCard, visibility: ["app"] } },
      description: "Used only by the purchase-order card's Mark received button, for everything still to come. Models use record_delivery instead.",
      inputSchema: z.strictObject({ po_ref: poRef }),
      outputSchema: answered,
      annotations: writes,
    },
    async ({ po_ref }) => {
      try {
        const found = await find(po_ref);
        if (!found) return toolError(`No purchase order is numbered ${po_ref.toUpperCase()}.`);
        const { order } = found;
        if (order.status !== "sent") {
          return toolError(`${order.po_ref} is ${order.status.replaceAll("_", " ")}. Only a sent order can have a delivery recorded.`);
        }
        await approvals.deliver(order);
        return reply(order.po_ref, "delivery", "sent", `Received. The stock for ${order.po_ref} updates in a moment.`);
      } catch (error) {
        return databaseError("record the delivery", error, { orgId });
      }
    },
  );

  server.registerTool(
    "record_delivery",
    {
      title: "Record a delivery",
      description:
        "Record that the goods of a purchase order that was sent have arrived. What arrived is added to stock and a delivery.received event is raised. If everything on the order arrived, leave out lines, and the order is marked received. If only part arrived (a short shipment, or one product missing), send lines with the SKU and the units that really arrived: the order stays sent, shows how much is still to come, and record_delivery can be used again when the rest comes. Use it when the user says a delivery has arrived, and ask what arrived if they say it was short. The user confirms first, because it changes stock. It works only on an order that was sent.",
      inputSchema: z.strictObject({
        po_ref: poRef,
        lines: z.array(deliveryLine).max(50).optional().describe("Only for a part delivery: each product's SKU and the units that arrived. Leave out when everything still outstanding arrived."),
        ...confirmationFields,
      }),
      outputSchema: answered,
      annotations: writes,
    },
    async ({ po_ref, lines, confirmation_token, typed_confirmation }, ctx) => {
      try {
        const found = await find(po_ref);
        if (!found) return toolError(`No purchase order is numbered ${po_ref.toUpperCase()}. Use list_purchase_orders.`);
        const { detail, order } = found;
        if (order.status !== "sent") {
          return toolError(`${order.po_ref} is ${order.status.replaceAll("_", " ")}. Only a sent order can have a delivery recorded.`);
        }
        // What this delivery adds: everything still outstanding, or only the lines given.
        const outstanding = (l: (typeof detail.lines)[number]) => l.quantity - l.received;
        if (lines) {
          const problems: string[] = [];
          const seen = new Set<string>();
          for (const given of lines) {
            const sku = given.sku.toUpperCase();
            const line = detail.lines.find((l) => l.sku.toUpperCase() === sku);
            if (!line) problems.push(`${given.sku} isn't on ${order.po_ref}`);
            else if (seen.has(sku)) problems.push(`${given.sku} is listed twice`);
            else if (given.quantity > outstanding(line)) problems.push(`${line.sku}: ${given.quantity} arrived but only ${outstanding(line)} are still to come`);
            seen.add(sku);
          }
          if (problems.length) return toolError(`Can't record that: ${problems.join("; ")}. Check with get_purchase_order.`);
        }
        const arriving = lines
          ? lines.map((g) => `${g.quantity} x ${detail.lines.find((l) => l.sku.toUpperCase() === g.sku.toUpperCase())!.product}`)
          : detail.lines.filter((l) => outstanding(l) > 0).map((l) => `${outstanding(l)} x ${l.product}`);
        const gate = await confirm(
          ctx,
          {
            tool: "record_delivery",
            args: { po_ref: order.po_ref, ...(lines ? { lines } : {}) },
            summary: `This records that ${lines ? "part of " : ""}${order.po_ref} from ${detail.supplier} arrived, and adds ${arriving.join(", ")} to stock.${lines ? " The order stays open for the rest." : ""}`,
            word: "received",
          },
          { confirmation_token, typed_confirmation },
        );
        if (!gate.go) return gate.result;
        await approvals.deliver(order, lines);
        return reply(order.po_ref, "delivery", "sent", `The delivery of ${order.po_ref} was sent. Stock is updated in a moment: check with get_stock_levels.`);
      } catch (error) {
        return databaseError("record the delivery", error, { orgId });
      }
    },
  );

  server.registerTool(
    "cancel_purchase_order",
    {
      title: "Cancel a purchase order",
      description:
        "Cancel a purchase order that has not arrived. Its maker or a manager may do it. Nothing is un-sent from the supplier: if the order was already sent, tell the supplier too. Use it only when the user clearly asks to cancel that order. The user confirms first.",
      inputSchema: z.strictObject({ po_ref: poRef, ...confirmationFields }),
      outputSchema: z.object({ po_ref: z.string().max(40), status: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ po_ref, confirmation_token, typed_confirmation }, ctx) => {
      try {
        const found = await find(po_ref);
        if (!found) return toolError(`No purchase order is numbered ${po_ref.toUpperCase()}. Use list_purchase_orders.`);
        const { detail, order } = found;
        if (role !== "admin" && order.created_by !== userId) {
          return forbidden("cancel an order someone else made");
        }
        if (!["pending_approval", "approved", "sent"].includes(order.status)) {
          return toolError(`${order.po_ref} is ${order.status.replaceAll("_", " ")}, so there is nothing to cancel.`);
        }
        const gate = await confirm(
          ctx,
          {
            tool: "cancel_purchase_order",
            args: { po_ref: order.po_ref },
            summary: `This cancels ${order.po_ref} to ${detail.supplier}, worth ${detail.total}.${order.status === "sent" ? " It was already sent: tell the supplier too." : ""}`,
            word: "cancel",
          },
          { confirmation_token, typed_confirmation },
        );
        if (!gate.go) return gate.result;
        const closed = await approvals.cancel(order);
        return {
          content: [{ type: "text" as const, text: closed ? `Cancelled ${order.po_ref}.` : `${order.po_ref} had just ended, so nothing was cancelled.` }],
          structuredContent: { po_ref: order.po_ref, status: closed ? "cancelled" : order.status },
        };
      } catch (error) {
        return databaseError("cancel the order", error, { orgId });
      }
    },
  );
}
