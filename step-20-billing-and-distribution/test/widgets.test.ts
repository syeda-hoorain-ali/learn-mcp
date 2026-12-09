// The screens as a chat app sees them: which tool points to which page, and what
// is in the page it loads.
import { beforeEach, describe, expect, it } from "vitest";
import { WIDGETS } from "../src/widgets/uris";
import { callTool, rpc, send } from "./client";
import { database, useFakeDatabase } from "./fake-database";

beforeEach(() => useFakeDatabase());

const LINKS = {
  list_orders: WIDGETS.orders,
  get_sales_summary: WIDGETS.salesChart,
  open_order_form: WIDGETS.orderForm,
  // The form's own save, hidden from the model.
  save_order_form: WIDGETS.orderForm,
  generate_sales_report: WIDGETS.reportStatus,
  start_sales_report: WIDGETS.reportStatus,
  show_sales_dashboard: WIDGETS.dashboard,
  get_sales_forecast: WIDGETS.forecast,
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
    expect((await send("resources/read", { uri: WIDGETS.orders }, null)).status).toBe(401);
  });
});

describe("open_order_form", () => {
  it("answers in text too, for apps that show no screens", async () => {
    database.rows = [{ name: "Corner Shop", email: "corner@shop.example", city: "Lahore", price: 5 }];
    const result = await callTool("open_order_form", {});

    expect(result.content[0]?.text).toContain("Nothing has been saved");
    expect(result.content[0]?.text).toContain("Corner Shop");
    expect(result.structuredContent.customers).toHaveLength(1);
  });

  it("asks the model not to write the result out again, but keeps it in the text", async () => {
    database.rows = [{ order_id: 1, order_ref: "SO-1", order_date: "2026-01-01", customer: "Corner Shop", city: "Lahore", products: "Stapler x 1", total: 5 }];
    const result = await callTool("list_orders", {});

    expect(result.content[0]?.text).toContain("Don't repeat it");
    // An app that shows no screens still gets the rows.
    expect(result.content[0]?.text).toContain("Corner Shop");
  });

  it("says why when there is nothing to order", async () => {
    const result = await callTool("open_order_form", {});
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("no customers or products");
  });
});
