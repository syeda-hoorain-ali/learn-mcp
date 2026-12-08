**Live MCP URL:** https://learn-mcp-step-06.syeda-hoorain-ali5.workers.dev/mcp

Moved to a second Cloudflare account on 2026-12-08, to stay inside the free plan's limits. The screenshots show the earlier address, `syeda-hoorain-ali.workers.dev`; the code and data are the same.

# Step 06 notes

## In my words

This step makes the sales server safe for real customers. I can page through orders, ask for totals and add a new order. The server picks the price and order number, and if any part of an order fails, nothing is saved.

The database now keeps companies apart by itself with row level security. So if a query forgets its company filter, it still can't show another company's rows.

## The tools

| Tool | What it does |
| --- | --- |
| `list_orders` | Orders newest first, a page at a time, filtered by date, customer or product |
| `get_sales_summary` | Totals of orders, units and revenue by month, product or customer |
| `create_order` | Records one order for the signed-in user's company. The only tool that writes. It needs an `idempotency_key`, so a retry after a lost answer returns the order already saved instead of recording a second one |

The tools from step 5 are still here. No tool accepts SQL, a company, a user or a price.

## How the data is protected

- **Hyperdrive** pools the connections to Neon, with query caching off. Its cache can't see which company a transaction set, so it could answer one company with another's rows. The Worker has no database secret, so every query goes through it.
- **Roles:** the Worker connects as `app_connector`, made in migration 005 with `NOBYPASSRLS`. It can read the sales and add orders. It can't update, delete, truncate or change tables. Only scripts on my computer use the owner role.
- **Row-level security** is forced on every table with `org_id`, with the same `USING` and `WITH CHECK`. With no company set, a query sees nothing.
- **One helper, `forTenant`,** opens a transaction, sets `app.tenant_id` from the verified sign-in, runs the queries and commits. The setting ends with the transaction.
- **Retries:** the key is unique per company in the database (migration `090_order_idempotency.sql`, numbered high so the next steps' migrations still sort before it). The same key with a different order is refused, and the advisory lock makes a retry that arrives at the same time wait for the first.
- **Errors and logs:** another company's customer gets the same answer as one that doesn't exist, and logs keep only error codes.
- **Branches:** I used one Neon branch, `step-06`, as production. I didn't make a separate development branch. Tests run on a temporary Postgres in memory.

## Which check catches which bug

| Planted bug | Data matrix | Query check |
| --- | --- | --- |
| A policy whose `WITH CHECK` is `true` | Catches it: a rival can add a row for another company | |
| A query outside `forTenant` | Catches it: the company can't see its own data | |
| A query with no `org_id` in its `WHERE` | Misses it, because row-level security still hides the rows | Catches it |

The **data matrix** (`db/test/isolation.test.ts`) acts as one company against every table and tool. The **query check**, in the same file, runs the tools' queries as a role that skips row-level security and compares the answers. `npm run neon:check` reads Neon's own catalog to confirm the role and table rules.

## Run it locally

Needs Node.js 24 or later and a Neon branch. Run these inside `step-06-neon-production/`:

```bash
npm install
cp .dev.vars.example .dev.vars   # then fill in the secret and DATABASE_OWNER_URL
npm run db:migrate:local         # sign-in tables
npm run neon:migrate             # sales tables, roles and policies
npm run neon:connector           # writes .env for the Worker's connection
npm run neon:check               # confirms the safety rules
npm run dev                      # http://localhost:8787/mcp
```

After signing up, give your company the sample sales with `npm run sales:seed -- <your-email> --local`.

## Test it

```bash
npm test
npm run typecheck
```

## Reflection

- **What I learned:** Hyperdrive reuses database connections, so its query cache has to be off here, or one company could get another's cached answer.
- **What was hard, and how I got past it:** nothing was very hard this step, because I already knew row-level security. What needed the most care was checking the answers: Claude once put February's revenue in the units column, so I checked them against the database.
- **What I will learn next on my own:** how to load test the server with many users at once, to see how much Hyperdrive's connection pooling really helps.

