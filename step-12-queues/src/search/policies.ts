// Policy passages in the database. Every function runs inside the company's
// transaction, and also filters by org_id itself.
import type { Query } from "../db";
import type { Embedder } from "./embeddings";
import type { Passage } from "./passages";

export interface Document {
  id: string;
  title: string;
  file: string;
}

export interface Found {
  document: string;
  title: string;
  file: string;
  line: number;
  content: string;
  similarity: number;
}

/** What is embedded: the title says what a short rule is about. */
export const passageText = (title: string, passage: Passage) => `${title}. ${passage.content}`;

/** Adds a document, or replaces the whole previous version of it. */
export async function saveDocument(
  query: Query,
  orgId: string,
  userId: string,
  document: Document,
  passages: Passage[],
  vectors: number[][],
  model: string,
) {
  await query(
    `INSERT INTO policy_documents (org_id, document_id, title, file, updated_by)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (org_id, document_id) DO UPDATE
       SET title = excluded.title, file = excluded.file, updated_by = excluded.updated_by, updated_at = now()`,
    [orgId, document.id, document.title, document.file, userId],
  );
  await query("DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2", [orgId, document.id]);
  const rows = passages.map((p, i) => ({ line: p.line, content: p.content, embedding: JSON.stringify(vectors[i]) }));
  await query(
    `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
     SELECT $1, $2, x.line, x.content, x.embedding::vector, $4
     FROM jsonb_to_recordset($3::jsonb) AS x(line int, content text, embedding text)`,
    [orgId, document.id, JSON.stringify(rows), model],
  );
}

export interface PolicyAnswer {
  passages: Found[];
  /** Set when stored rules were embedded by another model, so can't be compared. */
  otherModel?: string;
}

/** The company's nearest rules to the question, only those close enough. */
export async function searchPolicies(
  query: Query,
  orgId: string,
  vector: number[],
  { model, thresholds }: Pick<Embedder, "model" | "thresholds">,
  limit = 3,
): Promise<PolicyAnswer> {
  const [other] = await query(
    "SELECT embedding_model FROM policy_passages WHERE org_id = $1 AND embedding_model <> $2 LIMIT 1",
    [orgId, model],
  );
  if (other) return { passages: [], otherModel: String(other.embedding_model) };
  // Order by the distance itself, nearest first: only that can use the index.
  const rows = await query(
    `SELECT p.document_id, d.title, d.file, p.line, p.content,
            1 - (p.embedding <=> $2::vector) AS similarity
     FROM policy_passages p
     JOIN policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
     WHERE p.org_id = $1 AND p.embedding_model = $3
     ORDER BY p.embedding <=> $2::vector
     LIMIT $4`,
    [orgId, JSON.stringify(vector), model, limit],
  );
  // Something is always nearest, so below the threshold the search says nothing.
  const passages = rows
    .map((row) => ({
      document: String(row.document_id),
      title: String(row.title),
      file: String(row.file),
      line: Number(row.line),
      content: String(row.content),
      similarity: Math.round(Number(row.similarity) * 1000) / 1000,
    }))
    .filter((found) => found.similarity >= thresholds.policy);
  return { passages };
}
