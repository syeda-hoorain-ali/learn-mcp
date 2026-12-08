// Measures retrieval on the question set. Nothing is read from or written to
// Neon: the passages go into a Postgres in memory.
//
//   npm run eval:retrieval              the real model (uses your Workers AI token)
//   npm run eval:retrieval -- --test    the offline test embedder, as CI does
//   npm run eval:retrieval -- --codes   meaning, words and both, for product codes
import { testEmbedder } from "../src/search/embeddings.ts";
import { compareSearches, readQuestions, runQuestions } from "./lib/eval.ts";
import { restEmbedder } from "./lib/rest-embedder.ts";

const embedder = process.argv.includes("--test") ? testEmbedder : restEmbedder();
console.log(`Model: ${embedder.model}, policy threshold ${embedder.thresholds.policy}`);

if (process.argv.includes("--codes")) {
  console.table(await compareSearches(embedder, readQuestions("evals/codes.json")));
} else {
  const result = await runQuestions(embedder, readQuestions("evals/retrieval.json"));
  console.table(result.rows);
  console.log(`Found in the top three: ${result.found} of ${result.answerable}`);
  console.log(`Abstained when it should: ${result.abstained} of ${result.offTopic}`);
  console.log(`Answer checks passed: ${result.answered} of ${result.answerChecks}`);
  if (
    result.found < result.answerable ||
    result.abstained < result.offTopic ||
    result.answered < result.answerChecks
  ) {
    process.exitCode = 1;
  }
}
