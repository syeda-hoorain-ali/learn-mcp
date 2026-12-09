// The address of each screen. A tool points to one, and the server serves it.
export const WIDGETS = {
  orders: "ui://stockroom/orders.html",
  salesChart: "ui://stockroom/sales-chart.html",
  orderForm: "ui://stockroom/order-form.html",
  reportStatus: "ui://stockroom/report-status.html",
  dashboard: "ui://stockroom/dashboard.html",
  forecast: "ui://stockroom/forecast.html",
  draft: "ui://stockroom/draft.html",
  importStatus: "ui://stockroom/import-status.html",
  plan: "ui://stockroom/plan.html",
} as const;
