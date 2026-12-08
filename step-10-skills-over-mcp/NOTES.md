**Live MCP URL:** https://learn-mcp-step-10.syeda-hoorain-ali5.workers.dev/mcp

Moved to a second Cloudflare account on 2026-12-08, to stay inside the free plan's limits. The screenshots show the earlier address, `syeda-hoorain-ali.workers.dev`; the code and data are the same.

**Project defence video:** https://youtu.be/mkgvyQgU4rY

# Step 10 notes

## In my words

In this step i added 2 skill in my MCP server. A shared skill, `monthly-sales-review` for everyone, and a `company-playbook` skill for each signed-in company from its own targets, terms and sign-off steps. A company only ever gets its own playbook.

Claude loaded both skills, but ChatGPT loaded none. So I added `get_sales_review_guide`, a plain tool that returns the same text. I kept the rules that must hold on every call (confirm before saving, cite policy passages) in the tool descriptions, because an app without skills would never see them in a skill.

## What this step adds

| Piece | Where | What it does |
| --- | --- | --- |
| `monthly-sales-review` skill | `src/skills/monthly-sales-review/SKILL.md` | The shared playbook for reviewing a month with the sales tools |
| `company-playbook` skill | `src/skills/company-playbook.ts` | Built for the signed-in company from its targets, product terms and sign-off steps |
| `get_sales_review_guide` tool | `src/tools/playbook.ts` | Hands both skill texts to an app that loads no skills |
| `update_company_playbook` tool | `src/tools/playbook.ts` | Admins save those values |
| Playbook table | `db/migrations/008_company_playbook.sql` | One row per company, under row-level security |
| Skills wiring | `src/skills/index.ts` | Chooses each caller's skills |

## What the SDK does, and what we decide

- **The SDK** (`@modelcontextprotocol/server/ext/skills`) declares the extension, answers `skills/list` and `skills/get`, serves the files through `resources/read`, checks each skill's frontmatter and computes its digest.
- **We decide** which skills a caller gets, from the verified company only, and mark every answer `cacheScope: "private"`.

## Tools or skill?

- The review procedure uses four tools, so it lives in the skill.
- No procedure moved out of a tool description: the rules left there (confirm before saving, don't add up pages for totals, cite policy passages) must hold on every call, even in an app that loads no skill.

## Staying current

- The company playbook is listed even while empty, so the list of skills doesn't change when an admin first fills it in.
- The server sends `ttlMs: 0` and builds the playbook from Neon on every request. Whether an app asks again is up to the app.
- `get_sales_review_guide` is the fallback where skills aren't loaded. A tool call always reads the current values.

## Client support

The [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) on 2026-12-04 showed nothing in the Skills column for Claude (web, Desktop, Code) and "Partial" for ChatGPT, although the step page mentions Anthropic's beta announcement of 24 November.

Tested on 2026-12-04: **Claude loaded both skills**, `monthly-sales-review` and `company-playbook`, so it supports them whatever the matrix shows. The first review, run after the playbook was saved but on the earlier connection, found only the shared skill.

ChatGPT (same day, custom MCP server, after reconnecting) loaded no skills and said so when asked.

What "Partial" for ChatGPT seems to mean: on 2026-12-04, OpenAI's pages on [building skills](https://developers.openai.com/plugins/build/skills) and [packaging plugins](https://developers.openai.com/plugins/build/plugins) described skills arriving only inside a plugin package, and did not mention reading them from an MCP server. A packaged copy could not hold each company's playbook, so ChatGPT uses `get_sales_review_guide` instead.

## Do edits need a reconnect?

No. Tested on 2026-12-04 without reconnecting anything:

- In Claude, the revenue target was changed from 500,000 to 350,000. In a new chat, the first load of `company-playbook` failed with "the server has changed it since it was listed", Claude refreshed its entry, and the second load showed 350,000 (`claude-5.png`). The changing digest does this.
- Once, in an earlier new chat, Claude could not load `monthly-sales-review` ("skills/get not sent: this connection is not known to use MCP protocol version 2026-07-28 or later, or its server does not declare the skills extension"). It then called `get_sales_review_guide` and reviewed against the new target. The chat still showed "Connecting to stockroom", so timing is my guess.
- A new tool is different: ChatGPT needed **Refresh tools** in the app's settings once to get `get_sales_review_guide`. After that it called the tool, compared with its own targets and listed its sign-off steps as pending.

## Screenshots

| File | Shows |
| --- | --- |
| `claude.png` | Claude saving the company playbook (enterprise company) |
| `claude-2.png` | Both skills loaded, with the sales chart |
| `claude-3.png` | The review against the targets, with the sign-off steps |
| `claude-4.png` | Claude naming the skills it loaded |
| `claude-5.png` | The changed playbook picked up without reconnecting |
| `chatgpt.png` | ChatGPT asking before saving the playbook (shared company) |
| `chatgpt-2.png` | The playbook saved |
| `chatgpt-3.png` | The review request, with the customer chart |
| `chatgpt-4.png` | November's orders, listed to check for large ones |
| `chatgpt-5.png` | The comparison with this company's targets |
| `chatgpt-6.png` | The sign-off steps, and `get_sales_review_guide` among the tools used |

## Reflection

- **Learned:** A server can send instructions as skills, and give each company its own.
- **Hard:** ChatGPT didn't load the skills, so we added a tool that gives it the same steps.
- **Next:** Add a skill for one of my own projects.

