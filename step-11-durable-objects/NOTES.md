**Live MCP URL:** https://learn-mcp-step-11.syeda-hoorain-ali6.workers.dev/mcp

# Step 11 notes

## In my words

In this step i added option to draft orders, now claude can build an order over many messages, and user can submit it when it looks right. Until then the draft waits in a Durable Object that belongs to that one user and company.
The same object counts how many times a user changes something. It also have a rate limit of 20 request per minute.
The orders themselves are still in Neon. The Durable Object only keeps the draft and the count. If user submit the same draft twice, it get the same order back, not two.

## Where it runs

Steps 11 on are on a second free Cloudflare account, because the first one had used 9 of its 10 Hyperdrive configs. Earlier steps stay live there. This step is deployed from my computer with `npm run deploy`, not by Workers Builds.

## What this step adds

| Piece | Where | What it does |
| --- | --- | --- |
| `UserState` Durable Object | `src/state/user-state.ts` | One per user in each company: a draft order, a count of recent writes and an alarm |
| Rate limit | `src/state/limit-writes.ts` | 20 writes a minute for each user, on every tool not marked read-only |
| `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft` | `src/tools/drafts.ts` | Build an order over several messages and save it |
| One order per draft | `db/migrations/009_order_drafts.sql` | The order keeps its draft's id, which is unique in the company |

## Decisions

- **The name is `org:<orgId>:user:<userId>`**, made by `tenantObjectName` from the verified sign-in in `src/server.ts`. No tool takes a user or company.
- **The `/mcp` handler stays stateless.** The object holds application state, not an MCP session, unlike the old `McpAgent` pattern of one object per session.
- **The limit is added where tools are registered**, so a later write tool can't be forgotten. A test lists every write tool and calls it over the limit.
- **A refused call isn't counted**, so waiting the stated time always works.
- **A draft is locked while it is submitted.** If the answer is lost, submitting again returns the same order.
- **Durable Objects hold only drafts and counts.** Orders stay in Neon.

## Alarm and idle objects

Each change sets an alarm 24 hours ahead. When it fires on an untouched draft, the object deletes its storage. With no requests and no alarm due, an object isn't running at all; its storage waits.

## Fixes carried forward from steps 6 to 10

On 2026-12-08 I brought the later fixes from steps 6 to 10 into this step:

- **Orders can be retried safely (step 6).** `create_order` needs an `idempotency_key`. A retry with the same key and order returns the order already saved, the same key with a different order is refused, and a key belongs to one company only (migration `090_order_idempotency.sql`, numbered high so this step's own migrations still sort before it). `submit_draft` keeps using the draft's id the same way.
- **One key per order form (step 9).** The form sends the same key on every save, so a double press can't record a second order.
- **Settings cache (step 7).** An update writes the new values into KV instead of deleting the copy, and a copy lasts at most 60 seconds. The tool's answer says other connections may see the old settings for up to a minute.
- **Answer checks (step 8).** The question set has 14 questions, and 7 also check that the rules given to the model hold the facts the right answer needs. The distributor's new-customer discount now says "No approval can raise this", and the `search_sales_policy` description says a narrower rule wins and a no-approval rule can't be raised.

## Tests

On 2026-12-08, after the fixes above: typecheck passes, 159 tests in the Workers runtime and 87 database tests. The "two calls at once" test is left out: this step's test database shares one connection, so it can't run two transactions side by side.

On 2026-12-04: typecheck passes, 156 tests in the Workers runtime and 83 database tests. `test/user-state.test.ts` sends 50 calls at the same moment and exactly 20 pass.

## Tested in Claude and ChatGPT

- Both apps built a draft over several messages and submitted it as SO-1146, total 14,670, each in its own company's database. ChatGPT asked for confirmation before submitting.
- Claude hit the limit: "Rate limit reached ... Wait 21 seconds", the wait counted down and a later call succeeded (`claude-3.png`).
- ChatGPT's first attempt, 30 calls in one reply, stopped at ChatGPT's own cap ("Code Mode exceeded the maximum number of tool calls") before any Stockroom refusal. Split into two messages of 15, the 6th call of the second batch, the 21st in all, was refused (`chatgpt-4.png`).

## Screenshots

| File | Shows |
| --- | --- |
| `claude.png` | A draft started and added to over two messages (enterprise company) |
| `claude-2.png` | The quantity changed and the draft saved as an order |
| `claude-3.png` | The rate-limit refusal and its wait time |
| `chatgpt.png` | A draft started (shared company) |
| `chatgpt-2.png` | A second product added and a quantity changed |
| `chatgpt-3.png` | Confirmation, then the saved order |
| `chatgpt-4.png` | The 21st call in a minute refused |

## Reflection

- **Learned:** I learned about Durable Objects and how they keep per-user state.
- **Hard:** Knowing when to use a Durable Object instead of the database; comparing their jobs helped.
- **Next:** I'm going to learn Durable Objects in more depth.
