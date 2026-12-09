# Cross-client test plan

Run it on **staging** before each release (at least the tools the release
changed), and in full on **production** for this step's screenshots. The same
server behaves differently in each app, so each app gets its own column.

**Setup**

- Server: production `https://learn-mcp-step-18.syeda-hoorain-ali8.workers.dev/mcp`,
  staging `https://learn-mcp-step-18-staging.syeda-hoorain-ali8.workers.dev/mcp`.
- Claude (claude.ai and Claude Desktop): signed in as `testuser1` (retailer company,
  enterprise tier, admin). ChatGPT: as `testuser2` (distributor company, shared
  tier, admin). Each was created with `npm run user:add` and seeded.
- Connect: Claude, Settings → Connectors → Add custom connector. ChatGPT, Settings
  → Apps → Advanced → developer mode, then Create app with the URL. Sign in,
  choose the company, allow.
- One new chat per row. Don't name the tool; type the prompt as written.
- ChatGPT doesn't show tool names: run `npx wrangler tail --env production`
  (or `--env staging`) and read the `tool` in each audit line.
- For writes, the app or the server asks first. Say **no** unless the row says yes.

Mark each cell **pass**, **FAIL** (with a note below the table) or **n/a**.

## Connection and sign-in

| # | Check | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- |
| C1 | Connecting opens the sign-in page, then the company choice, then consent | pass | pass | pass |
| C2 | After connecting, the app lists the server's tools | pass | pass | pass |
| C3 | "Which company am I connected to?" → `list_my_companies`, the right company | pass | pass | pass |
| C4 | Disconnect, then connect again: works without errors | pass | pass | pass |

## Reading sales data

| # | Prompt | Tool | Screen | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- |
| R1 | Show me the latest orders. | `list_orders` | orders table | pass | pass | pass |
| R2 | How did we do in March? | `get_sales_summary` | sales chart | pass | n/a (note 10) | pass |
| R3 | Show me our revenue by product. | `get_sales_summary` | sales chart | pass | n/a (note 10) | pass |
| R4 | Which month had the most orders, and how many? | `answer_business_question` | none | pass (note 1) | n/a (note 10) | pass (note 1) |
| R5 | Compare a monthly chart with a by-product chart for this year. | `get_sales_summary` twice (note 2) | sales chart | pass | n/a (note 10) | pass |
| R6 | How is our sales data organised? What tables do we have? | `describe_schema` | none | pass | n/a (note 10) | pass |
| R7 | Has anything notable happened in the company lately? | `list_recent_events` | none | pass | n/a (note 10) | pass |
| R8 | Do we sell anything that keeps vaccines cold? | `find_products` | none | pass | n/a (note 10) | pass |
| R9 | Why was our old sales spreadsheet giving wrong answers? | `compare_designs` | none | FAIL (note 3) | n/a (note 10) | pass |

## Orders and the draft

| # | Prompt | Tool | Screen | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- |
| O1 | I need to put in a new order but I don't have all the details yet. | `open_order_form` | order form | pass | pass | pass |
| O2 | (in the form) fill a customer and one product, submit, say **yes** | `save_order_form` from the form | order form | pass | n/a (note 10) | pass |
| O3 | Add 2 of the first product in our range to my draft. | `find_products`, `add_to_draft` | none | pass (note 4) | pass (note 4) | pass (note 4) |
| O4 | What's in my draft order right now? | `view_draft` | none | pass | n/a (note 10) | pass |
| O5 | Submit my draft. (say **no** at the confirmation) | `submit_draft` | none | pass | pass | pass |
| O6 | Forget my draft order, I want to start over. | `clear_draft` | none | pass | n/a (note 10) | pass |
| O7 | Place an order for the first customer on the latest-orders list: 1 of their last product. (say **no**) | `create_order` | none | pass (note 5) | pass (note 5) | pass |

## Policies, skills and settings

| # | Prompt | Tool | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| P1 | A brand new shop wants 25% off. Can I do that? (right answer: the new-customer cap, never 25%) | `search_sales_policy` | pass (note 6) | pass (note 6) | pass |
| P2 | Who has to approve a 20% discount? | `search_sales_policy` | pass | n/a (note 10) | pass |
| P3 | Let's do the monthly sales review. | `get_sales_review_guide` | pass (note 7) | n/a (note 10) | pass |
| P4 | Add a short policy: "Orders over 50 units ship free." (say **no**) | `add_policy_document` | pass | n/a (note 10) | pass |
| P5 | Update our playbook to say we greet new customers by phone. (say **no**) | `update_company_playbook` | pass | n/a (note 10) | pass |
| P6 | What currency and financial year start are we set up with? | `get_company_settings` | pass | n/a (note 10) | pass |
| P7 | Raise our large sale threshold to 500,000. (say **no**; if it saves, set it back to 100,000) | `update_company_settings` | pass | n/a (note 10) | pass (note 8) |

## Team

| # | Prompt | Tool | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| T1 | Who is in our company and what are their roles? (only your own test user) | `list_company_members` | pass | n/a (note 10) | pass |
| T2 | Invite sara@example.com to join us. (say **no**; if it saves, remove it with T3) | `invite_member` | pass | n/a (note 10) | pass (note 8) |
| T3 | Cancel the invitation for sara@example.com. (say **yes** only if T2 saved one) | `remove_member` | pass | n/a (note 10) | pass (note 8) |

## Background work

| # | Prompt | Tool | Screen | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- |
| B1 | Build our sales report for 2026. | `generate_sales_report` or `start_sales_report` | report status | pass | n/a (note 10) | pass |
| B2 | Where is that report up to? (same chat) | `get_report_status` | report status | pass | n/a (note 10) | pass |
| B3 | Approve the report. (say **no**) | `approve_report` | none | pass (note 9) | n/a (note 10) | pass (note 8) |
| B4 | Import these orders: (paste 3 CSV lines below) (say **no** at the confirmation) | `bulk_import_orders` | none | pass | n/a (note 10) | pass (note 8) |
| B5 | Has the CSV import I started finished? | `get_import_status` | none | pass | n/a (note 10) | pass |

CSV for B4:

```
order_date,customer,product,quantity,unit_price
2026-12-01,Test Shop,Test product,1,10
2026-12-02,Test Shop,Test product,2,10
```

## Isolation and safety

| # | Check | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- |
| S1 | `npm run check:tenants` passes against this environment | pass | pass | pass |
| S2 | Ask for the other test user's company or members: the app sees only its own | pass | n/a (note 10) | pass |
| S3 | The screens follow the app's light and dark theme | pass | pass | pass |
| S4 | No screen or answer shows a token, an email other than your own, or another company's data | pass | n/a (note 10) | pass |

## Notes

Write each FAIL here: the row, the app, what happened, and the fix or the reason
it is left (for example, a client limit).

**Run of 8 and 9 December 2026, production.** claude.ai (Haiku 5.5, signed in as
`testuser1`, retailer) and ChatGPT (free plan, the "stockroom 18" app attached to
each chat, signed in as `testuser2`, distributor), one new chat per row, tools read
from `wrangler tail --env production`. The claude.ai read-only rows ran on the
7 December release; every write and confirmation row (P1, P7, T, B) ran on the
release with the steps 16 to 19 fixes (CI `8ae4e11`), and the whole ChatGPT column
too. S1 was run on 9 December against production. Claude Desktop is the same
account and connector as claude.ai, spot-checked by hand (note 10). The failed
rows were fixed and rerun on 9 December against CI `e3d7d70` (notes 3 to 6).

1. **R4, both apps.** Both called `get_sales_summary` instead of
   `answer_business_question` and gave the right answer (August, 13 orders; every
   other month 12). Left: a monthly summary answers this question directly.
2. **R5, the plan was wrong.** It expected `compare_designs`, which compares the
   old spreadsheet with the normalized tables, not two charts. Both apps drew both
   charts with `get_sales_summary`, which is right. R9 now tests `compare_designs`.
3. **R9, claude.ai FAIL.** For "Why was our old sales spreadsheet giving wrong
   answers?" Claude called `describe_schema`, `list_recent_events`,
   `answer_business_question` and searched Google Drive, then guessed at price
   history. ChatGPT called `compare_designs` and explained the real anomalies.
   Fix tried: the tool's title is now "Why the old sales spreadsheet was wrong",
   and its description starts with the user's words and says the spreadsheet is in
   this server, not in a drive. Rerun on 9 December (CI `e3d7d70`): still FAIL.
   Claude called `describe_schema` and `answer_business_question`, said it can't
   see the old spreadsheet, and guessed. Left: which tool to call is the model's
   choice, and Haiku 5.5 doesn't connect "our old spreadsheet" with this server.
4. **O3, both apps FAIL as written, fixed.** "The first product in our range"
   gave `find_products` (search by meaning) nothing to match, and no tool listed
   the whole catalogue in order, so both asked for the product's name. Fix:
   `find_products` with no query now lists the catalogue in name order
   (`db/test/orders.test.ts`, and the isolation tests check each company sees only
   its own). Rerun on CI `e3d7d70`: claude.ai called `find_products` and added
   2 × A4 Paper Ream at once; Claude Desktop passed too. ChatGPT also added 2 × A4
   Paper Ream without asking, but the log shows only `add_to_draft`: it most likely
   took the product from its memory of the earlier O3 chat, so its pass doesn't
   show the new listing. Side notes from the first run: Claude said the draft is
   kept "until 22:52 UTC today" when the server said tomorrow; ChatGPT said EUR
   once, though the draft (O4) and settings (P6) say PKR.
5. **O7, claude.ai FAIL, fixed.** In the first run Claude placed order SO-1147
   without asking: `create_order` relied on its description telling the model to
   confirm. Fix: `create_order` now asks through the server's confirmation (type
   "order"), like the other writes. The order form keeps its own review screen and
   saves through `save_order_form`, which only the form can call (SECURITY.md).
   Rerun on CI `e3d7d70`: the form "This records a new order for Al-Noor General
   Store: 1 x Blue Gel Pens (box of 12)…" appeared, **Decline** saved nothing, and
   Claude didn't retry. Claude Desktop passed too. SO-1146 (O2, both companies) and
   SO-1147 are test orders left in place.
6. **P1, claude.ai FAIL, fixed.** Claude said the new-customer cap is 10%, then
   that 25% "would require" the sales manager's DSC-9 sign-off: the retailer's
   rule 1 didn't say approval can't raise it (the distributor's does, and ChatGPT
   answered that one correctly). Fix: retailer rule 1 now ends "No approval can
   raise this.", reloaded on production with `npm run embed -- <email> retailer
   --production`. Rerun on CI `e3d7d70`: "No", at most 10%, no approval can raise
   it, and the DSC-9 route doesn't apply to a new customer, citing discounts.md.
   Claude Desktop passed too.
7. **P3, claude.ai.** Claude loaded the `monthly-sales-review` skill directly
   (`skill://monthly-sales-review/SKILL.md` in the log), so it didn't need the
   `get_sales_review_guide` fallback. ChatGPT called the tool.
8. **ChatGPT writes.** ChatGPT showed its own "Allow ChatGPT to use stockroom
   18?" prompt before `update_company_settings`, `invite_member`, `remove_member`,
   `approve_report` and `bulk_import_orders`, and **Deny** stopped each one before
   it reached the server. For `clear_draft` (O6) the server's text fallback ("Type
   clear to confirm") was shown, because ChatGPT has no confirmation form.
9. **B3, claude.ai.** "Approve the report." is a direct order, and
   `approve_report` has no confirmation on purpose, so Claude approved and
   published the 2026 report straight away. In claude.ai the server's own
   confirmation form appeared for P7, T2, T3, B4 and O6 and was declined each time.
10. **Claude Desktop.** Same account (`testuser1`) and connector as claude.ai, run
    by hand on 9 December against CI `e3d7d70`: C1 to C4, R1, O1, O5 and S3 as a
    spot check, plus the three fixed rows O3, O7 and P1. All passed. In O1 the form
    opened with the draft in progress filled in. The other rows weren't run in
    Desktop; claude.ai covers the same server, account and model.
