// Tools about the company itself: which companies the user has, its settings and
// its people. None takes a company or user id: both come from the sign-in.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { invite, remove, type Adapter } from "../company/members";
import { getSettings, settingsSchema, updateSettings, type SettingsStore } from "../company/settings";
import { roleFrom, type Tenant } from "../tenant";
import { confirmationFields, type Confirm } from "../security/confirm";
import { databaseError, forbidden, toolError } from "./results";

export interface CompanyServices {
  authDb: D1Database;
  adapter: () => Promise<Adapter>;
  settings: SettingsStore;
  /** The server's public address, for invitation links. */
  baseURL: string;
}

const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email().max(254))
  .describe("The person's email address");

const company = z.object({ name: z.string(), role: z.string(), connected: z.boolean() });

const reply = (text: string, structuredContent: Record<string, unknown>) => ({
  content: [{ type: "text" as const, text }],
  structuredContent,
});

const describeSettings = (s: z.infer<typeof settingsSchema>) =>
  `Currency: ${s.currency}\nPurchase orders of ${s.approval_threshold} or more need a manager's approval${s.approval_threshold === 0 ? " (every order does)" : ""}\nLow-stock alerts: ${s.low_stock_alerts ? "on" : "off"}`;

export function registerCompanyTools(server: McpServer, services: CompanyServices, tenant: Tenant, confirm: Confirm): void {
  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List the companies the signed-in user belongs to and which one this connection uses. This connection can't change company: to work in another one, the user disconnects this server and connects again, then picks it.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({ companies: z.array(company) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const { results } = await services.authDb
          .prepare(
            `SELECT o."id", o."name", m."role" FROM "member" m
             JOIN "organization" o ON o."id" = m."organizationId"
             WHERE m."userId" = ? ORDER BY m."createdAt", m."id" LIMIT 50`,
          )
          .bind(tenant.userId)
          .all<{ id: string; name: string; role: string }>();
        const companies = results.map((row) => ({
          name: row.name,
          role: roleFrom(row.role),
          connected: row.id === tenant.orgId,
        }));
        const lines = companies.map((c) => `- ${c.name}: ${c.role}${c.connected ? " (this connection)" : ""}`);
        return reply(
          `${lines.join("\n")}\nTo work in another company, disconnect this server, connect again and pick it.`,
          { companies },
        );
      } catch (error) {
        return databaseError("list your companies", error, tenant);
      }
    },
  );

  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Read the connected company's settings: currency, the purchase-order amount from which a manager's approval is needed, and whether low-stock alerts are on. Use it when the user asks about these settings themselves. It doesn't say who must approve a particular order or which forms apply: for \"who approves an order of X\" use search_supplier_terms, which has the company's written rules. To see how the stockroom is doing, use show_inventory_dashboard instead.",
      inputSchema: z.strictObject({}),
      outputSchema: settingsSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const settings = await getSettings(services.settings);
        return reply(describeSettings(settings), settings);
      } catch (error) {
        return databaseError("read the settings", error, tenant);
      }
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description:
        "Change the connected company's settings. Only company admins may use it. Send only the settings the user asked to change. The user confirms the change before it is saved.",
      inputSchema: z
        .strictObject({ ...settingsSchema.partial().shape, ...confirmationFields })
        .refine(
          (input) => Object.keys(input).some((key) => key in settingsSchema.shape),
          "Give at least one setting to change",
        ),
      outputSchema: settingsSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input, ctx) => {
      if (tenant.role !== "admin") return forbidden("change the company settings");
      const { confirmation_token, typed_confirmation, ...changes } = input;
      // The whole company's figures follow these settings, so the user sees the change first.
      const gate = await confirm(
        ctx,
        {
          tool: "update_company_settings",
          args: changes,
          summary: `This changes the company's settings for everyone in it: ${Object.entries(changes)
            .map(([key, value]) => `${key} to ${value}`)
            .join(", ")}.`,
          word: "save",
        },
        { confirmation_token, typed_confirmation },
      );
      if (!gate.go) return gate.result;
      try {
        const settings = await updateSettings(services.settings, changes);
        return reply(
          `Saved. Other connections may see the old settings for up to a minute.\n${describeSettings(settings)}`,
          settings,
        );
      } catch (error) {
        return databaseError("save the settings", error, tenant);
      }
    },
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite a member",
      description:
        "Invite a person to the connected company by email. Only company admins may use it. The server sends no email: give the user the returned link to pass on. The person must be signed in with that verified email to accept. The user confirms the invitation before it is made.",
      inputSchema: z.strictObject({ email, role: z.enum(["member", "admin"]).default("member"), ...confirmationFields }),
      outputSchema: z.object({ email: z.string(), role: z.string(), link: z.string(), expires_on: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input, ctx) => {
      if (tenant.role !== "admin") return forbidden("invite people");
      const { confirmation_token, typed_confirmation, ...args } = input;
      // An invitation gives a new person the company's data once accepted.
      const gate = await confirm(
        ctx,
        {
          tool: "invite_member",
          args,
          summary: `This invites ${input.email} to join the company as ${input.role}. Once they accept, they can see the company's data.`,
          word: "invite",
        },
        { confirmation_token, typed_confirmation },
      );
      if (!gate.go) return gate.result;
      try {
        const result = await invite(await services.adapter(), tenant, input.email, input.role);
        if (result.outcome === "already_member") {
          return toolError(`${input.email} is already in this company. Nothing changed.`);
        }
        const link = `${services.baseURL}/invitation?id=${encodeURIComponent(result.id)}`;
        const expires_on = result.expiresAt.toISOString().slice(0, 10);
        return reply(
          `Invited ${input.email} as ${input.role}. No email is sent, so pass on this link (valid until ${expires_on}):\n${link}`,
          { email: input.email, role: input.role, link, expires_on },
        );
      } catch (error) {
        return databaseError("create the invitation", error, tenant);
      }
    },
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove a member",
      description:
        "Remove a person from the connected company, or cancel their open invitation. They lose access on their next request. Only company admins may use it. Use it only when the user clearly asks to remove that person.",
      inputSchema: z.strictObject({ email, ...confirmationFields }),
      outputSchema: z.object({ email: z.string(), result: z.enum(["removed", "invitation_cancelled"]) }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async (input, ctx) => {
      if (tenant.role !== "admin") return forbidden("remove people");
      const { confirmation_token, typed_confirmation, ...args } = input;
      const gate = await confirm(
        ctx,
        {
          tool: "remove_member",
          args,
          summary: `This removes ${input.email} from the company, or cancels their open invitation. They lose access on their next request.`,
          word: input.email,
        },
        { confirmation_token, typed_confirmation },
      );
      if (!gate.go) return gate.result;
      try {
        const result = await remove(await services.adapter(), tenant, input.email);
        if (result === "self") return toolError("You can't remove yourself. Ask another admin.");
        if (result === "founder") return toolError("The person this company was created for can't be removed.");
        if (result === "not_found") {
          return toolError(`${input.email} has no membership or open invitation here. Check the address with list_company_members.`);
        }
        const text = result === "removed" ? `Removed ${input.email}.` : `Cancelled the invitation for ${input.email}.`;
        return reply(text, { email: input.email, result });
      } catch (error) {
        return databaseError("remove that person", error, tenant);
      }
    },
  );
}
