// Which environment a script on your computer works on. Step 20 deploys one
// environment, production (step 18 also had staging), so every Neon and D1
// script works on it: the Neon branch step-21, through the files below.

export const STAGE = "production";

// Wrangler reads CLOUDFLARE_ENV as if --env were given, and the wrangler
// processes the scripts start inherit it, so `d1 execute AUTH_DB --remote`
// reaches production's sign-in database.
process.env.CLOUDFLARE_ENV = STAGE;

// The owner's connection string. .dev.vars also holds the local secrets that
// `wrangler dev` reads; local development uses the same step-21 branch.
export const OWNER_FILE = ".dev.vars";

// The connector role's connection strings. `wrangler dev` reads .env for the
// local Hyperdrive bindings, and neon:hyperdrive makes production's from it.
export const CONNECTOR_FILE = ".env";

// Added to the Hyperdrive config names (step 18 used "-staging" for staging).
export const SUFFIX = "";

console.log(`Environment: ${STAGE}`);
