// The numbers behind the dashboard. Every query runs in the company's own
// transaction (the caller hands in its query function) and names the company in
// its WHERE clause as well, like the other inventory queries.
import type { Query } from "../db";
import { openOrderTotals } from "./orders";
import { inventorySummary, stockLevels, type StockRow, type SummaryRow } from "./stock";

export interface Dashboard {
  totals: {
    products: number;
    units: number;
    /** What the stock on hand cost, at today's unit costs. */
    stock_value: number;
    low: number;
    out_of_stock: number;
    open_orders: number;
    open_value: number;
  };
  /** The five products furthest below their reorder point. */
  low_products: StockRow[];
  by_category: SummaryRow[];
  by_supplier: SummaryRow[];
}

export async function inventoryDashboard(query: Query, orgId: string): Promise<Dashboard> {
  // One connection runs one query at a time, so these are asked in turn.
  const levels = await stockLevels(query, orgId, {}, 1000);
  const byCategory = await inventorySummary(query, orgId, "category");
  const bySupplier = await inventorySummary(query, orgId, "supplier");
  const open = await openOrderTotals(query, orgId);
  const value = byCategory.reduce((sum, row) => sum + row.value, 0);
  return {
    totals: {
      products: levels.total,
      units: levels.rows.reduce((sum, row) => sum + row.on_hand, 0),
      stock_value: Math.round(value * 100) / 100,
      low: levels.low,
      out_of_stock: levels.rows.filter((row) => row.on_hand === 0).length,
      open_orders: open.orders,
      open_value: Math.round(open.value * 100) / 100,
    },
    low_products: levels.rows.filter((row) => row.status === "low").slice(0, 5),
    by_category: byCategory,
    by_supplier: bySupplier,
  };
}
