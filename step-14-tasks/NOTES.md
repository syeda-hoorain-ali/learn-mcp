**Live MCP URL:** https://learn-mcp-step-14.syeda-hoorain-ali6.workers.dev/mcp

# Step 14 notes

## In my words

In this step, `generate_sales_report` returns an MCP task, and the Workflow from step 13 still does the work behind it. A report over several years asks the user to confirm first.

Claude didn't supports Tasks when I tested, so I kept `start_sales_report` and `get_report_status` for every app. The task methods are checked by tests only.

## Where it runs

On the second free Cloudflare account, like steps 11 to 13. It is deployed from my computer with `npm run deploy`, not by Workers Builds.

**Its database is a new Neon project, not a branch of step 13.** The first project had reached the free plan's branch limit. Nothing needed copying: the migration files built both databases (`neondb` and `enterprise`) from empty, and the test users and sample sales are new.

## What this step adds

| Piece | Where | What it does |
| --- | --- | --- |
| `generate_sales_report` | `src/tools/reports.ts` | A report over 1 to 5 years. Returns a task in apps with Tasks, an ordinary result in others |
| `tasks/get`, `tasks/update`, `tasks/cancel` | `src/tasks/register.ts` | Status and result, the confirmation answer, and cancelling |
| Report rules shared by tools and tasks | `src/reports/service.ts` | Who may see, cancel or confirm a report |
| Confirmation wait | `src/reports/workflow.ts` | A report over more than one year waits for its starter, for up to 1 day |
| `TaskStatus` screen | `widgets/src/report-status.tsx` | Progress, then the report. It refreshes through `get_report_status`, so it also works without Tasks |
| End year and new statuses | `db/migrations/012_report_tasks.sql` | `to_year`, `awaiting_confirmation`, `cancelled` |

`start_sales_report`, `get_report_status` and `approve_report` still work as in step 13.

## How a report looks as a task

The task id is the report id, which is also the Workflow run id. Nothing is kept in the Worker's memory.

| Report | Task status |
| --- | --- |
| Over several years, not yet confirmed | `input_required`, with a form stating the years and the number of orders |
| Building, or waiting for an admin's approval | `working`, with a progress message |
| Published | `completed`, with the report |
| Failed, refused or expired | `failed`, with the reason |
| Cancelled or declined | `cancelled` |

## Decisions

- **A report over several years is refused in an app that can't ask the user.** Otherwise the model could confirm it for them.
- **Only the starter can confirm.** The starter or an admin can cancel.
- **Cancelling closes the report first, then terminates the run,** so nothing can be published afterwards.
- **A user removed while their report waits:** it is cancelled with a reason, either when their answer arrives or when an admin next looks.
- **Admin approval is separate from the confirmation,** and stays as in step 13.

## Client support, as seen on 2026-12-06

The [support matrix](https://modelcontextprotocol.io/extensions/client-matrix) marked Tasks for Claude on the web and Claude Code, and not for ChatGPT.

I logged what Claude told the server it supports, then removed the log. On the claude.ai website I asked for the 2025 report and then for one report over 2025 to 2026. Both times the app identified itself to the server as `claude-code` 2.1.338, on protocol `2026-07-28`, and declared:

| Capability | Declared |
| --- | --- |
| Elicitation (forms and links) | Yes |
| MCP Apps screens | Yes |
| Tasks (`io.modelcontextprotocol/tasks`) | **No** |

So in my tests no app followed a report as a task, and the confirmation form never appeared. Claude and ChatGPT both used the ordinary tools and the status screen. The task methods, the form and cancelling are checked by automated tests only.

## Why there are two ways to start a report

`generate_sales_report` and `start_sales_report` start the same report, so they overlap on purpose. `start_sales_report` is the fallback for apps without MCP Tasks, which is every app I tested. `generate_sales_report` answers with a task in apps that support them, and can cover several years only after the user confirms. Both call the same `reports.start`, and both say so in their descriptions, so a model picks one by what the app supports and never calls both.

## Fixes carried forward from steps 6 to 10

On 2026-12-08 I brought the later fixes from steps 6 to 10 into this step:

- **Orders can be retried safely (step 6).** `create_order` needs an `idempotency_key`. A retry with the same key and order returns the order already saved, the same key with a different order is refused, and a key belongs to one company only (migration `090_order_idempotency.sql`, numbered high so this step's own migrations still sort before it). `submit_draft` keeps using the draft's id the same way.
- **One key per order form (step 9).** The form sends the same key on every save, so a double press can't record a second order.
- **Settings cache (step 7).** An update writes the new values into KV instead of deleting the copy, and a copy lasts at most 60 seconds. The tool's answer says other connections may see the old settings for up to a minute.
- **Answer checks (step 8).** The question set has 14 questions, and 7 also check that the rules given to the model hold the facts the right answer needs. The distributor's new-customer discount now says "No approval can raise this", and the `search_sales_policy` description says a narrower rule wins and a no-approval rule can't be raised.

## Tests

On 2026-12-08, after the fixes above: typecheck passes, 212 tests in the Workers runtime and 110 database tests. The cross-tenant suite also sends the same `create_order` twice at once and checks that one order is saved.

`test/tenancy/tasks.test.ts` acts as an app with Tasks and runs the real Workflow engine: the task lifecycle, confirming, declining, a confirmation that times out, cancelling (the run is terminated and nothing is published), another company's task id on all three task methods, and removing the user while the task waits.

To run just those:

```
npx vitest run test/tenancy/tasks.test.ts --maxWorkers=1
```

While building this I fixed a fault in the test stand-in for Neon (`test/support/neon.ts`): two waiting transactions could both start at once and overwrite each other's company setting. The server's own database code was not at fault.

## Tested in Claude and ChatGPT

Each app generated a 2026 report, approved it when asked and saw it published: 133 orders, 3,337 units, revenue 2,925,500.

- **Claude** (enterprise company) checked by itself until the numbers were ready, and did not approve until asked.
- **ChatGPT** (shared company) needed "Approve that report" twice, because it checked before publishing had finished.
- Both refused one report over 2025 to 2026 and offered one per year.
- ChatGPT, given Claude's report id, found no report.

## Screenshots

| File | Shows |
| --- | --- |
| `claude.png` | The status screen with the published 2026 report |
| `claude-2.png` | The rest of the report on that screen |
| `claude-3.png` | Waiting for approval, then approved and published |
| `claude-4.png` | The report over two years refused |
| `chatgpt.png` | The status screen with the published 2026 report |
| `chatgpt-2.png` | The rest of the report on that screen |
| `chatgpt-3.png` | The report started, and the approval sent |
| `chatgpt-4.png` | Published |
| `chatgpt-5.png` | The report over two years refused |
| `chatgpt-6.png` | The other company's report not found |

The screens in `claude.png` and `chatgpt.png` say "Published" above text that was written earlier, because the screen refreshes itself after approval.

## Limits

- At most 4,000 orders in one report, to stay within the free plan.
- Asking again for the same years while that report is still being built returns it instead of starting another. Once it waits for approval, asking again starts a new one.
- The status screen stops refreshing by itself after 120 checks. **Check now** still works.

## Reflection

- **Learned:** I learned that MCP Tasks is a standard way to follow long work, and the Workflow behind it still does the real job.
- **Hard:** Claude didn't declare Tasks when I tested, even though it was marked as supported. We logged what it sent to find out, and recorded that.
- **Next:** I want to try Tasks again when an app declares it, and see the confirmation form appear for real.
