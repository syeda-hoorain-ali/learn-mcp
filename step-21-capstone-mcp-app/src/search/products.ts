// Products found by what they are for, from their descriptions.
import type { Query } from "../db";
import type { Embedder } from "./embeddings";

export interface Product {
  sku: string;
  name: string;
  category: string;
  unit_cost: number;
  description: string;
  /** How close to the question. Null when the catalog was listed with no question. */
  similarity: number | null;
}

/** What is embedded for a product. */
export const productText = (p: { name: unknown; category: unknown; description: unknown }) =>
  `${p.name}. ${p.category}. ${p.description}`;

export async function findProducts(
  query: Query,
  orgId: string,
  vector: number[],
  { model, thresholds }: Pick<Embedder, "model" | "thresholds">,
  limit = 5,
): Promise<Product[]> {
  const rows = await query(
    `SELECT p.sku, p.name, c.name AS category, p.unit_cost, p.description,
            1 - (p.description_embedding <=> $2::vector) AS similarity
     FROM products p
     JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
     WHERE p.org_id = $1 AND p.description_model = $3
     ORDER BY p.description_embedding <=> $2::vector
     LIMIT $4`,
    [orgId, JSON.stringify(vector), model, limit],
  );
  return rows
    .map((row) => ({
      sku: String(row.sku),
      name: String(row.name),
      category: String(row.category),
      unit_cost: Number(row.unit_cost),
      description: String(row.description),
      similarity: Math.round(Number(row.similarity) * 1000) / 1000,
    }))
    .filter((found) => found.similarity >= thresholds.product);
}

/**
 * The catalog itself, in name order, for when the user asks by position ("the
 * first product in our range") rather than by meaning. No embedding is needed.
 */
export async function listProducts(query: Query, orgId: string, limit: number): Promise<Product[]> {
  const rows = await query(
    `SELECT p.sku, p.name, c.name AS category, p.unit_cost, p.description
     FROM products p
     JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
     WHERE p.org_id = $1
     ORDER BY p.name
     LIMIT $2`,
    [orgId, limit],
  );
  return rows.map((row) => ({
    sku: String(row.sku),
    name: String(row.name),
    category: String(row.category),
    unit_cost: Number(row.unit_cost),
    description: String(row.description ?? ""),
    similarity: null,
  }));
}
