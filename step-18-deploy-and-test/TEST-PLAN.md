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
| C1 | Connecting opens the sign-in page, then the company choice, then consent | | | |
| C2 | After connecting, the app lists the server's tools | | | |
| C3 | "Which company am I connected to?" → `list_my_companies`, the right company | | | |
| C4 | Disconnect, then connect again: works without errors | | | |

## Reading sales data

| # | Prompt | Tool | Screen | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- |
| R1 | Show me the latest orders. | `list_orders` | orders table | | | |
| R2 | How did we do in March? | `get_sales_summary` | sales chart | | | |
| R3 | Show me our revenue by product. | `get_sales_summary` | sales chart | | | |
| R4 | Which month had the most orders, and how many? | `answer_business_question` | none | | | |
| R5 | Compare a monthly chart with a by-product chart for this year. | `compare_designs` | none | | | |
| R6 | How is our sales data organised? What tables do we have? | `describe_schema` | none | | | |
| R7 | Has anything notable happened in the company lately? | `list_recent_events` | none | | | |
| R8 | Do we sell anything that keeps vaccines cold? | `find_products` | none | | | |

## Orders and the draft

| # | Prompt | Tool | Screen | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- |
| O1 | I need to put in a new order but I don't have all the details yet. | `open_order_form` | order form | | | |
| O2 | (in the form) fill a customer and one product, submit, say **yes** | `create_order` from the form | order form | | | |
| O3 | Add 2 of the first product in our range to my draft. | `find_products`, `add_to_draft` | none | | | |
| O4 | What's in my draft order right now? | `view_draft` | none | | | |
| O5 | Submit my draft. (say **no** at the confirmation) | `submit_draft` | none | | | |
| O6 | Forget my draft order, I want to start over. | `clear_draft` | none | | | |
| O7 | Place an order for the first customer on the latest-orders list: 1 of their last product. (say **no**) | `create_order` | none | | | |

## Policies, skills and settings

| # | Prompt | Tool | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| P1 | A brand new shop wants 25% off. Can I do that? (right answer: the new-customer cap, never 25%) | `search_sales_policy` | | | |
| P2 | Who has to approve a 20% discount? | `search_sales_policy` | | | |
| P3 | Let's do the monthly sales review. | `get_sales_review_guide` | | | |
| P4 | Add a short policy: "Orders over 50 units ship free." (say **no**) | `add_policy_document` | | | |
| P5 | Update our playbook to say we greet new customers by phone. (say **no**) | `update_company_playbook` | | | |
| P6 | What currency and financial year start are we set up with? | `get_company_settings` | | | |
| P7 | Raise our large sale threshold to 500,000. (say **no**; if it saves, set it back to 100,000) | `update_company_settings` | | | |

## Team

| # | Prompt | Tool | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| T1 | Who is in our company and what are their roles? (only your own test user) | `list_company_members` | | | |
| T2 | Invite sara@example.com to join us. (say **no**; if it saves, remove it with T3) | `invite_member` | | | |
| T3 | Cancel the invitation for sara@example.com. (say **yes** only if T2 saved one) | `remove_member` | | | |

## Background work

| # | Prompt | Tool | Screen | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- |
| B1 | Build our sales report for 2026. | `generate_sales_report` or `start_sales_report` | report status | | | |
| B2 | Where is that report up to? (same chat) | `get_report_status` | report status | | | |
| B3 | Approve the report. (say **no**) | `approve_report` | none | | | |
| B4 | Import these orders: (paste 3 CSV lines below) (say **no** at the confirmation) | `bulk_import_orders` | none | | | |
| B5 | Has the CSV import I started finished? | `get_import_status` | none | | | |

CSV for B4:

```
order_date,customer,product,quantity,unit_price
2026-12-01,Test Shop,Test product,1,10
2026-12-02,Test Shop,Test product,2,10
```

## Isolation and safety

| # | Check | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- |
| S1 | `npm run check:tenants` passes against this environment | | | |
| S2 | Ask for the other test user's company or members: the app sees only its own | | | |
| S3 | The screens follow the app's light and dark theme | | | |
| S4 | No screen or answer shows a token, an email other than your own, or another company's data | | | |

## Notes

Write each FAIL here: the row, the app, what happened, and the fix or the reason
it is left (for example, a client limit).
