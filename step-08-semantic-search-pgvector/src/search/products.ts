// Products found by what they are for, from their descriptions.
import type { Query } from "../db";
import type { Embedder } from "./embeddings";

export interface Product {
  name: string;
  category: string;
  list_price: number;
  description: string;
  similarity: number;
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
    `SELECT p.name, c.name AS category, p.list_price, p.description,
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
      name: String(row.name),
      category: String(row.category),
      list_price: Number(row.list_price),
      description: String(row.description),
      similarity: Math.round(Number(row.similarity) * 1000) / 1000,
    }))
    .filter((found) => found.similarity >= thresholds.product);
}
