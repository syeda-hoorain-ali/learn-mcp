**Live MCP URL:** https://learn-mcp-step-13.syeda-hoorain-ali6.workers.dev/mcp

# Step 13 notes

## In my words

In this step, a sales report runs as a Cloudflare Workflow, because a whole year is too long for one tool call. The tool starts it and answers with the report's id. The Workflow reads the orders, saves the report, waits for an admin to approve it, then publishes it.

Each step can be repeated safely, because a failed step is retried. The approver is checked again at publishing, so someone demoted in the meantime can't approve.

## Where it runs

On the second free Cloudflare account, like steps 11 and 12. It is deployed from my computer with `npm run deploy`, not by Workers Builds.

## What this step adds

| Piece | Where | What it does |
| --- | --- | --- |
| `GenerateSalesReport` Workflow | `src/reports/workflow.ts` | Reads a year of orders, saves the report, waits for approval, publishes |
| `start_sales_report` | `src/tools/reports.ts` | Records the report, starts a run and answers with its id |
| `get_report_status` | `src/tools/reports.ts` | Status, current step, reason if it ended, and a short summary |
| `approve_report` | `src/tools/reports.ts` | Admins only. Sends the approval the run waits for |
| `reports` table | `db/migrations/011_reports.sql` | One row per run, with forced row-level security |

## The steps of a run

| Step | What it saves | Why it is safe to repeat |
| --- | --- | --- |
| `start` | The newest order's id | It reads, and writes the same progress line |
| `read page N` | Subtotals of 100 orders | It reads only up to that id, so new orders can't shift the pages |
| `save report` | The summary in Neon | One row, found by the run's id, changed only while it is running |
| `wait for approval` | The approver's id | It changes nothing |
| `publish` | The published report | The update matches only a report still waiting |

A failed step is retried 4 times with growing delays. If it still fails, the report is marked failed and names the step.

## Decisions

- **A Workflow, not a queue:** one job with ordered steps and a wait for a person.
- **Any member can start a report, only an admin can approve it,** including their own.
- **Authority is checked again at run time.** The starter must still be a member when the report is saved and published, and the approver still an admin when it is published.
- **The report lives in Neon,** because the free plan deletes a finished run's saved state after 3 days.
- **Money is added in whole cents,** so totals don't drift.
- **Approval waits 7 days,** then the report expires.

## Limits

- At most 4,000 orders in a year, to stay within the free plan.
- In the ChatGPT test, the company got two 2026 reports 8 seconds apart; the chat showed only the second. Since then, asking again for a year whose report is still being built returns that report instead of starting another, and a report whose run never started is marked failed instead of staying "running".

## Fixes carried forward from steps 6 to 10

On 2026-12-08 I brought the later fixes from steps 6 to 10 into this step:

- **Orders can be retried safely (step 6).** `create_order` needs an `idempotency_key`. A retry with the same key and order returns the order already saved, the same key with a different order is refused, and a key belongs to one company only (migration `090_order_idempotency.sql`, numbered high so this step's own migrations still sort before it). `submit_draft` keeps using the draft's id the same way.
- **One key per order form (step 9).** The form sends the same key on every save, so a double press can't record a second order.
- **Settings cache (step 7).** An update writes the new values into KV instead of deleting the copy, and a copy lasts at most 60 seconds. The tool's answer says other connections may see the old settings for up to a minute.
- **Answer checks (step 8).** The question set has 14 questions, and 7 also check that the rules given to the model hold the facts the right answer needs. The distributor's new-customer discount now says "No approval can raise this", and the `search_sales_policy` description says a narrower rule wins and a no-approval rule can't be raised.

## Tests

On 2026-12-08, after the fixes above: typecheck passes, 194 tests in the Workers runtime and 110 database tests. This step's test stand-in for Neon queues transactions, so the cross-tenant suite also sends the same `create_order` twice at once and checks that one order is saved.

On 2026-12-05: typecheck passes, 185 tests in the Workers runtime and 103 database tests. `test/tenancy/reports.test.ts` runs the real Workflow engine: it demotes and removes the approver between approval and publish, removes the starter, makes a step fail twice and then succeed, makes a step fail for good, and times out the approval.

To run just the retry test:

```
npx vitest run test/tenancy/reports.test.ts -t "retries a failed step" --maxWorkers=1
```

## Tested in Claude and ChatGPT

Both apps started a 2026 report, checked it, approved it when asked, and saw it published: 133 orders, 3,337 units, revenue 2,925,500.

- **Claude** (enterprise company) checked by itself until the numbers were ready, and said it had not approved because it wasn't asked to.
- **ChatGPT** (shared company) showed the summary and asked before approving.
- Each app was then given the other company's run id and got no report.

## Screenshots

| File | Shows |
| --- | --- |
| `claude.png` | The report started and waiting for approval |
| `claude-2.png` | The status check, the approval and the publication |
| `claude-3.png` | Published, and the other company's report not found |
| `chatgpt.png` | The report started, then awaiting approval |
| `chatgpt-2.png` | The summary while it waits |
| `chatgpt-3.png` | The approval and the publication |
| `chatgpt-4.png` | Checked again: still published |
| `chatgpt-5.png` | The other company's report not found |

## Reflection

- **Learned:** I already knew about workflows, like how Git has workflows, and had worked with them; this was my first time creating one of my own like this.
- **Hard:** Nothing was really hard.
- **Next:** I want to use it and see it in long-running flows, such as when the user closes the app.
