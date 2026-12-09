// Connects to Neon as the owner role, which may change the schema. Only scripts
// on your computer use it. The Worker never does.
import { Client } from "pg";
import { DATABASES } from "./databases.mjs";
import { OWNER_FILE } from "./stage.mjs";

export function ownerUrl(target = DATABASES[0]) {
  // A value already set in the shell wins over the file.
  try {
    process.loadEnvFile(OWNER_FILE);
  } catch {}
  const value = process.env.DATABASE_OWNER_URL;
  let url;
  try {
    url = new URL(value);
  } catch {
    // Don't print the value: it holds a password.
    console.error(`Set DATABASE_OWNER_URL in ${OWNER_FILE} to your Neon connection string.`);
    process.exit(1);
  }
  if (target.database) url.pathname = `/${target.database}`;
  // Encrypt, and check the server's certificate.
  url.searchParams.set("sslmode", "verify-full");
  return url;
}

export async function connectAsOwner(target = DATABASES[0]) {
  const url = ownerUrl(target);
  const client = new Client({ connectionString: url.toString() });
  await client.connect();
  // The host names the branch, so you can see where you're about to write.
  console.log(`Connected to ${url.hostname}${url.pathname} as ${url.username} (${target.name})`);
  return client;
}

/** The small interface the migration, seed and check helpers need. */
export const runner = (client) => ({
  exec: (sql) => client.query(sql),
  rows: async (sql, values) => (await client.query(sql, values)).rows,
});
