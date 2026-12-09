// The address of each screen. A tool points to one, and the server serves it.
export const WIDGETS = {
  stock: "ui://stockroom/stock.html",
  purchaseOrders: "ui://stockroom/purchase-orders.html",
  poCard: "ui://stockroom/po-card.html",
  reorderForm: "ui://stockroom/reorder-form.html",
  dashboard: "ui://stockroom/dashboard.html",
  draft: "ui://stockroom/draft.html",
  importStatus: "ui://stockroom/import-status.html",
  plan: "ui://stockroom/plan.html",
} as const;
