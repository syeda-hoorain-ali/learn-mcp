// The Worker's embedder. EMBEDDINGS=test is set only by the test config.
import { bgeM3, MODEL, testEmbedder, type Embedder } from "./embeddings";

export function embedderFrom(env: Cloudflare.Env): Embedder {
  if (env.EMBEDDINGS === "test") return testEmbedder;
  return bgeM3(async (text) => {
    // The binding's types cover several kinds of reply. Ours has `data`.
    const reply = (await env.AI.run(MODEL, { text })) as { data?: unknown };
    return reply.data;
  });
}
