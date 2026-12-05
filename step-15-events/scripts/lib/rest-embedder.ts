// Calls Workers AI from your computer, with a token from .dev.vars. The token is
// named so that Wrangler never reads it for deploys.
import { bgeM3, MODEL } from "../../src/search/embeddings.ts";

export function restEmbedder() {
  try {
    process.loadEnvFile(".dev.vars");
  } catch {}
  const { WORKERS_AI_API_TOKEN: token, WORKERS_AI_ACCOUNT_ID: account } = process.env;
  if (!token || !/^[0-9a-f]{32}$/.test(account ?? "")) {
    throw new Error("Set WORKERS_AI_API_TOKEN and WORKERS_AI_ACCOUNT_ID in .dev.vars.");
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
