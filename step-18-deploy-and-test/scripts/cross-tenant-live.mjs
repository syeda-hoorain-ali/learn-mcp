// The cross-tenant check against a deployed server (staging before each
// production release). test/tenancy/ proves isolation in the code; this proves it
// on the real deployment, with its real D1, Neon branch and Hyperdrive configs.
//
// Two ordinary users, each an admin of their own company, sign in. The check:
//   1. each token's connection is to a different company;
//   2. neither company's member list contains the other user;
//   3. a token issued by this server is refused by the other environment, so
//      staging and production never accept each other's sign-ins.
//
//   npm run check:tenants                            staging
//   EVAL_MCP_URL=<production /mcp> npm run check:tenants
//
// Needs EVAL_EMAIL, EVAL_PASSWORD, EVAL_EMAIL_2 and EVAL_PASSWORD_2 (from .dev.vars
// or CI secrets). Nothing is written, and no token or email is printed.
import { mintToken } from "./lib/eval-token.mjs";

try {
  process.loadEnvFile(".dev.vars");
} catch {}

const STAGING = "https://learn-mcp-step-18-staging.syeda-hoorain-ali8.workers.dev/mcp";
const PRODUCTION = "https://learn-mcp-step-18.syeda-hoorain-ali8.workers.dev/mcp";
const URL_ = process.env.EVAL_MCP_URL ?? STAGING;
const OTHER = URL_ === PRODUCTION ? STAGING : PRODUCTION;
const PROTOCOL = "2026-07-28";

async function call(url, token, name) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL,
      "mcp-method": "tools/call",
      // The 2026-07-28 spec asks for the tool name in a header too.
      "mcp-name": name,
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name,
        arguments: {},
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL,
          "io.modelcontextprotocol/clientInfo": { name: "cross-tenant-check", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  const text = await response.text();
  // Decide by the content type: the server icon in _meta is a "data:" URL, so
  // looking for "data:" in the text would mistake a JSON answer for a stream.
  const stream = response.headers.get("content-type")?.includes("text/event-stream");
  const body = stream ? text.match(/^data: (.*)$/m)?.[1] : text;
  const result = body ? JSON.parse(body).result : undefined;
  // An empty or failed answer must fail the check, never pass it by accident.
  if (response.status === 200 && (!result || result.isError)) {
    throw new Error(`${name} failed (${response.status}): ${text.slice(0, 200)}`);
  }
  return { status: response.status, result };
}

const users = [
  { email: process.env.EVAL_EMAIL, password: process.env.EVAL_PASSWORD },
  { email: process.env.EVAL_EMAIL_2, password: process.env.EVAL_PASSWORD_2 },
];
if (users.some((u) => !u.email || !u.password)) {
  console.error("Set EVAL_EMAIL, EVAL_PASSWORD, EVAL_EMAIL_2 and EVAL_PASSWORD_2.");
  process.exit(1);
}

const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? "pass" : "FAIL"}  ${what}`);
  if (!ok) failures.push(what);
};

console.log(`Server: ${URL_}`);
const tokens = [];
const companies = [];
const members = [];
for (const user of users) {
  // mintToken reads the user from these two variables.
  process.env.EVAL_EMAIL = user.email;
  process.env.EVAL_PASSWORD = user.password;
  const token = await mintToken(URL_);
  tokens.push(token);
  const mine = await call(URL_, token, "list_my_companies");
  companies.push(mine.result?.structuredContent?.companies?.find((c) => c.connected)?.name);
  const team = await call(URL_, token, "list_company_members");
  members.push((team.result?.structuredContent?.members ?? []).map((m) => m.email.toLowerCase()));
}

check(companies.every(Boolean), "both users are connected to a company");
check(companies[0] !== companies[1], "the two users are connected to different companies");
check(members.every((list) => list.length > 0), "each admin can list their own company's members");
check(!members[0].includes(users[1].email.toLowerCase()), "user 1's company doesn't list user 2");
check(!members[1].includes(users[0].email.toLowerCase()), "user 2's company doesn't list user 1");

const elsewhere = await call(OTHER, tokens[0], "list_my_companies");
check(elsewhere.status === 401, `a token from this server is refused by ${new URL(OTHER).hostname} (got ${elsewhere.status})`);

if (failures.length) {
  console.error(`Cross-tenant check FAILED: ${failures.length} problem(s).`);
  process.exit(1);
}
console.log("Cross-tenant check passed.");
