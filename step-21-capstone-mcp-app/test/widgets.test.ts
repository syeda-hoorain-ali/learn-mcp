// The screens as a chat app sees them: which tool points to which page, and what
// is in the page it loads.
import { beforeEach, describe, expect, it } from "vitest";
import { WIDGETS } from "../src/widgets/uris";
import { callTool, rpc, send } from "./client";
import { database, useFakeDatabase } from "./fake-database";

beforeEach(() => useFakeDatabase());

const LINKS = {
  get_stock_levels: WIDGETS.stock,
  list_purchase_orders: WIDGETS.purchaseOrders,
  get_purchase_order: WIDGETS.poCard,
  approve_purchase_order: WIDGETS.poCard,
  open_reorder_form: WIDGETS.reorderForm,
  // The form's own save, hidden from the model.
  save_reorder_form: WIDGETS.reorderForm,
  approve_from_card: WIDGETS.poCard,
  receive_from_card: WIDGETS.poCard,
  show_inventory_dashboard: WIDGETS.dashboard,
  view_draft: WIDGETS.draft,
  get_import_status: WIDGETS.importStatus,
  get_my_plan: WIDGETS.plan,
};

describe("the screens", () => {
  it("are linked from the tools that show them, and from no other", async () => {
    const { result } = await rpc("tools/list");
    const linked = Object.fromEntries(
      result.tools
        .filter((tool: any) => tool._meta?.ui)
        .map((tool: any) => [tool.name, tool._meta.ui.resourceUri]),
    );
    expect(linked).toEqual(LINKS);
  });

  it("are listed as MCP App resources", async () => {
    const { result } = await rpc("resources/list");
    const screens = result.resources.filter((r: any) => r.uri.startsWith("ui://"));
    expect(screens.map((r: any) => r.uri).sort()).toEqual(Object.values(WIDGETS).sort());
    for (const screen of screens) expect(screen.mimeType).toBe("text/html;profile=mcp-app");
  });

  it.each(Object.values(WIDGETS))("%s is one page that loads nothing from outside", async (uri) => {
    const { result } = await rpc("resources/read", { uri });
    const [page] = result.contents;
    expect(page.mimeType).toBe("text/html;profile=mcp-app");
    expect(page.text).toContain('<div id="root">');
    expect(page.text).not.toMatch(/<script[^>]*\ssrc=|<link[^>]*\shref=/i);
    expect(page._meta.ui.csp).toBeUndefined();
  });

  it("need a sign-in, like everything else", async () => {
    expect((await send("resources/read", { uri: WIDGETS.purchaseOrders }, null)).status).toBe(401);
  });
});

describe("the tools that show screens", () => {
  it("ask the model not to write a list out again, but keep it in the text", async () => {
    database.rows = [
      { po_id: 1, po_ref: "PO-1001", created_date: "2026-01-01", supplier: "Lahore Writing Co", status: "sent", progress: "Sent", reason: null, products: "Stapler x 1", total: 5 },
    ];
    const result = await callTool("list_purchase_orders", {});

    expect(result.content[0]?.text).toContain("Don't repeat it");
    // An app that shows no screens still gets the rows.
    expect(result.content[0]?.text).toContain("Lahore Writing Co");
  });

  it("open_reorder_form says why when there is nothing to order", async () => {
    const result = await callTool("open_reorder_form", {});
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("no suppliers or products");
  });
});
