// Writes the SQL for Better Auth's tables, from the same settings the Worker
// uses. Run it with `npm run auth:schema` after changing the auth plugins, and
// put changes to an existing database in a new numbered file.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { getMigrations } from "better-auth/db/migration";
import { authOptions } from "../src/auth/options.ts";

const file = process.argv[2] ?? "migrations/0001_auth.sql";

// An in-memory database with the earlier migrations applied, so the output holds
// only what is new.
mkdirSync("migrations", { recursive: true });
const database = new DatabaseSync(":memory:");
for (const earlier of readdirSync("migrations").sort()) {
  if (`migrations/${earlier}` < file) database.exec(readFileSync(`migrations/${earlier}`, "utf8"));
}

const { compileMigrations } = await getMigrations(
  authOptions({
    database,
    baseURL: "http://localhost:8787",
    secret: "only-used-to-generate-the-schema-0000",
    fetchClientMetadata: async () => new Response(null, { status: 404 }),
    isClientUrlAllowed: () => false,
    companiesOf: async () => [],
    createPersonalCompany: async () => {},
    ssoOrigins: async () => [],
  }),
);

writeFileSync(file, `${await compileMigrations()}\n`);
console.log(`Wrote ${file}`);
