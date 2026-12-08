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
- Tests failed at random while Chrome and the log recorder were running. The slow ones took 5 to 7 seconds, past Vitest's 5-second limit, so the limit is now 30 seconds (`vitest.config.ts`). All 298 Workers tests and 119 database tests pass.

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
