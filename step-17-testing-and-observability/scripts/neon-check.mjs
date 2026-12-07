// Checks the safety rules on every tenant database. It only reads.
//
//   npm run neon:check
import { DATABASES } from "./lib/databases.mjs";
import { brokenGuards } from "./lib/guards.ts";
import { connectAsOwner, runner } from "./lib/owner.mjs";

for (const target of DATABASES) {
  const client = await connectAsOwner(target);
  try {
    const broken = await brokenGuards(runner(client));
    if (broken.length) {
      console.error(broken.join("\n"));
      process.exitCode = 1;
    } else {
      console.log("All safety rules hold.");
    }
  } finally {
    await client.end();
  }
}
