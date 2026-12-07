// The playbook tools: one edits the company's playbook, and one hands the two
// skills to an app that doesn't load skills itself.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { playbookSchema, updatePlaybook } from "../company/playbook";
import { type Tenant } from "../tenant";
import monthlySalesReview from "../skills/monthly-sales-review/SKILL.md";
import { playbookText } from "../skills";
import { confirmationFields, type Confirm } from "../security/confirm";
import { databaseError, forbidden } from "./results";
import type { SalesDatabase } from "./sales";

export function registerPlaybookTools(server: McpServer, database: SalesDatabase, tenant: Tenant, confirm: Confirm): void {
  server.registerTool(
    "get_sales_review_guide",
    {
      title: "Get the sales review guide",
      description:
        "The steps for a monthly sales review, with the connected company's current targets, product terms and sign-off steps. Call this first when asked for a sales review, or about targets, product terms or sign-off, unless you have already loaded the monthly-sales-review and company-playbook skills. It only reads.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({ review_steps: z.string(), company_playbook: z.string() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const guide = { review_steps: monthlySalesReview, company_playbook: await playbookText(database, tenant) };
        return {
          content: [{ type: "text" as const, text: `${guide.review_steps}\n---\n\n${guide.company_playbook}` }],
          structuredContent: guide,
        };
      } catch (error) {
        return databaseError("read the review guide", error, tenant);
      }
    },
  );

  server.registerTool(
    "update_company_playbook",
    {
      title: "Update company playbook",
      description:
        "Admins only. Change the connected company's sales playbook: monthly targets, product terms (up to 10) and sign-off steps (up to 8). Everyone in the company gets it as the company-playbook skill and through get_sales_review_guide. Send only what changes. A list replaces the whole list, null removes a target and an empty list clears a list. Show the user the new values and get their agreement before calling this. Save their wording.",
      inputSchema: z
        .strictObject({ ...playbookSchema.shape, ...confirmationFields })
        .partial()
        .refine(
          (input) => Object.keys(input).filter((key) => !(key in confirmationFields)).length > 0,
          "Give at least one thing to change",
        ),
      outputSchema: playbookSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input, ctx) => {
      if (tenant.role !== "admin") return forbidden("change the company playbook");
      const { confirmation_token, typed_confirmation, ...changes } = input;
      const gate = await confirm(
        ctx,
        {
          tool: "update_company_playbook",
          args: changes,
          summary: `This changes the company playbook (${Object.keys(changes).join(", ")}), which every member gets as guidance.`,
          word: "update",
        },
        { confirmation_token, typed_confirmation },
      );
      if (!gate.go) return gate.result;
      try {
        const playbook = await updatePlaybook(database, tenant, changes);
        return {
          content: [{ type: "text" as const, text: `Saved. The company playbook is now:\n${JSON.stringify(playbook, null, 2)}` }],
          structuredContent: { ...playbook },
        };
      } catch (error) {
        return databaseError("save the playbook", error, tenant);
      }
    },
  );
}
