// A draft purchase order, built over several messages. It lives in the signed-in user's
// own Durable Object until it is submitted. No tool takes a user or a company:
// the object is chosen from the verified sign-in before these are registered.
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createPurchaseOrder, matchPurchaseOrder } from "../inventory/orders";
import type { ApprovalService } from "../approvals/service";
import { RunNotStarted } from "../approvals/service";
import { DRAFT_LIFE_MS, MAX_LINES, type Draft, type UserState } from "../state/user-state";
import type { Tenant } from "../tenant";
import { confirmationFields, type Confirm } from "../security/confirm";
import { databaseError, toolError } from "./results";
import { asTable, type InventoryDatabase } from "./database";
import { WIDGETS } from "../widgets/uris";

const draftSchema = z.object({
  draft: z
    .object({
      supplier: z.string().nullable(),
      items: z.array(z.object({ product: z.string(), quantity: z.number(), unit_cost: z.number() })),
      estimated_total: z.number(),
      awaiting_submit_retry: z.boolean(),
      expires_at: z.string(),
    })
    .nullable(),
});

function answer(draft: Draft | null, lead: string) {
  if (!draft) {
    return {
      content: [{ type: "text" as const, text: `${lead}\nThere is no draft order.` }],
      structuredContent: { draft: null },
    };
  }
  const total = Math.round(draft.items.reduce((sum, l) => sum + l.quantity * l.unit_cost, 0) * 100) / 100;
  const shown = {
    supplier: draft.supplier?.name ?? null,
    items: draft.items.map(({ product, quantity, unit_cost }) => ({ product, quantity, unit_cost })),
    estimated_total: total,
    awaiting_submit_retry: draft.submitting,
    expires_at: new Date(draft.updatedAt + DRAFT_LIFE_MS).toISOString(),
  };
  const text = [
    lead,
    `Draft purchase order for ${shown.supplier ?? "(no supplier yet)"}. It is not an order until submitted.`,
    shown.items.length ? asTable(shown.items.map((line) => ({ ...line }))) : "(no products yet)",
    `Estimated total: ${total}. Kept until ${shown.expires_at} unless changed.`,
    ...(draft.submitting ? ["A submit didn't finish. Call submit_draft again."] : []),
  ].join("\n");
  return { content: [{ type: "text" as const, text }], structuredContent: { draft: shown } };
}

export function registerDraftTools(
  server: McpServer,
  db: InventoryDatabase,
  { orgId, userId }: Tenant,
  state: DurableObjectStub<UserState>,
  /** The database, for a change that raises events. */
  saving: InventoryDatabase = db,
  confirm: Confirm,
  approvals: Pick<ApprovalService, "start">,
): void {
  // A failure in the object is reported like any other, without its details.
  const failed = (action: string, error: unknown) => databaseError(action, error, { orgId });

  server.registerTool(
    "add_to_draft",
    {
      title: "Add to the draft purchase order",
      description: `Start or change the user's draft purchase order, which is kept between messages. Use it when the user starts an order to a supplier ("start an order for Lahore Writing Co", "add 50 markers to my order") or builds one step by step. If a product name may not match, check it with lookup_product first, and say so if nothing matches. For a complete order given at once, use create_purchase_order. Send a supplier, products, or both. A product is a SKU or full name, and every product on one order must be sold by that supplier. A quantity replaces that product's earlier quantity, and 0 removes it, so to add more, send the new total. A draft holds up to ${MAX_LINES} products and expires after 24 hours without changes. It saves no order.`,
      inputSchema: z
        .strictObject({
          supplier: z.string().trim().min(1).max(200).optional().describe("The supplier's full name or email."),
          items: z
            .array(
              z.strictObject({
                product: z.string().trim().min(1).max(200).describe("The product's SKU or full name."),
                quantity: z.number().int().min(0).max(10_000).describe("The new quantity. 0 removes the product."),
              }),
            )
            .max(MAX_LINES)
            .default([])
            .describe("Products to set on the draft."),
        })
        .refine((input) => input.supplier || input.items.length, "Give a supplier or at least one product"),
      outputSchema: draftSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        // Checked against this company's catalog now, so a wrong name shows at once.
        const found = await db((query) => matchPurchaseOrder(query, orgId, input));
        if ("problem" in found) return toolError(`The draft wasn't changed. ${found.problem}`);
        const result = await state.changeDraft({
          ...(found.supplier ? { supplier: found.supplier } : {}),
          items: found.lines.map(({ product, quantity, unit_cost }) => ({ product, quantity, unit_cost })),
        });
        if ("problem" in result) return toolError(`The draft wasn't changed. ${result.problem}`);
        return answer(result.draft, "Draft updated.");
      } catch (error) {
        return failed("update the draft", error);
      }
    },
  );

  registerAppTool(
    server,
    "view_draft",
    {
      title: "View the draft purchase order",
      _meta: { ui: { resourceUri: WIDGETS.draft } },
      description: "Show the user's draft purchase order, if they have one, as a table of its products and estimated total. The draft is kept in Stockroom between chats. It changes nothing.",
      inputSchema: z.strictObject({}),
      outputSchema: draftSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      try {
        return answer(await state.getDraft(), "");
      } catch (error) {
        return failed("read the draft", error);
      }
    },
  );

  server.registerTool(
    "clear_draft",
    {
      title: "Throw away the draft purchase order",
      description: "Forget, discard or start over: delete the user's draft purchase order. The draft is kept in Stockroom between chats, so use it when the user says to forget, drop or start over on their draft or order, even if this chat never showed it. Use it only then. Saved orders are not affected.",
      inputSchema: z.strictObject({ ...confirmationFields }),
      outputSchema: draftSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ confirmation_token, typed_confirmation }, ctx) => {
      const gate = await confirm(
        ctx,
        { tool: "clear_draft", args: {}, summary: "This throws away the draft purchase order. Saved orders are not affected.", word: "clear" },
        { confirmation_token, typed_confirmation },
      );
      if (!gate.go) return gate.result;
      try {
        const old = await state.clearDraft();
        const lead = old?.submitting
          ? "Draft cleared. A submit hadn't finished, so check list_purchase_orders: that order may have been saved."
          : old ? "Draft cleared." : "";
        return answer(null, lead);
      } catch (error) {
        return failed("clear the draft", error);
      }
    },
  );

  server.registerTool(
    "submit_draft",
    {
      title: "Make the draft a purchase order",
      description:
        "Make the user's draft purchase order a real purchase order, then clear the draft, and start its approval: an order under the company's approval amount goes ahead by itself, and a larger one waits for a manager. It can't be undone from here, so first show the draft and get the user's agreement. The server sets each cost from the product. If it fails, calling it again is safe: one draft can't become two orders.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        po_ref: z.string().max(40),
        created_date: z.string(),
        supplier: z.string(),
        status: z.string(),
        items: z.array(z.object({ product: z.string(), quantity: z.number(), unit_cost: z.number() })),
        total: z.number(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const draft = await state.startSubmit();
        if (!draft) return toolError("There is no draft purchase order to submit. Build one with add_to_draft.");
        if (!draft.supplier || !draft.items.length) {
          return toolError(`Nothing was saved. The draft still needs ${draft.supplier ? "at least one product" : "a supplier"}.`);
        }
        const order = { supplier: draft.supplier.email, items: draft.items };
        const result = await saving((query) => createPurchaseOrder(query, orgId, userId, order, draft.id));
        if ("problem" in result) {
          await state.unlockDraft(draft.id);
          return toolError(`Nothing was saved, and the draft is kept. ${result.problem}`);
        }
        // Only a new order starts a run: a retry finds the order and its run.
        if (result.created) await approvals.start(result.order.po_id);
        // Only now that the order is saved. If this fails, a retry finds the same order.
        await state.finishSubmit(draft.id);
        const { po_id: _, ...saved } = result.order;
        return {
          content: [
            {
              type: "text" as const,
              text: `Saved purchase order ${saved.po_ref} to ${saved.supplier}.\n${asTable(saved.items.map((i) => ({ ...i })))}\nTotal: ${saved.total}. Use get_purchase_order to follow it.`,
            },
          ],
          structuredContent: { ...saved },
        };
      } catch (error) {
        if (error instanceof RunNotStarted) {
          await state.finishSubmit((await state.getDraft())?.id ?? "").catch(() => {});
          return toolError("The order was saved, but its approval couldn't be started, so it is marked failed. Build a new draft.");
        }
        failed("submit the draft", error);
        return toolError("Something failed while submitting. The draft is kept. Call submit_draft again: it can't record the order twice.");
      }
    },
  );
}
