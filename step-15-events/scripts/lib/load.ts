// Loads one company's policy folder, and embeds its product descriptions. The
// embed script runs it on Neon, and the question set runs it on a throwaway
// Postgres.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Query } from "../../src/db";
import type { Embedder } from "../../src/search/embeddings.ts";
import { splitRules } from "../../src/search/passages.ts";
import { passageText, saveDocument } from "../../src/search/policies.ts";
import { productText } from "../../src/search/products.ts";
import type { MigrationDatabase } from "./migrate";

interface Listed {
  file: string;
  /** The company's expert decides which documents count. Others never load. */
  counts: boolean;
}

export function readFolder(folder: string) {
  const listed = JSON.parse(readFileSync(join(folder, "documents.json"), "utf8")) as Listed[];
  return listed.map(({ file, counts }) => {
    const id = file.replace(/\.md$/, "");
    if (!counts) return { id, file, counts, title: id, passages: [] };
    const text = readFileSync(join(folder, file), "utf8");
    const title = text.match(/^# (.+)$/m)?.[1]?.trim() ?? id;
    return { id, file, counts, title, passages: splitRules(text) };
  });
}

/** Runs one transaction for a company, on a connection that may be the owner's. */
async function asCompany<Result>(db: MigrationDatabase, orgId: string, run: (query: Query) => Promise<Result>) {
  const query: Query = (sql, values) => db.rows(sql, values ?? []);
  await db.exec("BEGIN");
  try {
    await query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await run(query);
    await db.exec("COMMIT");
    return result;
  } catch (error) {
    await db.exec("ROLLBACK");
    throw error;
  }
}

export async function loadCompany(db: MigrationDatabase, orgId: string, folder: string, embedder: Embedder) {
  const documents = readFolder(folder);
  const products = await asCompany(db, orgId, (query) =>
    query(
      `SELECT p.product_id, p.name, c.name AS category, p.description FROM products p
       JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
       WHERE p.org_id = $1 AND p.description IS NOT NULL ORDER BY p.product_id`,
      [orgId],
    ),
  );
  // All the embedding happens before anything is written.
  const wanted = documents.filter((d) => d.counts);
  const passageVectors: number[][][] = [];
  for (const d of wanted) passageVectors.push(await embedder.embed(d.passages.map((p) => passageText(d.title, p))));
  const productVectors = await embedder.embed(products.map((p) => productText(p as never)));

  await asCompany(db, orgId, async (query) => {
    for (const [i, d] of wanted.entries()) {
      await saveDocument(query, orgId, "embed-script", d, d.passages, passageVectors[i]!, embedder.model);
    }
    // A document that stopped counting leaves, with its passages.
    for (const d of documents.filter((d) => !d.counts)) {
      await query("DELETE FROM policy_documents WHERE org_id = $1 AND document_id = $2", [orgId, d.id]);
    }
    for (const [i, p] of products.entries()) {
      await query(
        "UPDATE products SET description_embedding = $3::vector, description_model = $4 WHERE org_id = $1 AND product_id = $2",
        [orgId, p.product_id, JSON.stringify(productVectors[i]), embedder.model],
      );
    }
  });
  return {
    documents: wanted.map((d) => ({ document: d.file, rules: d.passages.length })),
    notCounted: documents.filter((d) => !d.counts).map((d) => d.file),
    products: products.length,
  };
}
