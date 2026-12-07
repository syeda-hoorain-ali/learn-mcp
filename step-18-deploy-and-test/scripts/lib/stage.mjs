// Which environment a script on your computer works on: staging unless the
// command has --production. Every Neon and D1 script imports this, so one flag
// picks the Neon branch, the connector file and the Wrangler environment
// together, and production is never touched by accident.
//
//   npm run neon:migrate                 staging (Neon branch step-18-staging)
//   npm run neon:migrate -- --production production (Neon branch step-18)

export const STAGE = process.argv.includes("--production") ? "production" : "staging";

// Wrangler reads CLOUDFLARE_ENV as if --env were given, and the wrangler
// processes the scripts start inherit it, so `d1 execute AUTH_DB --remote`
// reaches this environment's sign-in database.
process.env.CLOUDFLARE_ENV = STAGE;

// The owner's connection string. .dev.vars also holds the local secrets that
// `wrangler dev` reads, and local development uses the staging branch.
export const OWNER_FILE = STAGE === "production" ? ".dev.vars.production" : ".dev.vars";

// The connector role's connection strings. `wrangler dev` reads .env for the
// local Hyperdrive bindings, so staging's go there.
export const CONNECTOR_FILE = STAGE === "production" ? ".env.production" : ".env";

// Added to the Hyperdrive config names: learn-mcp-step-18-staging, -staging-enterprise.
export const SUFFIX = STAGE === "production" ? "" : "-staging";

console.log(`Environment: ${STAGE}`);
