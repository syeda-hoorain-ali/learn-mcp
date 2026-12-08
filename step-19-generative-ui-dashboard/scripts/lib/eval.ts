// The retrieval question set: loads two companies into a throwaway Postgres, asks
// each question as its company, and counts what came back. The SQL, the row-level
// security and the threshold are the ones the Worker uses.
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { readFileSync } from "node:fs";
import { inCompany, type Query } from "../../src/db.ts";
import type { Embedder } from "../../src/search/embeddings.ts";
import { searchPolicies } from "../../src/search/policies.ts";
import { loadCompany } from "./load.ts";
import { applyMigrations, type MigrationDatabase } from "./migrate.ts";
import { seedCompany } from "./seed.ts";

export interface Question {
  company: string;
  question: string;
  expect: { document: string; line: number } | "abstain";
}

export const readQuestions = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Question[];

export async function prepare(embedder: Embedder) {
  const db = new PGlite({ extensions: { vector } });
  const owner: MigrationDatabase = {
    exec: (sql) => db.exec(sql),
    rows: async (sql, values) => (await db.query<Record<string, unknown>>(sql, values)).rows,
  };
  await applyMigrations(owner, "db/migrations");
  for (const company of ["retailer", "distributor"]) {
    await seedCompany(owner, company);
    await loadCompany(owner, company, `policies/${company}`, embedder);
  }
  await db.exec("SET ROLE app_connector");
  const query: Query = (sql, values) => owner.rows(sql, values);
  return {
    db,
    asCompany: <Result>(orgId: string, run: (q: Query) => Promise<Result>) => inCompany(query, orgId, run),
  };
}

export async function runQuestions(embedder: Embedder, questions: Question[]) {
  const { db, asCompany } = await prepare(embedder);
  const rows = [];
  for (const { company, question, expect } of questions) {
    const [asked] = await embedder.embed([question]);
    // With no threshold first, to show how far above or below it each one is.
    const all = await asCompany(company, (q) =>
      searchPolicies(q, company, asked!, { model: embedder.model, thresholds: { policy: -1, product: -1 } }),
    );
    const kept = all.passages.filter((p) => p.similarity >= embedder.thresholds.policy);
    const place = expect === "abstain" ? -1 : kept.findIndex((p) => p.document === expect.document && p.line === expect.line);
    rows.push({
      company,
      question,
      expected: expect === "abstain" ? "abstain" : `${expect.document}:${expect.line}`,
      got: kept.map((p) => `${p.document}:${p.line}`).join(" ") || "abstain",
      best: all.passages[0]?.similarity ?? 0,
      right: expect === "abstain" ? all.passages[0] !== undefined && kept.length === 0 : place >= 0,
    });
  }
  await db.close();
  const answerable = rows.filter((r) => r.expected !== "abstain");
  const offTopic = rows.filter((r) => r.expected === "abstain");
  return {
    rows,
    found: answerable.filter((r) => r.right).length,
    answerable: answerable.length,
    abstained: offTopic.filter((r) => r.right).length,
    offTopic: offTopic.length,
  };
}

/** Where the right rule comes: by meaning, by words, and both merged (RRF). */
export async function compareSearches(embedder: Embedder, questions: Question[]) {
  const { db, asCompany } = await prepare(embedder);
  const rows = [];
  for (const { company, question, expect } of questions) {
    if (expect === "abstain") continue;
    const [asked] = await embedder.embed([question]);
    const meaning = await asCompany(company, (q) =>
      searchPolicies(q, company, asked!, { model: embedder.model, thresholds: { policy: -1, product: -1 } }, 10),
    );
    const byMeaning = meaning.passages.map((p) => `${p.document}:${p.line}`);
    const any = (question.match(/[A-Za-z0-9-]+/g) ?? []).join(" | ");
    const byWords = (
      await asCompany(company, (q) =>
        q(
          `SELECT document_id || ':' || line AS id FROM policy_passages
           WHERE org_id = $1 AND to_tsvector('english', content) @@ to_tsquery('english', $2)
           ORDER BY ts_rank(to_tsvector('english', content), to_tsquery('english', $2)) DESC LIMIT 10`,
          [company, any],
        ),
      )
    ).map((r) => String(r.id));
    const score = new Map<string, number>();
    for (const list of [byMeaning, byWords]) list.forEach((id, i) => score.set(id, (score.get(id) ?? 0) + 1 / (61 + i)));
    const merged = [...score].sort((a, b) => b[1] - a[1]).map(([id]) => id);
    const target = `${expect.document}:${expect.line}`;
    const place = (list: string[]) => (list.indexOf(target) < 0 ? "not found" : list.indexOf(target) + 1);
    rows.push({ question, expected: target, meaning: place(byMeaning), words: place(byWords), hybrid: place(merged) });
  }
  await db.close();
  return rows;
}
