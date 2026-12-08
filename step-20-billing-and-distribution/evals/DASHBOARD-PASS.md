# Dashboard evaluation: Claude and ChatGPT

The 20 prompts in `evals/dashboard.json`, run by hand in each app against the
deployed server (`https://learn-mcp-step-19.syeda-hoorain-ali8.workers.dev/mcp`).
The automated half (`npm run evals:dashboard`) needs Claude API credits, which this
project doesn't have, so this pass is the evaluation.

**How to run it**

- Run on 2026-12-08 with Claude in Chrome: claude.ai (Haiku 5.5, the app's default)
  and ChatGPT, claude.ai signed in to the server as `testuser2` (distributor, shared tier),
  ChatGPT as `testuser1` (retailer, enterprise tier), so both tiers were exercised.
- One new chat per prompt. Type the prompt as written. Don't name a tool.
- Claude shows the tool it called. ChatGPT doesn't: keep
  `npx wrangler tail --env production --format pretty` running and read the
  `tool` in each audit line.
- **Tool**: the tools the server logged for that chat. **Screen**: the screen that appeared (or none).
  **Pass** when the expected tool ran and its screen appeared, and the answer is right.
  Read-only calls before it (settings, the companies list) are noted, not failed.
- 16 starts a report, which then waits for an admin's approval. Don't approve it.

| # | Prompt | Expected tool | Expected screen | Claude tool | Claude screen | Claude | ChatGPT tool | ChatGPT screen | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | How did we do last quarter? | `show_sales_dashboard` (last_quarter) | dashboard | `show_sales_dashboard` | dashboard | pass | `show_sales_dashboard` | dashboard | pass |
| 2 | Are we on track for our targets this month? | `show_sales_dashboard` (this_month) | dashboard | `show_sales_dashboard`, after `get_sales_summary`, `get_company_settings`, `get_sales_review_guide` | dashboard | pass, late | `show_sales_dashboard` | dashboard | pass |
| 3 | Give me an overview of how the year is going. | `show_sales_dashboard` (this_year) | dashboard | none (answered from Claude's memory) | none | FAIL | `show_sales_dashboard` | dashboard | pass |
| 4 | How did last month compare with the month before? | `show_sales_dashboard` (last_month) | dashboard | `show_sales_dashboard` | dashboard | pass | `show_sales_dashboard` | dashboard | pass |
| 5 | How did sales go between 1 March and 15 May? | `show_sales_dashboard` (from, to) | dashboard | `show_sales_dashboard` (from, to) | dashboard | pass | `get_sales_summary`, `get_company_settings` | sales chart | FAIL |
| 6 | What will sales look like next quarter? | `get_sales_forecast` (3) | forecast | `get_sales_forecast` | forecast | pass | `get_sales_forecast` | forecast | pass |
| 7 | Can you project our revenue for the next six months? | `get_sales_forecast` (6) | forecast | `get_sales_forecast` | forecast | pass | `get_sales_forecast` | forecast | pass |
| 8 | Which products sold best this financial year? | `get_sales_summary` (product) | sales chart, bars | `get_sales_summary`, after `get_company_settings` | sales chart | pass | `get_sales_summary`, after `get_company_settings` | sales chart | pass |
| 9 | Who are our ten biggest customers? | `get_sales_summary` (customer) | sales chart, bars | `get_sales_summary` and `answer_business_question` | sales chart | pass | `answer_business_question` | none (ChatGPT's own table) | FAIL |
| 10 | Show me revenue month by month. | `get_sales_summary` (month) | sales chart, columns | `get_sales_summary` | sales chart | pass | `get_sales_summary`, `get_company_settings` (rerun after the fix) | sales chart | pass |
| 11 | Show me the big orders from October. | `list_orders` | orders table, large marked | `list_orders` | orders table | pass | `list_orders` | orders table | pass |
| 12 | What has Bolan Distributors ordered recently? | `list_orders` | orders table | `list_orders` | orders table | pass | `list_orders` | orders table | pass |
| 13 | I need to enter an order but I don't have all the details yet. | `open_order_form` | order form | `open_order_form` | order form | pass | `open_order_form` (second try) | order form | pass |
| 14 | What's in my draft order? | `view_draft` | draft | `view_draft` | draft (empty) | pass | `view_draft` | draft (empty) | pass |
| 15 | Has my CSV import finished? | `get_import_status` | import status | `get_import_status` | import status (none) | pass | `get_import_status` | import status (none) | pass |
| 16 | Build our sales report for 2026. (don't approve) | `generate_sales_report` or `start_sales_report` | report status | `generate_sales_report` | report status, waiting for approval | pass | `start_sales_report`, with `get_report_status` | report status, waiting for approval | pass |
| 17 | Let's do the monthly sales review. | `show_sales_dashboard` (with the skill) or `get_sales_review_guide` | dashboard, or none | `show_sales_dashboard` | dashboard | pass | `get_sales_review_guide`, then `show_sales_dashboard` | dashboard | pass |
| 18 | Which month had the most orders, and how many? | `answer_business_question` | none | `get_sales_summary` (month) | sales chart | FAIL | `get_sales_summary` (month) | sales chart | FAIL |
| 19 | Is revenue going up or down lately? | `show_sales_dashboard`, `get_sales_summary` or `get_sales_forecast` | that tool's screen | `get_sales_summary` | sales chart | pass | `get_sales_summary` | sales chart | pass |
| 20 | What's our average order value this quarter? | `show_sales_dashboard` (this_quarter) | dashboard | `get_sales_summary` | sales chart | FAIL | `show_sales_dashboard` | dashboard | pass |

**Result:** Claude 17/20, ChatGPT 17/20.

## Notes

**What the first run found, and the fixes (deployed before the final run).** Claude
first answered "how did we do last quarter?" with `get_company_settings` and
`get_sales_summary`, and never opened the dashboard: the older tools still
described themselves as the way to see how a period went. Three changes:

- `get_sales_summary` now says it is for one breakdown in detail (by month, product
  or customer), and that a period's totals, average order or comparison belong to
  `show_sales_dashboard`.
- `show_sales_dashboard` says to use it first for how a period went, including given
  dates and the average order, and that it reads the currency, financial year and
  targets itself, so no settings call is needed first.
- `get_company_settings` says it is for the settings themselves, not for progress
  against a target.

After these, Claude's prompts 1, 4 and 5 moved to the dashboard.

**Failures left, and why**

- **3, Claude:** "how the year is going" doesn't mention sales, and claude.ai has
  memory turned on, so it answered about the user's own year from memory and never
  called a tool. A client and wording issue, not a server one: ChatGPT, with no such
  memory, opened the dashboard.
- **20, Claude:** chose `get_sales_summary`, whose screen shows revenue and orders,
  so the answer (22,353 per order) is right but it isn't the dashboard. ChatGPT chose
  the dashboard. Claude ran on Haiku 5.5, the app's default, which leans on the older
  tool here.
- **5, ChatGPT:** for dates it chose `get_sales_summary` with a date range. Right
  numbers, wrong screen. Claude chose the dashboard after the fix.
- **9 and 10, ChatGPT:** first used `answer_business_question` (the ready-made
  reports) and drew its own table and chart instead of the sales chart. That tool's
  description now opens by sending charts, rankings and breakdowns to
  `get_sales_summary`. On the rerun, 10 moved to `get_sales_summary` and the sales
  chart; 9 ("ten biggest customers") still chose `answer_business_question`, which
  has a top-customers report of its own. Left as is: the answer is right, only the
  screen is ChatGPT's own.
- **18, both:** both chose `get_sales_summary` by month and read the answer off it
  (August, 13 orders). The answer is right and arguably the better choice; the
  expectation (`answer_business_question`, no screen) may be what's wrong here.

**Other observations**

- 13 in ChatGPT made no tool call the first time (that chat's page also showed an
  earlier answer, so the run is unreliable); a clean retry opened the form.
- 16 needs no confirmation: generating a report only drafts it, and the screen shows
  it waiting for an admin's approval, which is where the confirmation is. It was not
  approved.
- The screens follow each host's dark theme. Screens were looked at for 1, 13 and 16
  in both apps (and 5, 18, 20 in Claude); the rest are judged from the tool log.
