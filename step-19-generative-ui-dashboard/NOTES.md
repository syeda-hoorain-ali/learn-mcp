**Live MCP URL:** https://learn-mcp-step-19.syeda-hoorain-ali8.workers.dev/mcp

# Step 19 notes

## In my words

In this step I made a sales dashboard for the server. The idea is that you don't open it from a menu, you just ask something like "how did we do last quarter?" and the dashboard shows up in the chat. If you ask what sales will look like next quarter, you get a forecast chart instead. So the screen changes depending on what you ask. 
I also made some small parts like the KPI cards and the line and column charts, and used them in all the screens so they look the same. Then I tested 20 questions in Claude and ChatGPT to see if the right screen opened. 
At first Claude kept using the old summary tool and didn't open the dashboard at all, even though my code was working. The problem was the tool descriptions, because that's the only thing the model reads when it picks a tool. After I changed them it worked much better, and I got 17 out of 20 in both apps.

## Where it runs

Production only, on the third free Cloudflare account like steps 16 to 18, with no custom domain. Step 18 already proved staging and the CI/CD pipeline, so this step keeps one environment: no staging Worker, no second set of Hyperdrive configs, and no workflow. `wrangler.jsonc` has the local settings and `env.production`, and every script works on production (`scripts/lib/stage.mjs`).

| | Local | Production |
| --- | --- | --- |
| Worker | `learn-mcp-step-19-dev` (not deployed) | `learn-mcp-step-19` |
| Sign-in database (D1) | local | `learn-mcp-step-19-auth` |
| Neon branch, through Hyperdrive | `step-19` | `step-19` (shared `neondb` and the dedicated `enterprise` database) |
| Queues, Workflow, settings store | local | `learn-mcp-step-19-…` |
| Secrets | `.dev.vars` | set with `wrangler secret put --env production` |

## What this step adds

The design is in `DASHBOARD.md`: ten intents, each mapped to its tools, skill, screen and data.

| Piece | Where | What it does |
| --- | --- | --- |
| Dashboard tool | `show_sales_dashboard` (`src/tools/dashboard.ts`, `src/sales/dashboard.ts`) | How a period went: revenue, orders, units and average order, each against the period before, progress to the playbook's monthly targets, revenue by month, and the top five products and customers. A named period or two dates |
| Forecast tool | `get_sales_forecast` | Revenue and orders for the next 1 to 6 months from a straight-line trend through the last 12 finished months, with a likely range. Always called an estimate, and refused with a reason below 6 months of history |
| Widget library | `widgets/src/blocks/` | KPI cards (change on the period before, target meter, sparkline), a line or column time chart, horizontal bars, a sortable table, progress stages |
| New screens | `widgets/src/` | Dashboard, forecast, draft order, import status (it checks again by itself while the import runs) |
| Screens for old tools | `view_draft`, `get_import_status` | Now open the draft and import screens |
| Large orders | `list_orders` | Sends the company's large-sale amount, and the table marks those orders |
| Skill | `monthly-sales-review` 1.2.0 | Starts with one dashboard call instead of three separate summaries |
| Evaluation | `evals/dashboard.json`, `evals/DASHBOARD-PASS.md` | 20 realistic prompts with the expected tool and screen, run in both apps |

Two decisions are in `DASHBOARD.md`: targets come from the company playbook, and quarters and years follow the company's financial year (a July start, so quarters match calendar quarters but "this year" runs July to June). A period still running, like "this quarter", runs to today and is compared with the same days of the period before.

Tenant isolation: the two new tools are in the cross-tenant suite for all three test companies, on the shared and the dedicated database. Each sees only its own sales, and the live check (`npm run check:tenants`) passes after every deploy.

## Evaluation

The 20 prompts were run on 2026-12-08 in claude.ai (Haiku 5.5, as `testuser2`) and ChatGPT (as `testuser1`), so both database tiers were used. A prompt passes when the expected tool runs and its screen appears. The full sheet, with a reason for every failure, is `evals/DASHBOARD-PASS.md`.

| | Claude | ChatGPT |
| --- | --- | --- |
| Result | 17/20 | 17/20 |
| Failed | 3, 18, 20 | 5, 9, 18 |

The first run found that Claude answered "how did we do last quarter?" with the old summary tool and never opened the dashboard, because the old tools still described themselves as the way to see how a period went. I changed four tool descriptions so that each one says what it is for and which tool to use instead. After that, Claude's prompts 1, 4 and 5 and ChatGPT's prompt 10 moved to the right screen.

The failures left, and why I left them:

- **3 (Claude):** "how the year is going" doesn't mention sales, so Claude answered about my own year from its memory and called no tool. ChatGPT opened the dashboard.
- **5, 20 and 9:** the model chose another sales tool (or ChatGPT drew its own table). The numbers were right, only the screen was different.
- **18 (both):** both read the answer off the monthly chart. I think that is a fair answer, and my expected tool may be the thing that is wrong.

## Problems I hit

- The live check showed "this financial year" compared July to today with the whole previous year, so it said "down 27%". A period still running is now compared with the same days of the period before.
- The sample data only starts in December 2025, so this year's dashboard says revenue is up more than 1,000%: last year's comparison has one week of sales. It is right for the data.
- The first charts were all horizontal bars. They now use a line for a trend, columns for amounts per month, bars for rankings, and a sparkline inside a KPI card.
- Long amounts wrapped in the KPI cards, so headline figures are rounded to whole rupees, and the forecast's likely range is rounded too.
- Tests failed at random while Chrome and the log recorder were running. The slow ones took 5 to 7 seconds, past Vitest's 5-second limit, so the limit is now 30 seconds (`vitest.config.ts`). All 300 Workers tests and 123 database tests pass.
- The forecast said it started "from next month", but it started the month after the last finished month with sales. On 8 December that was December, which isn't finished, so "next quarter" gave December to February and left out this month's sales. ChatGPT's text then said January to March while its screen showed December to March (`chatgpt-4.png`). It now always starts next month, places each month on the trend by how far it is from the last fitted month, and shows this month apart: its sales so far beside the trend's estimate for the whole month (`db/test/dashboard.test.ts`).

## Where generative UI helped, and where a fixed screen would have been better

I ran the same 20 questions by hand in Claude and in ChatGPT, and each app got 17 right. That result is what I base this section on. I could not run the automated `evals:dashboard` check, because I have no Claude API credits, so every number here comes from my own manual run.

**Where generative UI helped me**

- I never had to build a menu. I just asked "how did we do last quarter?" and the dashboard opened, or "what will next quarter look like?" and the forecast opened. A new user doesn't have to learn where anything is.
- I built the cards and charts once, and the model reuses them for many different questions by choosing the period and the tool. I did not have to make one screen per question.
- One server gave the same screens in Claude and in ChatGPT, so I didn't build things twice.

**Where a fixed screen would have been better**

- When the question doesn't say what it is about. "How is the year going?" made Claude answer from its own memory and open nothing. A dashboard button always opens the dashboard.
- When someone checks the same numbers every week. The model sometimes picked a different sales tool for the same kind of question (prompts 5, 9 and 20), so the screen changed even though the numbers were right. A person who looks at the figures every Monday wants the same page each time.
- When the model describes the screen in words. With the forecast, ChatGPT wrote one date range while my screen showed another. I fixed my tool, but a model can still describe a result wrongly, and a fixed page has no such problem.
- It took work to get the right screen. I had to rewrite four tool descriptions so the model knew which tool to use instead.

**My conclusion:** generative UI is good for questions people ask in their own words, and a fixed screen is better for routine checking, where the same page every time matters more than flexibility. A real product could use both: a fixed dashboard page, plus the model for everything else.

## Fixes after grading

- **A stalled import can be resumed** (from step 16). An import keeps its rows (`015_import_rows_kept.sql`), and `resume_import` puts the rows never written back on the queue, for the admin who started it, after 30 quiet minutes. The consumer skips rows that already have a result, so nothing is saved twice.
- **Settings and invitations ask first** (from step 16). `update_company_settings` and `invite_member` use the same confirmation as the destructive tools: the person types `save` or `invite`.
- **Carried from step 18's manual test run:** `create_order` is confirmed by the server (the order form saves through a hidden `save_order_form`), `find_products` without a query lists the catalogue, `compare_designs` says it is for why the old spreadsheet was wrong, and the retailer discount rule says "No approval can raise this". I did not rerun the 20 dashboard prompts after this, so the 17 of 20 above were measured before it.
- **Carried from steps 6 to 15:** settings cached for 60 seconds and rewritten on update, fourteen retrieval questions with seven answer checks, the policy search description, and the distributor's "No approval can raise this" rule. The retry tests moved into `cross-tenant.test.ts`.

## Screenshots

| File | Shows |
| --- | --- |
| `claude.png`, `claude-2.png` | Claude: "How did we do last quarter?" opens the sales dashboard |
| `claude-3.png` | Claude: "What will sales look like next quarter?" opens the forecast |
| `chatgpt.png`, `chatgpt-2.png`, `chatgpt-3.png` | ChatGPT: the same question opens the same dashboard |
| `chatgpt-4.png` | ChatGPT: the forecast |

## Reflection

- **Learned:** The model picks a tool only from its description, so a tool description is really a prompt. When Claude kept choosing the old summary tool, rewriting four descriptions fixed it without changing any code.
- **Hard:** Getting the model to choose the dashboard. The first run showed Claude skipping it, and I found out why by reading the server log of which tools each chat called, then fixing the descriptions and running the prompts again.
- **Next:** Why ChatGPT sometimes draws its own chart under my screen, and whether a tool's reply can stop it.
