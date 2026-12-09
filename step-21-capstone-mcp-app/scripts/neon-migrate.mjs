// Applies db/migrations/ to every tenant database on the branch in
// DATABASE_OWNER_URL. It stops at the first failure.
//
//   npm run neon:migrate
import { DATABASES } from "./lib/databases.mjs";
import { applyMigrations } from "./lib/migrate.ts";
import { connectAsOwner, runner } from "./lib/owner.mjs";

for (const target of DATABASES) {
  const client = await connectAsOwner(target);
  try {
    const applied = await applyMigrations(runner(client), "db/migrations");
    console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Nothing new to apply.");
  } catch (error) {
    console.error(`${target.name}: ${error.message}`);
    process.exitCode = 1;
    break;
  } finally {
    await client.end();
  }
}
