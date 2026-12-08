**Live MCP URL:** https://learn-mcp-step-12.syeda-hoorain-ali6.workers.dev/mcp

# Step 12 notes

## In my words

An admin can now import a CSV of past orders, up to 500 rows in one call. The tool doesn't save them itself. It checks the file, puts the rows in a queue in groups of 50 and answers right away with an import id. `get_import_status` shows how many were saved and how many failed, and why.

The part I want to remember is that a queue can deliver the same message twice, so each row is saved only once, in the same transaction as its order. A bad row is recorded with a reason and not retried. A database that can't be reached is retried 3 times, then the message goes to the dead-letter queue. The import checks the user's role again before each message, in case they were removed halfway.

## Where it runs

On the second free Cloudflare account, like step 11. It is deployed from my computer with `npm run deploy`, not by Workers Builds.

## What this step adds

| Piece | Where | What it does |
| --- | --- | --- |
| `bulk_import_orders` | `src/tools/imports.ts` | Admins only. Checks the header and size, records the import, queues the rows in messages of 50 and answers with an import id |
| `get_import_status` | `src/tools/imports.ts` | Rows saved, failed with reasons and not written. An admin sees any import of the company, others their own. `stalled` if rows were lost |
| Consumer | `src/imports/consumer.ts` | Checks the user's membership and role, then saves each message in one transaction |
| Dead-letter consumer | `src/imports/consumer.ts` | Marks given-up rows failed, so the import still finishes |
| Two tables | `db/migrations/010_imports.sql` | `imports` and `import_rows`, with forced row-level security |
| Two queues | `wrangler.jsonc` | `learn-mcp-step-12-order-imports` and `learn-mcp-step-12-order-imports-dlq` |

## Decisions

- **Only admins import.** One call adds up to 500 orders, with prices.
- **The price comes from the CSV**, because these are past sales. Today's catalog price would change past revenue.
- **One row is one order of one product**, numbered `IMP-<import>-<row>`.
- **No duplicates from redelivery:** `import_rows` allows one result per import and row, written in the same transaction as the order.
- **A bad row is recorded, not retried.** It would be just as wrong next time. A database that can't be reached is retried 3 times, 30 seconds apart, then the message moves to the dead-letter queue.
- **Authority is checked again before every message**, because the user may be removed or demoted after the import starts.
- **A queue, not a Workflow:** the messages are independent and may be handled in any order. A job with ordered steps and waits is step 13.

## Limits

- At most 500 rows and 50,000 characters, because the CSV passes through the model.
- Sending the same CSV twice makes two imports. The protection covers a redelivered message, not a repeated tool call.

## When clients support file uploads

`bulk_import_orders` would no longer take the CSV as text. A first call would return a short-lived pre-signed upload URL for R2, under a key such as `org:<orgId>:imports:<importId>.csv` built from the verified company. The client would send the file there directly, and a second step would read it in the background and queue the rows. The file would never pass through the model, so the size limit could be much higher. The role check and the checks in the consumer would stay.

## Fixes carried forward from steps 6 to 10

On 2026-12-08 I brought the later fixes from steps 6 to 10 into this step:

- **Orders can be retried safely (step 6).** `create_order` needs an `idempotency_key`. A retry with the same key and order returns the order already saved, the same key with a different order is refused, and a key belongs to one company only (migration `090_order_idempotency.sql`, numbered high so this step's own migrations still sort before it). `submit_draft` keeps using the draft's id the same way.
- **One key per order form (step 9).** The form sends the same key on every save, so a double press can't record a second order.
- **Settings cache (step 7).** An update writes the new values into KV instead of deleting the copy, and a copy lasts at most 60 seconds. The tool's answer says other connections may see the old settings for up to a minute.
- **Answer checks (step 8).** The question set has 14 questions, and 7 also check that the rules given to the model hold the facts the right answer needs. The distributor's new-customer discount now says "No approval can raise this", and the `search_sales_policy` description says a narrower rule wins and a no-approval rule can't be raised.

## Tests

On 2026-12-08, after the fixes above: typecheck passes, 173 tests in the Workers runtime and 104 database tests. The "two calls at once" test is left out: this step's test database shares one connection, so it can't run two transactions side by side.

On 2026-12-04: typecheck passes, 170 tests in the Workers runtime and 97 database tests. `test/tenancy/imports.test.ts` removes and demotes a user between two batches. In tests the queue is stood in for, and the consumer is called with the messages.

## Tested in Claude and ChatGPT

Both apps imported an `orders.csv` with 8 rows, 3 of them bad, and followed it with `get_import_status`.

- **Claude** sent 7 rows: it changed `31/03/2025` to `2025-03-31` and left out the zero-quantity row without asking first, then said so. Result: 6 saved, 1 failed (unknown customer).
- **ChatGPT** asked about the zero-quantity row first. Told to import the complete file, it sent 8 rows, with the date converted. Result: 6 saved, 2 failed (unknown customer, zero quantity).
- The server checks what it receives. It can't see what an app changed before sending.
- After this test, the tool's description was changed to ask apps to send rows as given and to ask before changing or dropping one. It guides the model but can't force it. The screenshots show the behaviour before that change.

## Screenshots

| File | Shows |
| --- | --- |
| `claude.png` | The import started, checked twice and reported, with the failed row (enterprise company) |
| `chatgpt.png` | The question before importing, then the start of the result (shared company) |
| `chatgpt-2.png` | 6 saved, 2 failed, with each reason and the import id |

## Reflection

- **Learned:** I already knew queues and had used them; this was my first time using them in Cloudflare.
- **Hard:** Nothing was really hard. One thing I noticed was that Claude changed my CSV before sending it; comparing the rows sent in both apps made it clear.
- **Next:** I want to learn more about dead-letter queues.
