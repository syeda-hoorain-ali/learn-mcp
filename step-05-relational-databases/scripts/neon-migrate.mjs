// Applies db/migrations/ to the Neon branch in DATABASE_OWNER_URL.
//
//   npm run neon:migrate
import { applyMigrations } from "./lib/migrate.ts";
import { connectAsOwner } from "./lib/owner.mjs";

const client = await connectAsOwner();
try {
  const applied = await applyMigrations(
    {
      exec: (sql) => client.query(sql),
      rows: async (sql, values) => (await client.query(sql, values)).rows,
    },
    "db/migrations",
  );
  console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Nothing new to apply.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
