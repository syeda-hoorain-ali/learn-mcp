// Connects to Neon as the owner role, which may change the schema. Only scripts
// on your computer use it. The Worker never does.
import { Client } from "pg";

export function ownerUrl() {
  // A value already set in the shell wins over the file.
  try {
    process.loadEnvFile(".dev.vars");
  } catch {}
  const value = process.env.DATABASE_OWNER_URL;
  let url;
  try {
    url = new URL(value);
  } catch {
    // Don't print the value: it holds a password.
    console.error("Set DATABASE_OWNER_URL in .dev.vars to your Neon connection string.");
    process.exit(1);
  }
  // Encrypt, and check the server's certificate.
  url.searchParams.set("sslmode", "verify-full");
  return url;
}

export async function connectAsOwner() {
  const url = ownerUrl();
  const client = new Client({ connectionString: url.toString() });
  await client.connect();
  // The host names the branch, so you can see where you're about to write.
  console.log(`Connected to ${url.hostname} as ${url.username}`);
  return client;
}
