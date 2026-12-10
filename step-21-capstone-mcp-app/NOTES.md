# Step 21 notes: Stockroom Inventory

**Live MCP URL:** `https://learn-mcp-step-21.syeda-hoorain-ali.workers.dev/mcp`

**Project defence video:** https://youtu.be/HcF10WHLLHs

**Client demo video:** https://youtu.be/E21nSrfRx6I

> Status: deployed on 2026-12-09. Results below are what was actually run. The screenshots are saved. CLIENT.md was done with a simulated client (a Claude agent), and says so. The defence video and the client demo video are recorded (links above).

## In my words

This step I built Stockroom Inventory. You ask Claude or ChatGPT about stock and a screen shows up in the chat, like a dashboard or a reorder form. You can draft a purchase order, a manager approves it, and a delivery adds the stock.

It reuses the platform from the earlier steps, so each company only sees its own data and every write asks first. I picked nine extras and explain each below. I tested 38 prompts by hand: Claude passed 37, ChatGPT 38.

## The product

**Stockroom Inventory** is Stockroom's second product: an inventory and purchasing app for small distributors and retailers. Staff ask Claude or ChatGPT things like "what is low on stock?" or "reorder the shortfall from Acme", and the right screen appears in the chat.

- **Who uses it.** A *manager* (Better Auth role `admin`) approves purchase orders, imports price lists and changes settings and plans. *Staff* (role `member`) look up stock, record counts and draft purchase orders.
- **One company, one stockroom.** Every company has its own products, suppliers, stock and orders. The company comes only from the verified token.

## Architecture (core)

| Piece | Choice | Why |
| --- | --- | --- |
| Server | Cloudflare Worker, `createMcpHandler`, MCP SDK v2, Streamable HTTP at `/mcp` | The bootcamp stack |
| Sign-in | Better Auth + D1, organization plugin, OAuth for Claude and ChatGPT | Companies, roles, CIMD for the clients |
| Business data | Neon (branch `step-21`), shared tables with row-level security, reached through Hyperdrive | Source of truth, per-transaction `app.tenant_id` |
| Screens | React MCP Apps widgets: stock table, reorder form, purchase-order card, KPI dashboard (plus plan, import status, draft, approval) | Chosen by the model from intent |
| Safety | `SECURITY.md` threat model, scopes, rate limits, sealed confirmations, untrusted-text marking | Step 16 |
| Proof | Workers-runtime tests, Postgres tests, 25-prompt eval, logs and traces, cross-tenant suite | Steps 7, 17 |
| Production | One production environment (free plan limits), `npm run deploy`, smoke test, rollback | Step 18 |
| Price | Monthly price in `CLIENT.md` with the costs behind it | Step 20 |

### Data model (3NF, every key starts with `org_id`)

- `suppliers` (name, email, city, lead_days)
- `categories`
- `products` (sku, name, category, preferred supplier, unit_cost, reorder_point, reorder_qty)
- `stock_movements` (product, quantity change, reason: receipt, sale, adjustment, count). **Stock on hand is the sum of movements**, never a stored number, so it can't drift.
- `purchase_orders` (po_ref such as PO-1001, supplier, status: draft, pending_approval, approved, sent, received, cancelled)
- `purchase_order_lines` (product, quantity, **unit_cost copied at order time**)

### Tools

| Tool | Reads or writes | Screen |
| --- | --- | --- |
| `find_products`, `lookup_product`, `describe_schema`, `answer_inventory_question` | read | none |
| `get_stock_levels` (low stock first) | read | stock table |
| `get_inventory_summary` | read | none |
| `show_inventory_dashboard` | read | KPI dashboard |
| `list_purchase_orders`, `get_purchase_order` | read | purchase-order list and card |
| `open_reorder_form` | read | reorder form (saves with an app-only tool, after a confirmation) |
| `record_stock_movement` | write, confirms | none |
| `create_purchase_order` | write, confirms, idempotent | purchase-order card |
| draft tools (`add_to_draft`, `view_draft`, `submit_draft`, `clear_draft`) | per-user draft in a Durable Object | draft screen |
| `bulk_import_stock`, `get_import_status`, `resume_import` | background import | import status |
| `approve_purchase_order`, `record_delivery`, `cancel_purchase_order`, `get_purchase_order` | Workflow | purchase-order card |
| `search_supplier_terms` | read, cites or abstains | none |
| `list_recent_events`, event poll/push/webhook | read | none |
| company, playbook, member, billing tools | from steps 4, 10, 16, 20 | plan |

## The extras I chose, and why

| Extra | The client's need | Why something simpler isn't enough | Running cost |
| --- | --- | --- | --- |
| **Search by meaning** | Staff ask "can we send back damaged pallets?" and need the supplier's own wording | Keyword search misses "return" vs "send back"; a wrong answer about terms costs money, so it cites document and line or abstains | Workers AI embeddings: about a fraction of a cent per search; documents embedded once. Neon storage is tiny |
| **KV cache** | Settings and supplier lookups happen on nearly every call | Reading Neon each time adds latency; one minute of staleness is fine for settings | Free-plan KV reads; effectively zero |
| **Skills** | "Do the weekly reorder review" is a procedure the model should follow the same way every time, with each company's own approvers | A prompt isn't served per company; a skill plus a per-company playbook is | None beyond the tool calls |
| **Draft purchase order (Durable Object)** | A buyer builds an order over several messages | Memory is lost between requests; a database row for a half-built order is overkill and would show up in reports | One small SQLite object per user; free plan includes it |
| **Bulk import (Queues)** | Loading a supplier price list or a stock count of hundreds of rows | A single tool call times out and can't report which rows failed | Queue operations, a few per import; free plan |
| **PO approval (Workflow)** | A manager approves, the order is sent, the app waits for delivery and reminds | A tool call can't wait days; an approval must survive restarts and re-check the manager's role when they approve | Workflow steps per order; waiting costs nothing |
| **Events** (`stock.low`, `po.approved`, `delivery.received`) | The client's own systems (or a Slack bot) must learn when something happens | Polling the tools is wasteful and misses moments; events can be polled, pushed or sent to a webhook | A queue message per event; free plan |
| **Self-serve billing** | Stockroom sells to many companies on plans | A bespoke build would be invoiced, but Stockroom sells a product | Stripe fees only when someone pays; test mode here |
| **Directory listing** | Customers should find the app in Claude's and ChatGPT's directories | Without the submission pack the listing review bounces | None |
| **Enterprise database** | One enterprise customer requires its own database | Row-level security isolates data, but an enterprise buyer's security review asks for physical separation | A second Neon database and Hyperdrive config |

### Extras I left out, and why

- **Resources and prompts.** Supplier terms and the catalog are already reachable through tools and search, and prompts are rarely used; the skill covers reusable procedures.
- **Company sign-in (SSO).** The first customers are small shops with no identity provider. Add it when one asks.
- **Tasks.** The approval Workflow already has a status tool; a standard Task wrapper adds little until client support settles. The month-end valuation report isn't needed yet.

### Fallbacks for rolling-out extensions

- **Skills.** If a client doesn't load skills, `get_reorder_review_guide` returns the same steps as a tool result, and the playbook tools work without skills.
- **Events.** If a client can't receive pushes, `list_recent_events` is a plain tool.
- **Elicitation.** Where a client can't ask for a confirmation, the write tools use a two-call fallback (they return a confirmation token, and the second call completes).

## Architecture

```mermaid
flowchart LR
  C[Claude / ChatGPT] -->|OAuth, Streamable HTTP| W[Worker /mcp<br/>createMcpHandler]
  W --> A[(D1: sign-in, companies, roles)]
  W --> H[Hyperdrive] --> N[(Neon: shared tier + enterprise database<br/>forced row-level security)]
  W --> K[(KV: settings cache)]
  W --> U[Durable Objects<br/>draft PO, rate limits, plan usage]
  W --> Q[Queues: stock import, events] --> W
  W --> F[Workflow: PO approval<br/>waitForEvent] --> N
  W --> AI[Workers AI bge-m3] --> N
  S[Stripe test mode] -->|signed webhook| W
```

## What I ran, and what happened

| Check | Result (2026-12-09) |
| --- | --- |
| `npm test`, Workers runtime | 296 passed (20 files) |
| `npm test`, Postgres | 121 passed (6 files), including the retrieval question set and the isolation tests |
| `npm run check:architecture` | 5 rules, no crossings |
| `npm run neon:check` | All safety rules hold on both databases |
| `npm run smoke` | Passed: `/mcp` without a token is 401, the metadata names this URL |
| `npm run check:tenants` (live) | Passed: two users in different companies; neither lists the other's members; a token from this server is refused by another server |
| 38-prompt model eval, automated (`npm run evals`) | **Not run.** It needs Claude API credits and the key in `.dev.vars` was rejected (401), so the manual pass below is the evaluation |
| 38-prompt eval, by hand (`evals/MANUAL-PASS.md`) | First pass: claude.ai 28 of 38, ChatGPT 28 of 38. After fixing tool descriptions, the reorder form and the confirmation window, and rewriting prompts 7, 12, 14 and 15, only the failed ids were run again. Claude: 37 of 38, with 33 counted as a fail (it treated "upgrade our plan" as its own Anthropic plan until told "of stockroom"); 26 and 36 gave correct answers through other tools and are counted as passes. ChatGPT: 38 of 38. The ids that passed the first time were not re-run |

The retrieval question set (14 questions) runs inside the Postgres tests, with the offline test embedder. The real model was used only to embed the two live companies' documents and 17 products each.

## Setup for a new client company

1. Create a Neon branch, then `npm run neon:create-database`, `neon:migrate`, `neon:connector`, `neon:hyperdrive`, `neon:check`.
2. `npm run db:migrate` for the D1 sign-in database; create the KV namespace and four queues; put the ids in `wrangler.jsonc`.
3. Secrets: `BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` with `wrangler secret put --env production`. `npm run stripe:setup` creates the test plans and the webhook endpoint.
4. `npm run deploy`, then `npm run smoke`.
5. The client's admin signs up in the browser and sets the approval amount with `update_company_settings` (until then every order waits for a manager).
6. `npm run stock:seed -- <email>` loads the sample stockroom, or `bulk_import_stock` loads their own counts. `npm run embed -- <email> distributor` loads supplier terms. Enterprise customers: `npm run tenant:set -- <email> enterprise` first.

## Known limits

- No real email goes to suppliers. "Send" marks the order `sent`; the buyer sends it.
- One supplier per purchase order. Prices are the product's unit cost, copied when the order is made.
- An order under `approval_threshold` approves itself. A company that has not set an amount has a threshold of 0, so every order goes to a manager until an admin sets one with `update_company_settings`.
- A part delivery is supported (`record_delivery` with the SKUs and units that arrived): the order stays `sent`, its progress says how much is still to come, and the approval run waits again for the rest. Extra units beyond what was ordered are refused, and a line can't be received twice over. The reminders restart after each delivery, and an order whose rest never arrives fails after three reminders, with the stock that did arrive kept.
- There is no staging Worker for this step, so the by-hand pass ran against production data (the test companies). RELEASE.md explains the gate that stands in for it and what a staging environment would need.
- The automated eval (`npm run evals`) was not run, because it needs Anthropic API credits. The 38-prompt pass was done by hand in claude.ai and ChatGPT, and only the failed prompts were run again after the description changes. Claude Desktop was checked on four prompts only (1, 8, 12 and the new supplier list), and all four passed.
- Carried from step 20: two Stripe events handled in the same second can be applied in either order, and a usage count can be lost when a Worker is evicted before it saves.
- Tasks are not implemented (see above). Events can be polled, streamed or sent to a webhook.
- A seeded company gets only the sample stockroom and its one received order.
- Billing is Stripe test mode only; the directory listings are prepared, not submitted (see DISTRIBUTION.md).
- `npm run eval:retrieval` run on its own fails on an extensionless import in `src/db.ts`; the same question set passes inside `npm test`.

## Demo script (3 minutes)

About 2 min 40 s: a title slide and the client's problem, eight scenes recorded in the live app, then a diagram of how it works and the price. Before recording, the approval amount is set to Rs 50,000 (the client's own limit).

1. "What is low on stock?" The stock table, lowest first, with search and chips.
2. "Show our inventory dashboard." The KPIs and the two charts.
3. "Start a purchase order to Karachi Paper Mills for 100 reams of A4", then confirm. At Rs 88,000 it is over the limit, so the order card waits for approval.
4. As the manager: Approve on the card. (Staff are refused; there is no staff login in the demo, so this is said, and the tests show it.)
5. "The A4 from Karachi Paper Mills arrived. Mark it received." The A4 stock goes up by 100.
6. "Cartons arrived crushed. How soon must we report it?" 48 hours, form DMG-4, citing document and line. A question the terms don't cover is declined.
7. "What Stockroom plan are we on?" The plan screen, usage and reset date.
8. In ChatGPT, as the second company: "Show our purchase orders." Its own list, without the A4 order.

## Price

$29 a month per company on Pro (200 purchase orders a month), $99 on Team (1,000), Free for 10. Our cost for one company at this size is about $1 to $3 a month. Setup is a one-off $400. All of it is a plan until a real client agrees, as CLIENT.md says.

## Required reading: what I would sell first

I would first sell a monthly stock and purchasing close to one small distributor I already know: a report by the fifth working day that reconciles system counts against the shelf, explains every difference, and lists what to reorder, with me signing it off. I would charge a fixed monthly fee per business, not by the hour, and set it from my own hours in a one-month pilot, below what the client pays someone to do it by hand. The tenant isolation from this step is what lets me serve several clients without mixing their data. (Read: the four "From skills to income" pages starting with "Sell the work, not the software".)

## Reflection

- **What I learned:** A new product can reuse a platform. Most of the work was the data model and the tool descriptions, because the tenant, auth, billing and test parts carried over.
- **What was hard and how I got past it:** 28 of 38 on the first pass looked like many bugs, but most were the model choosing another tool or the test being wrong. I fixed the descriptions and reran only the failed prompts.
- **What I will learn next on my own:** I will add an MCP server with generative UI to my own personal project, using what I learned here: widgets for the screens and clear tool descriptions so the model picks the right one.
