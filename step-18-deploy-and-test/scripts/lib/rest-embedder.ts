// Calls Workers AI from your computer, with a token from .dev.vars (or
// .dev.vars.production with --production). The token is named so that Wrangler
// never reads it for deploys.
import { bgeM3, MODEL } from "../../src/search/embeddings.ts";
// The same file as the owner's connection string: loading .dev.vars here would
// set staging's DATABASE_OWNER_URL first, and a production run would write to staging.
import { OWNER_FILE } from "./stage.mjs";

export function restEmbedder() {
  try {
    process.loadEnvFile(OWNER_FILE);
  } catch {}
  const { WORKERS_AI_API_TOKEN: token, WORKERS_AI_ACCOUNT_ID: account } = process.env;
  if (!token || !/^[0-9a-f]{32}$/.test(account ?? "")) {
    throw new Error(`Set WORKERS_AI_API_TOKEN and WORKERS_AI_ACCOUNT_ID in ${OWNER_FILE}.`);
  }
  return bgeM3(async (text) => {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${MODEL}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ text }),
    });
    const reply = (await response.json()) as { result?: { data?: unknown }; errors?: { message: string }[] };
    if (!response.ok) {
      throw new Error(`Workers AI answered ${response.status}: ${reply.errors?.map((e) => e.message).join(", ")}`);
    }
    return reply.result?.data;
  });
}
