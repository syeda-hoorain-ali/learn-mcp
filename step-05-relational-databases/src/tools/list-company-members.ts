import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Tenant } from "../tenant";
import { databaseError, toolError } from "./results";

const MAX_MEMBERS = 50;

const member = z.object({ name: z.string(), email: z.string(), role: z.string() });

export function registerListCompanyMembers(
  server: McpServer,
  db: D1Database,
  tenant: Tenant,
): void {
  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the user's own company with their roles. Only company admins may use it. Use it when the user asks who is in their company or team.",
      // No company or user id: the company comes from the verified sign-in.
      inputSchema: z.object({}),
      outputSchema: z.object({ members: z.array(member), truncated: z.boolean() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      // The server checks the role. Hiding a button or a tool is not a check.
      if (!tenant.isAdmin) {
        return toolError(
          "403 Forbidden: only a company admin can list members. Don't retry. Suggest asking a company admin.",
        );
      }
      try {
        const { results } = await db
          .prepare(
            `SELECT u."name", u."email", m."role" FROM "member" m
             JOIN "user" u ON u."id" = m."userId"
             WHERE m."organizationId" = ?
             ORDER BY m."createdAt", m."id" LIMIT ?`,
          )
          .bind(tenant.orgId, MAX_MEMBERS + 1)
          .all<z.infer<typeof member>>();
        const members = results.slice(0, MAX_MEMBERS);
        const truncated = results.length > MAX_MEMBERS;
        const lines = members.map((m) => `- ${m.name} <${m.email}>: ${m.role}`);
        const more = truncated ? `\nOnly the first ${MAX_MEMBERS} are shown.` : "";
        return {
          content: [{ type: "text", text: `${lines.join("\n")}${more}` }],
          structuredContent: { members, truncated },
        };
      } catch (error) {
        return databaseError("list the members", error);
      }
    },
  );
}
