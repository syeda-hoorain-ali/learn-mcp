// Serves the screens as ui:// resources. Each is one HTML file, built by
// `npm run build:widgets`, and holds no company's data: a screen gets its data
// from the tool result, and asks the server again through tools.
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import dashboard from "../../widgets/dist/dashboard.html";
import draft from "../../widgets/dist/draft.html";
import importStatus from "../../widgets/dist/import-status.html";
import plan from "../../widgets/dist/plan.html";
import poCard from "../../widgets/dist/po-card.html";
import purchaseOrders from "../../widgets/dist/purchase-orders.html";
import reorderForm from "../../widgets/dist/reorder-form.html";
import stock from "../../widgets/dist/stock.html";
import { WIDGETS } from "./uris";

const SCREENS = [
  { name: "Stock table", uri: WIDGETS.stock, html: stock },
  { name: "Purchase orders table", uri: WIDGETS.purchaseOrders, html: purchaseOrders },
  { name: "Purchase order card", uri: WIDGETS.poCard, html: poCard },
  { name: "Reorder form", uri: WIDGETS.reorderForm, html: reorderForm },
  { name: "Inventory dashboard", uri: WIDGETS.dashboard, html: dashboard },
  { name: "Draft purchase order", uri: WIDGETS.draft, html: draft },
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
