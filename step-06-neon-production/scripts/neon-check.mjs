// Checks the safety rules on the Neon branch in DATABASE_OWNER_URL. It only reads.
//
//   npm run neon:check
import { brokenGuards } from "./lib/guards.ts";
import { connectAsOwner } from "./lib/owner.mjs";

const client = await connectAsOwner();
try {
  const broken = await brokenGuards({
    exec: (sql) => client.query(sql),
    rows: async (sql, values) => (await client.query(sql, values)).rows,
  });
  if (broken.length) {
    console.error(broken.join("\n"));
    process.exitCode = 1;
  } else {
    console.log("All safety rules hold.");
  }
} finally {
  await client.end();
}
