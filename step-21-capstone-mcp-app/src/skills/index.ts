// Skills over MCP. The SDK answers skills/list, skills/get and the reading of
// skill files, and computes each file's digest. We decide which skills the
// signed-in company gets, and that no answer may be cached for anyone else.
import type { McpServer } from "@modelcontextprotocol/server";
import { skillEntry, SkillsExtension } from "@modelcontextprotocol/server/ext/skills";
import { getPlaybook } from "../company/playbook";
import type { Tenant } from "../tenant";
import type { InventoryDatabase } from "../tools/database";
import { databaseError } from "../tools/results";
import { companyPlaybookSkill } from "./company-playbook";
import weeklyReorderReview from "./weekly-reorder-review/SKILL.md";

async function skill(name: string, text: string) {
  return { entry: await skillEntry(name, { "SKILL.md": text }), text };
}

/** The company's playbook skill as text, from the verified company's row only. */
export async function playbookText(database: InventoryDatabase, { orgId }: Pick<Tenant, "orgId">) {
  const { currency, playbook } = await getPlaybook(database, orgId);
  return companyPlaybookSkill(currency, playbook);
}

/** Serves this request's skills: the shared one and the company's own. */
export function registerSkills(server: McpServer, database: InventoryDatabase, tenant: Tenant): void {
  const shared = () => skill("weekly-reorder-review", weeklyReorderReview);
  // Listed even while empty, so the set of skills never changes: an app that
  // read the list before an admin filled the playbook in still knows about it.
  const own = async () => {
    try {
      return await skill("company-playbook", await playbookText(database, tenant));
    } catch (error) {
      databaseError("load the company playbook", error, tenant);
      throw new Error("Could not load the company playbook just now.");
    }
  };

  // The shared skill needs no database, so it is served even when Neon is down.
  const find = async (uri: string) => {
    const first = await shared();
    if (uri === first.entry.uri) return first;
    if (!uri.startsWith("skill://company-playbook/")) return undefined;
    const mine = await own();
    return uri === mine.entry.uri ? mine : undefined;
  };

  new SkillsExtension({
    // Private: what this returns depends on who is asking.
    cacheHint: { cacheScope: "private", ttlMs: 0 },
    source: {
      async list() {
        return { skills: [(await shared()).entry, (await own()).entry] };
      },
      async get(uri) {
        return (await find(uri))?.entry;
      },
      async read(uri) {
        const found = await find(uri);
        return found && { text: found.text, mimeType: "text/markdown" };
      },
    },
  }).attach(server);
}
