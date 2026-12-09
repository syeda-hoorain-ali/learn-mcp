// The question set, run with the test embedder on every `npm test`, and so on
// every Cloudflare build. A change that makes retrieval worse fails it.
import { beforeAll, describe, expect, it } from "vitest";
import { testEmbedder } from "../../src/search/embeddings";
import { readQuestions, runQuestions } from "../../scripts/lib/eval";

const questions = readQuestions("evals/retrieval.json");

// Run once and shared: each run builds a database in memory, which takes seconds.
let result: Awaited<ReturnType<typeof runQuestions>>;
beforeAll(async () => {
  result = await runQuestions(testEmbedder, questions);
}, 60_000);

describe("the retrieval question set", () => {
  it("has fourteen questions, six answered and one not for each company", () => {
    for (const company of ["retailer", "distributor"]) {
      const mine = questions.filter((q) => q.company === company);
      expect([mine.length, mine.filter((q) => q.expect === "abstain").length]).toEqual([7, 1]);
    }
  });

  it("finds every answer in the top three and abstains on the rest", () => {
    expect(result.rows.filter((r) => !r.right)).toEqual([]);
    expect([result.found, result.abstained]).toEqual([12, 2]);
  });

  // Finding the right rule isn't enough: ChatGPT once read the distributor's rules
  // and still said the owner could approve 15% for a new customer. These check
  // that what the model is given holds the facts that decide the answer.
  it("gives the model the facts each checked answer needs", () => {
    expect(result.rows.filter((r) => r.answer !== "" && r.answer !== "ok")).toEqual([]);
    expect([result.answered, result.answerChecks]).toEqual([7, 7]);
    // The owner question is in the set, so a reading that lets approval raise a
    // new customer's limit is written down as wrong.
    const owner = questions.find((q) => q.question.startsWith("Can the owner approve"));
    expect(owner?.answer?.reply).toMatch(/^No\./);
  });
});
