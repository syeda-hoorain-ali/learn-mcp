// Serves the screens as ui:// resources. Each is one HTML file, built by
// `npm run build:widgets`, and holds no company's data: a screen gets its data
// from the tool result, and asks the server again through tools.
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import dashboard from "../../widgets/dist/dashboard.html";
import draft from "../../widgets/dist/draft.html";
import forecast from "../../widgets/dist/forecast.html";
import importStatus from "../../widgets/dist/import-status.html";
import orderForm from "../../widgets/dist/order-form.html";
import orders from "../../widgets/dist/orders.html";
import plan from "../../widgets/dist/plan.html";
import reportStatus from "../../widgets/dist/report-status.html";
import salesChart from "../../widgets/dist/sales-chart.html";
import { WIDGETS } from "./uris";

const SCREENS = [
  { name: "Orders table", uri: WIDGETS.orders, html: orders },
  { name: "Sales chart", uri: WIDGETS.salesChart, html: salesChart },
  { name: "Order form", uri: WIDGETS.orderForm, html: orderForm },
  { name: "Report status", uri: WIDGETS.reportStatus, html: reportStatus },
  { name: "Sales dashboard", uri: WIDGETS.dashboard, html: dashboard },
  { name: "Sales forecast", uri: WIDGETS.forecast, html: forecast },
  { name: "Draft order", uri: WIDGETS.draft, html: draft },
  { name: "Import status", uri: WIDGETS.importStatus, html: importStatus },
  { name: "Plan and usage", uri: WIDGETS.plan, html: plan },
];

// No csp domains are listed, so the host lets a screen load nothing from outside.
const _meta = { ui: { prefersBorder: true } };

export function registerWidgets(server: McpServer): void {
  for (const { name, uri, html } of SCREENS) {
    registerAppResource(server, name, uri, { _meta }, () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html, _meta }],
    }));
  }
}
