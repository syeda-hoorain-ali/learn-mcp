// The question set, run with the test embedder on every `npm test`, and so on
// every Cloudflare build. A change that makes retrieval worse fails it.
import { describe, expect, it } from "vitest";
import { testEmbedder } from "../../src/search/embeddings";
import { readQuestions, runQuestions } from "../../scripts/lib/eval";

const questions = readQuestions("evals/retrieval.json");

describe("the retrieval question set", () => {
  it("has twelve questions, five answered and one not for each company", () => {
    for (const company of ["retailer", "distributor"]) {
      const mine = questions.filter((q) => q.company === company);
      expect([mine.length, mine.filter((q) => q.expect === "abstain").length]).toEqual([6, 1]);
    }
  });

  it("finds every answer in the top three and abstains on the rest", async () => {
    const result = await runQuestions(testEmbedder, questions);
    expect(result.rows.filter((r) => !r.right)).toEqual([]);
    expect([result.found, result.abstained]).toEqual([10, 2]);
  });
});
