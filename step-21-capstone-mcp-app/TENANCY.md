# How Stockroom keeps companies apart

A decision record from step 7, carried through to the capstone, Stockroom Inventory. A **tenant** is one customer company.

## The three ways

| | Shared tables with row-level security | A schema per company | A database or Neon project per company |
| --- | --- | --- | --- |
| **Isolation** | Postgres hides other companies' rows. Every table needs its policy | Separate tables, but a wrong schema setting reaches another company | Strongest: a query can't reach tables in another database. A separate project also separates compute and passwords |
| **Cost** | A few rows per new company | A full set of tables per company | A database per company; a project per company also has its own compute and limits |
| **Migrations** | Run once | Run once per company | Run once per database, and one can fall behind |
| **Noisy neighbours** | One heavy company slows the others | Same | A separate project isolates compute. A second database on the same branch does not |
| **Backups and restore** | Restoring one company means picking out its rows | Hard to restore one alone | A project per company can be restored alone |
| **Compliance** | Harder to show that data is separate, or to keep it in another region | Same server and region | Easiest, especially with a project per company in the required region |

[Neon's multitenancy guide](https://neon.com/docs/guides/multitenancy) recommends a project per company where possible, and advises against a schema per company. [Book lesson 19.7](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/) advises starting every company in shared tables with row-level security, and moving one out only for a reason you can write down.

## Decision

- **Shared tier (the default):** shared tables with forced row-level security, as built in step 6. Stockroom is signing many small distributors, so a new company must cost almost nothing.
- **Enterprise tier:** the company's own database, with the same migrations and row-level security still on. The reason to write down: the large retailer insists on its own database.
- **Schema per company:** rejected. It costs more work than shared tables and isolates less than a database.

This follows the book rather than Neon's advice, because most Stockroom customers are small.

### What this practice setup does not give

The enterprise database is a second database (`enterprise`) on the same Neon branch, not its own project. So:

- both databases share compute, so one company's heavy use can slow the other;
- Postgres roles belong to the whole branch, so the app's password works on both databases (row-level security still applies);
- restoring the branch restores both.

A real enterprise customer should get its own Neon project. Only the Hyperdrive config and the owner connection string would change, not the tools.

## One tenant context per request

`{ orgId, userId, role, tier }`, resolved once, before any tool exists:

| Field | Comes from |
| --- | --- |
| `orgId`, `userId` | The verified access token. The user picked the company when connecting |
| `role` | The membership table in D1, read on every request |
| `tier` | The `tenants` table in the shared Neon database. A company with no row is shared |

No tool takes a company or user ID. Working in another company means reconnecting. Each new connection asks which account to use (a browser can stay signed in to several), then which company, then for permission again. A removed member or a demoted admin loses access on the next call.

The `tenants` table is in Neon, not D1, because D1 holds only sign-in data. Row-level security lets a request read only its own company's row, and the app can't change it: only an owner script moves a company to another tier.

## Where the server touches company data

This server has tools, eight screens served as `ui://` resources and two skills served as `skill://` resources. It has no prompts (NOTES.md says why). Every row follows one rule: the company and user come from the verified token, and no tool, resource or message takes one as input.

| Place | Company data it touches | How it is kept to the caller's company |
| --- | --- | --- |
| `get_stock_levels`, `get_inventory_summary`, `lookup_product`, `show_inventory_dashboard`, `answer_inventory_question`, `describe_schema` | Products, suppliers, stock movements | The tenant router opens the company's database and sets the company for one transaction. Row-level security checks it again |
| `record_stock_movement` | A stock movement, maybe a `stock.low` event | Same transaction. Asks the user first and records the user |
| `list_purchase_orders`, `get_purchase_order`, `open_reorder_form` | Purchase orders, lines, suppliers, products | Same. A page cursor holds only a number; another company's number finds nothing |
| `create_purchase_order`, `save_reorder_form`, `submit_draft` | A purchase order and lines, then an approval run | Same. An idempotency key belongs to one company. The supplier and products must belong to it |
| `approve_purchase_order`, `record_delivery`, `cancel_purchase_order` | An order's status, and stock on delivery | Looked up in the company's rows first, and only then is its Workflow run asked. Manager only for approval |
| The purchase order Workflow | The order, its supplier and stock | Carries the tenant envelope, checks the order is in that company, and re-reads the approver's role right before sending and before adding stock |
| `search_supplier_terms`, `find_products`, `add_terms_document` | Passages and product embeddings | Router, then the company's transaction. See [SEARCH.md](SEARCH.md) |
| `weekly-reorder-review` skill | No company data | The same text for everyone; it tells the model to use company-scoped tools |
| `company-playbook` skill, `get_reorder_review_guide` | The company's playbook and currency | Built per request from the verified company's row; results are `cacheScope: "private"` |
| `add_to_draft`, `view_draft`, `clear_draft` | The user's draft purchase order | Durable Object `org:<orgId>:user:<userId>`, named from the verified sign-in |
| Rate limit on every write tool | A count of the user's recent writes | The same object, so one company's calls never use up another's |
| `bulk_import_stock`, the queue and dead-letter consumers | An import record, queue messages with CSV rows, count movements | Admin only. Each message carries the tenant envelope. The consumer re-reads membership, role and plan, and writes only if the import belongs to that company and user |
| `get_import_status`, `resume_import` | An import record | Filtered by company and user; another's import looks the same as a missing one |
| The outbox, `list_recent_events`, `events/poll`, `events/stream`, `events/subscribe` | Events and webhook subscriptions | Written in the company's own transaction, read through the verified company. Subscriptions live in the user's own object. Publishing and delivery re-check membership |
| `low_stock_alerts`, `approval_threshold`, currency | Company settings | Admin only. Cached in KV under a company key, never a shared one |
| The plan check on every tool call | The company's monthly counts and plan copy | Durable Object `org:<orgId>:usage`, made from the verified company only |
| `get_my_plan`, `upgrade_plan`, `manage_subscription`, `/stripe/webhook` | The company's plan, Checkout sessions | Admin only for changes. The Stripe customer is read from the company's own row |

## Known limits

- **Invitations:** the server sends no email. Only a signed-in user whose **verified** email matches can accept.
- **Settings cache:** an update writes the company's KV key, and a copy may be served for about a minute elsewhere.
- **Removal:** access is checked on every request, so it ends at once, although the old token has not yet expired.
- **Seeded companies** get the sample stockroom and its one received order, not the demo's waiting or sent orders, because those need an approval run.

## Test results

All 296 Workers-runtime tests and 121 Postgres tests passed on 2026-12-09 (`npm test` runs both). The cross-company suite in `test/tenancy/` signs users in to the real Worker, with three in-memory Postgres databases: Alpha and Beta on the shared tier and Corp on the enterprise tier. Each company has a supplier, product, stock movement and purchase order no other company may see.

| Attempt | Result |
| --- | --- |
| Every read tool, as each company | Only its own data, from its own database |
| Another company's order or supplier by name, number or a forged page cursor | Nothing, the same answer as for something that doesn't exist |
| An `org_id` and `user_id` argument on every tool | The call is never run for the named company |
| Resources | Only the eight screens are listed, identical for every company and holding no data. Other URIs fail |
| Another company's playbook, through `skills/list`, `skills/get` and `resources/read` | Each company gets only its own |
| A member changing the playbook | 403 |
| `create_purchase_order` for another company's supplier | Nothing saved, the same answer as for an unknown supplier |
| A query with no `WHERE`, in either database | Row-level security shows only the company's own rows, and none with no company set |
| Writing a row for another company | Refused by row-level security |
| Naming the enterprise company inside the shared database | No rows there |
| Draft purchase orders | One user, one company; the same person in two companies has two drafts |
| The same idempotency key in two companies | Two orders, each in its own company |
| Searching for another company's rule or product, word for word | Only the company's own |
| A removed member's token | 403 on the next request, before any database is reached |
| A member or demoted admin calling an admin tool | 403 |
| A queue message naming another company, user or import | Nothing written, in any database |
| Removing or demoting the user between two batches of an import | The import is marked refused, with the reason |
| Another company's events by tool, poll, stream or webhook | Never sent or shown |
| Removing the user after an event is queued for them | Nothing sent, and their subscription is deleted |
| A member turning low stock alerts off | 403 |
| The sign-in library's own member endpoints from a browser | 404 |

Live check on the deployed server, 2026-12-09 (`npm run check:tenants`): two users in two different companies each listed only their own members, and a token from this server was refused by another server. The data-level checks above ran in the test suites; a hand check in Claude and ChatGPT is still to do.
