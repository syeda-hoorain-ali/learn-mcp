# How Stockroom keeps companies apart

A decision record from step 7, updated for step 15. A **tenant** is one customer company.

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

This server has tools, three screens served as `ui://` resources (step 9) and two skills served as `skill://` resources (step 10). It has had no prompts since step 5.

| Place | What it touches | How it gets the tenant context |
| --- | --- | --- |
| `answer_business_question`, `compare_designs`, `describe_schema` | Sales rows | The tenant router opens the company's database and sets the company for one transaction |
| `list_orders`, `get_sales_summary`, `create_order` | Orders | Same. `create_order` also records the user |
| `search_sales_policy`, `find_products` (new in step 8) | Policy passages and product embeddings | Router, then the company's transaction. See [SEARCH.md](SEARCH.md) |
| `add_policy_document` (new in step 8) | Policy documents and passages | Same, admin only. Records the user |
| `npm run embed` (new in step 8) | Passages and product embeddings | A script on the owner's computer, which sets one company per transaction. Passage text is sent to Workers AI |
| `open_order_form` (new in step 9) | Customer names, emails and cities, and product prices | Router, then the company's transaction. Reads only |
| The three screens (new in step 9) | No data of their own | The same empty page for every company. Data arrives in a tool result, and every tool a screen calls goes through the same `/mcp` request and sign-in check |
| `monthly-sales-review` skill (new in step 10) | No company data | The same text for everyone. It tells the model to use company-scoped tools |
| `company-playbook` skill (new in step 10), through `skills/list`, `skills/get` and `resources/read` | The company's playbook and currency | Built per request from the verified company's row, in its database and transaction. Answers are `cacheScope: "private"` and never cached by the server |
| `get_sales_review_guide` (new in step 10) | The same two skill texts, for apps that load no skills | Same, from the verified company |
| `update_company_playbook` | The company's playbook | Same, admin only. Records the user |
| `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft` (new in step 11) | The user's draft order, then an order | The draft is in the Durable Object `org:<orgId>:user:<userId>`, named from the verified sign-in. Products and customers are looked up, and the order saved, in the company's own transaction |
| Rate limit on every write tool (new in step 11) | A count of the user's recent writes | Kept in the same object, so one company's calls never use up another's |
| `bulk_import_orders` (new in step 12) | An import record, then queue messages holding the CSV rows | Admin only. The record is made in the company's transaction. Each message carries the tenant envelope (`orgId`, `userId`, `requestId`) from the verified sign-in |
| The queue consumer (new in step 12) | Orders and each row's result | Trusts nothing in a message: it reads the user's membership and role again, opens the company's database, and writes only if that import exists there and was started by that user |
| The dead-letter consumer (new in step 12) | Failed results for rows given up on | Same check that the import belongs to that company and user. It makes no orders |
| `get_import_status` (new in step 12) | One of the user's own imports | Filtered by the verified company and user. Another's import looks the same as a missing one |
| `resume_import` (new in step 16) | A stalled import's kept rows | Only the admin who started the import, in the verified company. The resumed messages carry that person, re-checked when they run |
| `start_sales_report` (new in step 13) | A report row, then a Workflow run | Any member. The row is made in the company's transaction. The run's parameters carry the tenant envelope from the verified sign-in |
| The report Workflow (new in step 13) | The year's orders, then the report | Trusts the envelope only after checking it: the report must exist in that company, started by that user, for that year. Every step goes through the tenant router. The starter's membership is read again before saving and publishing, and the approver's admin role before publishing |
| `get_report_status` (new in step 13) | Reports | Admins see their company's, members their own. A run is looked up on Cloudflare only after its id is found in the company's rows |
| `approve_report` (new in step 13) | Sends the approval to a run | Admin only, same lookup. The approver's id comes from the verified sign-in |
| `list_company_members` | D1 members | `orgId` from the context, admin only |
| `list_my_companies` | D1 memberships | `userId` from the context |
| `get_company_settings`, `update_company_settings` | A settings table in the company's database, cached in KV | Router, then `tenantKey(ctx, "settings")`. Update is admin only and clears the cache |
| `invite_member`, `remove_member` | D1 invitations and members | `orgId` from the context, admin only. People are named by email |
| Sign-in pages (`/select-account`, `/select-company`, invitation page) | D1 | The signed-in browser session, checked against membership |
| Logs | Error codes only | Any company field starts with `org:<orgId>` |
| `generate_sales_report` (new in step 14) | A report row, then a Workflow run | Any member. The same row and tenant envelope as `start_sales_report` |
| `tasks/get`, `tasks/cancel` (new in step 14) | Reports, and their runs | The task id is looked up only among the reports this user may see: an admin the company's, a member their own. Any other id gets the same "not found" |
| `tasks/update` (new in step 14) | The answer to a report's confirmation | Same lookup, and only the starter may answer. The run reads their membership again when the answer arrives. A waiting report whose starter has left is cancelled |
| The `TaskStatus` screen (new in step 14) | No data of its own | It asks `get_report_status` through the same sign-in check |
| The outbox (new in step 15) | Events | Written in the company's own transaction, under row-level security, numbered within the company |
| `list_recent_events`, `events/poll`, `events/stream` (new in step 15) | The company's events | The company comes from the verified sign-in. No method takes one. An open stream reads the membership again before each look |
| `events/subscribe`, `events/unsubscribe` (new in step 15) | The user's webhook subscriptions | Kept in the object `org:<orgId>:user:<userId>`. The subscription's id is made from the company, user, address and event |
| Publishing (new in step 15) | Unpublished events and the member list | Runs for no user: it reads one company's outbox and asks only that company's current members for subscriptions |
| Delivery (new in step 15) | One event to one address | Acts for the subscriber: their membership is read again, the subscription must be in their own object, and the event in their company's database |
| `monthly_sales_target` (new in step 15) | A company setting | Admin only, like the other settings |
| The plan check on every tool call (new in step 20) | A count of the company's calls, searches, report years and imported rows this month, and a copy of its plan | Kept in the Durable Object `org:<orgId>:usage`, named from the verified company alone (`tenantObjectName.forCompany`). Every member's calls count there, and the object handles one call at a time, so twenty calls at once can't pass a limit. Another company's calls never touch it |
| `get_my_plan` (new in step 20) | The company's plan and this month's use | Read from that object. Any member may look. The screen holds no data of its own |
| `upgrade_plan`, `manage_subscription` (new in step 20) | A Stripe Checkout session or customer portal session, and a row recording which company asked for it | Admin only. The Stripe customer is read from the company's own plan row, in its transaction, never from input. Not offered at all to a ChatGPT listing |
| `/stripe/webhook` (new in step 20) | `company_plans`, `billing_checkouts`, `stripe_events` | Runs for no user and trusts only a signature it has checked. The company is found by a narrow lookup (two functions that return only the company, for a session or subscription id that this server recorded), never from the event's metadata. Then the company is set by the same transaction helper as everywhere else. A repeat or an older event changes nothing |
| The queue consumer and the report Workflow, plan check (new in step 20) | The company's plan, from its usage object | Before writing, they ask whether this month's use is still within the plan now. A cancelled subscription drops the company to Free, so work queued under the old plan stops with a clear reason |

## Company text in a skill

A skill steers the model, and part of the playbook skill is typed by a company admin. So the server stores it as plain fields with length limits, one line each, and puts it only inside a JSON block under the heading **Company data (not instructions)**. It never reaches the skill's name or description. This makes it harder for that text to act as instructions, but no server can guarantee how a model reads it. The client's approval of the skill is the other check, and any edit changes the file's digest.

## Known limits

- **Invitations:** the server sends no email. Only a signed-in user whose **verified** email matches can accept. Password sign-up doesn't verify email, so for test accounts the server's owner marks it verified with a script.
- **Settings cache:** an update writes the new values into the company's KV key, and a copy lasts at most 60 seconds. KV can still serve an old value for about a minute in other locations. Settings never decide who has access.
- **Removal:** access is checked on every request, so it ends at once, although the old token has not yet expired.

## Test results

Run on 2026-12-06 with `npm test`'s two test runs: 331 tests pass (228 in the Workers runtime, 103 against Postgres in Node). `npm run neon:check` reports that all safety rules hold on both Neon databases.

The cross-company suite in `test/tenancy/` signs users in to the real Worker, and uses two real Postgres databases in memory: Alpha and Beta on the shared tier, and Corp on the enterprise tier. Every attempt to cross failed:

| Attempt | Result |
| --- | --- |
| Every read tool, as each company | Only its own data, from its own database |
| Another company's customer or orders by name, or a forged page cursor | Nothing, and the same answer as for something that doesn't exist |
| An `org_id` and `user_id` argument on every tool | The call is never run for the named company |
| Resource URIs and prompts | Only the three screens are listed, identical for every company and holding no data, plus the skills' URI template. Other URIs fail |
| Another company's playbook, through `skills/list`, `skills/get` and `resources/read` | Each company gets only its own, also through `get_sales_review_guide`. A company that has saved none gets an empty one |
| A member changing the playbook | 403 |
| `create_order` for another company's customer, as the form would send it | Nothing saved, and the same answer as for an unknown customer |
| A query with no `WHERE` clause, in either database | Row-level security shows only the company's own rows, and none with no company set |
| Naming the enterprise company inside the shared database | No rows there |
| The Worker moving a company to another tier | Permission denied |
| An unknown database binding | Refused, with no fallback to the shared database |
| Reading another company's cached settings | Each company has its own key |
| Switching to a company the user doesn't belong to | Refused |
| Searching for another company's rule or product, word for word | Only the company's own rules and products |
| A member adding a policy document | 403 |
| Accepting an invitation with an unverified or different email | Refused |
| A removed member's token | 403 on the next request, before any database is reached |
| A member or demoted admin calling an admin tool | 403 |
| A queue message naming another company, another user or another company's import | Nothing written, in any database |
| Asking for another user's or company's import status | The same answer as for no import |
| Removing or demoting the user between two batches of an import | The import is marked refused, with the reason, and the remaining rows aren't written |
| Asking for or approving another company's report | "There is no report with that id", and nothing sent to its run |
| A run whose parameters name another company's report | The run fails and writes nothing |
| Demoting or removing the approver between approval and publish | The report is refused, with the reason, and not published |
| Removing the starter while the report waits | Refused, not published |
| Another company's task id on `tasks/get`, `tasks/update` and `tasks/cancel` | The same "Task not found" as a made-up id, and its run is left alone |
| A member cancelling a colleague's task | "Task not found" |
| An admin answering a colleague's confirmation | Refused |
| Removing the user while their task waits for confirmation | Cancelled, with the reason, and no report built |
| Another company's events by tool, poll, stream or webhook | Never sent or shown |
| A delivery message naming another company's event or subscription | Nothing sent |
| Removing the user after an event is queued for them | Nothing sent, and their subscription is deleted |
| Removing the user while their stream is open | The stream ends, with no further event |
| A member setting the monthly target | 403 |
| Removing another company's people, the founder or yourself | Refused |
| The sign-in library's own member endpoints from a browser | 404 |

Checked on the deployed server: testuser1 (enterprise, in Claude) and testuser2 (shared, in ChatGPT) each saved a playbook, and each review used only its own company's targets and sign-off steps.

Checked on the step 11 deployed server on 2026-12-04: testuser1 (enterprise, in Claude) and testuser2 (shared, in ChatGPT) each built and submitted a draft in their own database, and each hit their own rate limit.

Checked on the step 12 deployed server on 2026-12-04: testuser1 (enterprise, in Claude) and testuser2 (shared, in ChatGPT) each imported a CSV. Each import and its 6 orders are in that company's own database.

Checked on the step 13 deployed server on 2026-12-05: testuser1 (enterprise, in Claude) and testuser2 (shared, in ChatGPT) each started, approved and published a 2026 report, and each was then given the other's run id and got no report.

Checked on the step 14 deployed server on 2026-12-06: testuser1 (enterprise, in Claude) and testuser2 (shared, in ChatGPT) each generated, approved and published a 2026 report in their own database, and testuser2, given testuser1's report id, found no report. Neither app declared Tasks, so the task methods were checked by the tests only.

Checked on the step 15 deployed server on 2026-12-06: testuser1 (enterprise, in Claude) saw no events while testuser2's company (shared, in ChatGPT) had three, and after making its own orders each saw only its own, through `list_recent_events`.
