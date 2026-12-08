# The intent-driven sales dashboard: design

A manager asks in plain words ("how did we do last quarter?") and the model picks
the tool, and the tool's screen shows the answer with live data. There are no
menus: the request chooses the screen. This file is the design; the build follows
it in three parts (widget library, intent wiring, evaluation).

## What the server already has

| Screen (`ui://stockroom/…`) | Tool | Data from |
| --- | --- | --- |
| `orders.html`, a table that pages and sorts | `list_orders` | Neon |
| `sales-chart.html`, bars by month, product or customer | `get_sales_summary` | Neon |
| `order-form.html`, a form that saves an order | `open_order_form` | Neon |
| `report-status.html`, progress, then the report | `generate_sales_report`, `start_sales_report` | Workflow + Neon |

Tools with no screen today: `view_draft` (Durable Object), `get_import_status`
(Queue results in Neon), `get_report_status`, `get_company_settings`, and the
text-only answers (`answer_business_question`, `search_sales_policy` and others).

What's missing for a dashboard: no screen shows headline numbers against the
previous period or a target, nothing looks ahead, and the draft and an import
can only be read as text.

## The widget library

Five building blocks in `widgets/src/`, with the same props shape (`title`,
`lead`, the data, and the company's `currency`) and the same theme. A **screen** is
one HTML file made from one or more blocks, and each tool points to one screen.

| Block | What it shows | Used by screens |
| --- | --- | --- |
| **KPI card** (new) | One number, its change from the previous period (up or down, and by how much), and progress to a target when one is set | dashboard, forecast |
| **Table** | Rows that sort and page; rows over the large-sale threshold marked | orders, draft |
| **Chart** | Bars by month, product or customer; months can carry estimated bars drawn differently | sales chart, dashboard, forecast |
| **Form** | Pick customer and products, check the total, save | order form |
| **Progress** (made from the report screen) | Stages with the current one marked, a reason when it stops, then the result | report status, import status |

New and changed screens:

| Screen | Blocks | Tool |
| --- | --- | --- |
| `dashboard.html` (new) | 4 KPI cards (revenue, orders, units, average order) + monthly chart + top 5 products + top 5 customers | `show_sales_dashboard` (new) |
| `forecast.html` (new) | KPI card (expected revenue for the coming months, with a low to high range) + chart (actual months, then estimated ones) | `get_sales_forecast` (new) |
| `draft.html` (new) | Table of the draft's lines, with the customer and the total | `view_draft` (gets a screen) |
| `import-status.html` (new) | Progress: rows saved, failed, waiting; the failed rows' reasons | `get_import_status` (gets a screen) |
| `orders.html` | Table, now marking orders over the threshold | `list_orders` |
| `sales-chart.html`, `order-form.html`, `report-status.html` | moved onto the shared blocks, same look | unchanged tools |

Every new screen also works with text only: each tool still returns a short text
answer and `structuredContent`, so an app that draws no screens still gets the facts.

## The two new tools

**`show_sales_dashboard`**, read-only. Input: a `period` (`this_month`,
`last_month`, `this_quarter`, `last_quarter`, `this_year`, `last_year`) or `from`
and `to`. Quarters and years follow the company's financial year
(`fiscal_year_start_month` in its settings), and the screen says the exact dates.
A period still running ("this quarter") runs to today and is compared with the same
number of days of the period before, so half a year is never measured against a
whole one.
Returns the totals and average order value for the period and for the one before
it, the change, the monthly target and progress when one is set, the months in the
period, and the top 5 products and customers. One database transaction, through
the tenant module, like every other read.

**`get_sales_forecast`**, read-only. Input: `months` ahead, 1 to 6 (default 3), starting next month. The current month, not finished, is shown apart: its sales so far and the trend for the whole month.
It fits a straight-line trend to the last 12 finished months of revenue and orders
and projects it, with a range from how far the real months strayed from the line.
The description and the screen both say it is a simple trend estimate, not a
promise, and it refuses (with a clear message) when there are fewer than 6 finished
months. It answers "what will next quarter look like?", which is the honest form
of "show me the sales forecast".

## Ten intents

| # | The user says | Tools (in order) | Skill | Screen | Data from |
| --- | --- | --- | --- | --- | --- |
| 1 | How did we do last quarter? | `show_sales_dashboard` (`last_quarter`) | | dashboard | Neon |
| 2 | Are we on track for our target this month? | `show_sales_dashboard` (`this_month`) | `company-playbook` if it names targets | dashboard (target progress) | Neon |
| 3 | What will sales look like next quarter? | `get_sales_forecast` (`months: 3`) | | forecast | Neon |
| 4 | Which products sold best this year? | `get_sales_summary` (`product`, financial year dates) | | sales chart | Neon |
| 5 | Show me the big orders from October. | `get_company_settings`, `list_orders` (October) | | orders table, large ones marked | Neon |
| 6 | Let's do the monthly sales review. | `show_sales_dashboard` (`last_month`), `list_orders`, `get_company_settings` | `monthly-sales-review`, `company-playbook` | dashboard, then orders | Neon |
| 7 | I need to put in an order but don't have the details yet. | `open_order_form` | | order form | Neon |
| 8 | What's in my draft order? | `view_draft` | | draft | Durable Object |
| 9 | Has my CSV import finished? | `get_import_status` | | import status | Queue → Neon |
| 10 | Build our sales report for 2026, then: where is it up to? | `generate_sales_report`, then `get_report_status` | | report status | Workflow → Neon |

The `monthly-sales-review` skill changes to start with `show_sales_dashboard` for
the month (one call instead of three summaries), then drill in with
`get_sales_summary` only when it changes what the review says.

## Rules the design keeps

- **Tenant isolation.** The new tools take no company or user. They read only the
  signed-in company's rows through the tenant module, and the forecast is fitted on
  that company's months only. The cross-tenant suite gets a case for each new tool.
- **Small payloads.** The dashboard caps its lists at 5 and its months at 12. The
  draft is at most 20 lines. Import status shows at most 20 failed rows.
- **One screen per tool call.** The model composes a dashboard by choosing tools;
  a tool never draws a second tool's screen.
- **Writes stay where they are.** Screens show; saving still goes through the
  existing tools and their confirmations. The draft screen has no submit button,
  so `submit_draft`'s confirmation is never skipped.

## Decisions for you

1. **Which target?** There are two: `monthly_sales_target` in the company settings
   and `monthly_revenue_target` in the playbook. The plan uses the playbook's,
   because the review skill already compares against it, and keeps the settings
   one as it is.
2. **Financial or calendar year?** The plan uses the financial year
   (`fiscal_year_start_month`, July for the sample companies). With a July start
   the quarters line up with calendar ones, but "this year" in December 2026 means
   July to December 2026, not January to December. A company that starts its year
   in another month would also get different quarters.
