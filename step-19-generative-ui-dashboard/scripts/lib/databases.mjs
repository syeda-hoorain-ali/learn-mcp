// Every database that holds companies' business data. The scripts loop over this
// list, so a migration or a check never misses one. The step-19 Neon branch
// has both databases, with a Hyperdrive config for each.
import { SUFFIX } from "./stage.mjs";

export const DATABASES = [
  {
    name: "shared",
    binding: "HYPERDRIVE",
    hyperdrive: `learn-mcp-step-19${SUFFIX}`,
    // The database named in DATABASE_OWNER_URL.
    database: null,
  },
  {
    name: "enterprise",
    binding: "HYPERDRIVE_ENTERPRISE",
    hyperdrive: `learn-mcp-step-19${SUFFIX}-enterprise`,
    // In production this would be a separate Neon project.
    database: "enterprise",
  },
];

export const byBinding = (binding) => {
  const found = DATABASES.find((entry) => entry.binding === binding);
  if (!found) throw new Error(`No database is listed for the binding ${binding}`);
  return found;
};

export const localVariable = (binding) => `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`;
