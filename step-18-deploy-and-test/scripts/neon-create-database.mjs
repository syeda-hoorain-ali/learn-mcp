// Creates any dedicated database that doesn't exist yet. Run it once, before
// `npm run neon:migrate`.
//
//   npm run neon:create-database
import { DATABASES } from "./lib/databases.mjs";
import { connectAsOwner } from "./lib/owner.mjs";

const client = await connectAsOwner();
try {
  for (const { database } of DATABASES) {
    if (!database) continue;
    const found = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [database]);
    if (found.rowCount) console.log(`Database ${database} already exists.`);
    else {
      // Names come from our own list. CREATE DATABASE takes no $1 parameter.
      await client.query(`CREATE DATABASE "${database}"`);
      console.log(`Created database ${database}.`);
    }
  }
} finally {
  await client.end();
}
