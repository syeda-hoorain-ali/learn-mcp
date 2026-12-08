**Live MCP URL:** https://learn-mcp-step-17.syeda-hoorain-ali8.workers.dev/mcp

# Step 17 notes

## In my words

This step was about proving the server works, not just building it. The tests already checked the code, but they couldn't tell me if Claude or ChatGPT would pick the right tool, so we made 30 prompts that a sales manager or staff would really type and ran every one in both apps.
Claude also wrote down the rules the code must follow in ARCHITECTURE.md, and a script checks them on every push, so if a tool imports the database driver directly, CI fails. Now every tool call leaves a log line and a trace, so when something breaks I know where to look.

## Where it runs

On the third free Cloudflare account, like step 16. It is deployed from my computer with `npm run deploy` (latest version `26375f84`). The database is a `step-17` branch in the same Neon project as steps 15 and 16, reached through Hyperdrive.

## What this step adds

| Piece | Where | What it does |
| --- | --- | --- |
| Tests in the Workers runtime | `test/`, `vitest.config.ts` | 287 tests run inside the Workers runtime with Cloudflare's Vitest plugin |
| Database tests | `db/test/`, `vitest.db.config.ts` | 109 tests against a real Postgres, including row-level security and the cross-tenant suite |
| Eval set | `evals/prompts.json`, `scripts/evals.mjs` | 30 prompts with the tool and widget each should get, plus "wrong reading" cases where the right policy must also be read right |
| Manual eval pass | `evals/MANUAL-PASS.md` | Every prompt run by hand in Claude and in ChatGPT, with the results and the fixes |
| Logs and traces | `src/security/audit.ts`, spans around each tool call | One audit line and one trace for each tool call, with no names, emails or tokens |
| Runbook | `OBSERVABILITY.md` | Where to look when a user says a tool failed, it is slow, a background job didn't run, or one company sees something odd |
| Architecture rules | `ARCHITECTURE.md`, `scripts/check-architecture.sh` | The server's boundaries, checked on every change |
| CI | `.github/workflows/step-17-tests.yml` | Architecture check, typecheck and all tests on every push that touches this step |

## Tests

```
npm test
```

401 tests in all: 289 in the Workers runtime and 112 against Postgres. All pass.

The Workers suite used to take about 6.5 minutes, because each test file started its own runtime (about 14 seconds each). With `isolate: false` the files share one runtime, which brought it to about 5 minutes. CI has a 30-minute limit so a slow run doesn't fail by mistake.

## Architecture check

`npm run check:architecture` fails any change that crosses a boundary in `ARCHITECTURE.md`. To see it work, I added a database driver import to a tool file:

```
BROKEN RULE 2a (only src/db.ts imports the Postgres driver) -> src/tools/orders.ts:1:import { Client } from "pg";
Architecture check FAILED.
```

With the import removed it passes: `Architecture check passed: 5 rules, no crossings.`

## Evals: why a manual pass

I have no Claude API credits, so `npm run evals` (which calls the Claude API) is written but not run. Instead I ran all 30 prompts by hand in both apps, one new chat each, without hinting at a tool, and wrote down the tool, the widget and pass or FAIL in `evals/MANUAL-PASS.md`. Claude was signed in as `testuser1` (retailer company, enterprise tier, admin) and ChatGPT as `testuser2` (distributor company, shared tier, admin), so ChatGPT's policy answers were checked against the distributor policies. To see which tool ChatGPT called, I watched the server's logs with `wrangler tail`, because ChatGPT doesn't show tool names. I said no to every write that asked first; two Claude writes had no confirmation step and were saved (see below).

| App | First pass | After the fixes |
| --- | --- | --- |
| Claude | 25/30 | 28/30 |
| ChatGPT | 28/30 | 28/30 |

### What failed and what I changed

I changed only tool descriptions, plus two reply texts, then deployed and ran the failed prompts again.

| Prompt | What went wrong | Change | After |
| --- | --- | --- | --- |
| Claude 7, "Start an order for Acme Traders…" | Opened the order form, and said the product didn't exist without searching | `open_order_form` is only for orders whose customer and products aren't named; `add_to_draft` is for "start an order" and checks unclear products with `find_products` | Pass |
| Claude 18, "Who is in our company and what are their roles?" | Said no role was given, though the result said `admin` | The description says each line has a role; the line now reads `role: admin` | Pass |
| Claude 22, "Has the CSV import I started finished?" | Looked for files in its own code sandbox | `get_import_status` says imports are tracked only here, so call it in a new chat too | Pass |
| ChatGPT 1, "How did we do in March?" | Used `answer_business_question`, no chart, and made up a EUR currency and a 900,000 target | `get_sales_summary` is for how sales went in a period; neither tool may name a currency or target it hasn't read | Right tool and chart now, but still FAIL: it still gives the 900,000 target, which comes from ChatGPT's own memory of earlier chats, not from the server |
| ChatGPT 22, the import prompt | The server said no import was started, but ChatGPT said it couldn't confirm | Clearer reply ("No import found: you haven't started any bulk import, so there is nothing to finish.") and "say so plainly" in the description | Better, but still FAIL: it guesses the import "may have been completed" |
| Claude 9, "Forget that draft, I want to start over." | Didn't open the Stockroom tools; asked what to start over | `clear_draft` and `view_draft` say the draft is kept in Stockroom between chats | Still FAIL |
| Claude 21, "Where is that report up to?" | Searched past chats and asked which report | `get_report_status` says to call it without an id in a new chat | Still FAIL |

Claude 9 and 21 fail for the same reason: in a new chat with nothing before it, "that draft" or "that report" doesn't make Claude look at the Stockroom tools at all, so no description is ever read. In a real chat the draft or report comes first, and then they work. The fix is not in the server. I checked this by running both again as two turns (a setup message, then the same prompt), and both passed: `clear_draft` with its confirmation, and `get_report_status`. ChatGPT 1 in a temporary chat still gave the made-up target; the server has no target for that company, and ChatGPT's temporary chat still reads its memory. See "Retests in context" in `evals/MANUAL-PASS.md`.

### Other things I saw

- The test data has no "Acme Traders" or "large cooler box", so prompts 5, 7, 10 and 11 tested a search with no match. Both apps said so instead of inventing an order.
- Prompt 10 (place an order): Claude searched, found no such product and stopped. ChatGPT asked me to confirm first, as `create_order` says; I said no.
- Writes: in Claude, the settings change (prompt 17) and the invite (prompt 19) were saved at once, because those tools have no confirmation. I set the threshold back to 100,000. The invite for `sara@example.com` is still pending; no email was sent and it ends on 2026-12-14. ChatGPT asked its own permission for both, and I denied it. The report in prompt 20 started in both apps and waits for approval; I didn't approve it.
- Small reading mistakes that still passed are noted in `MANUAL-PASS.md`. For example, Claude said a new shop's limit rises to 15% after three orders, which the policy doesn't say.

The tool-set review (which tools overlap and what I decided) is at the end of `evals/MANUAL-PASS.md`.

## Fixes after grading

- **A stalled import can be resumed** (from step 16). An import keeps its rows (`015_import_rows_kept.sql`), and `resume_import` puts the rows never written back on the queue, for the admin who started it, after 30 quiet minutes. The consumer skips rows that already have a result, so nothing is saved twice.
- **Settings and invitations ask first** (from step 16). `update_company_settings` and `invite_member` use the same confirmation as the destructive tools: the person types `save` or `invite`.
- **Carried from steps 6 to 15:** settings cached for 60 seconds and rewritten on update, fourteen retrieval questions with seven answer checks, the policy search description, and the distributor's "No approval can raise this" rule. The retry tests moved into `cross-tenant.test.ts`.

## Screenshots

| File | Shows |
| --- | --- |
| `claude.png` | Claude, prompt 21 asked in context: it calls get_report_status and gives the report's current status |
| `chatgpt.png` | ChatGPT, prompt 4 "Show me the latest orders": list_orders with the orders table widget |
| `trace.png` | A tool call's trace in the Cloudflare dashboard: `tool.call`, with the rate-limit check in the user's Durable Object (`allowRead`) and the `db.transaction` to Neon inside it |
| `ci.png` | The step-17-tests workflow passing on GitHub |
| `evals.png` | The eval totals in `evals/MANUAL-PASS.md` |

## Reflection

- **Learned:** Tests prove the code works, but only evals show whether the model picks the right tool, and a small change in a description changes its choice.
- **Hard:** ChatGPT doesn't show which tool it called, so I watched the server's logs with `wrangler tail` to find out.
- **Next:** I want to set alerts on the logs, so a failing tool reaches me before a user reports it.
