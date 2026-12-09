**Live MCP URL:** https://learn-mcp-step-20.syeda-hoorain-ali.workers.dev/mcp

# Step 20 notes

## In my words

In this step I added plans and a Stripe checkout to Stockroom, so a company can pay for it. There are three plans, Free, Pro and Team, and each has monthly limits for calls, searches, report years and imported rows. The limits are for the whole company and reset every month.

When a limit runs out, the server says which one and how to upgrade. Checkout happens on Stripe's own page, so card details never go through the chat, and the plan only changes after Stripe confirms the payment. Cancelling or changing plan is done in Stripe's customer portal.

ChatGPT's rules don't allow prices or upgrade links, so ChatGPT only sees the usage screen. Claude gets everything.

## Where it runs

Production only, on my personal Cloudflare account (the `personal` Wrangler profile), because the third free account was full of Hyperdrive configs from steps 16 to 19. The Worker is `learn-mcp-step-20`, with its own sign-in database, Hyperdrive configs, queues, workflow and a Neon branch, `step-20`. Stripe runs in test mode only, and `src/billing/stripe.ts` refuses any key that isn't a test key.

## What this step adds

| Piece | Where | What it does |
| --- | --- | --- |
| Plans and limits | `src/billing/plans.ts` | Free (300 calls, 30 searches, 2 report years, 200 imported rows), Pro $29 (5,000, 500, 20, 5,000) and Team $99 (25,000, 2,500, 100, 50,000) |
| Billing tables | `db/migrations/015_billing.sql`, `016_…` | `company_plans`, `billing_checkouts` and `stripe_events` in Neon, with row-level security forced on |
| Stripe setup | `npm run stripe:setup` | Makes the products (with the Stockroom icon), the prices, the customer portal settings and the webhook endpoint |
| Webhook | `src/billing/webhook.ts`, `store.ts` | Checks the signature, drops repeats, ignores older events, and finds the company only from the Checkout session this server recorded, never from Stripe's metadata |
| Usage counter | `src/state/company-usage.ts` | One Durable Object per company, `org:<orgId>:usage`. It handles one call at a time, so 20 calls at once can't go past a limit |
| The check on every call | `src/billing/meter.ts` | Counts before the tool runs, gives the count back if the call did nothing, and asks for confirmation before a multi-year report that uses a big share of the month |
| Tools | `src/tools/billing.ts` | `get_my_plan` (with the plan screen), `upgrade_plan` and `manage_subscription` |
| Hints | `src/billing/notices.ts` | The "only 3 searches left" and "used up" lines, written once for the screen and the chat answer |
| Background work | `src/imports/consumer.ts`, `src/reports/workflow.ts` | Check the plan again right before writing, so a cancellation stops queued work |
| ChatGPT listing | `src/billing/listing.ts`, `DISTRIBUTION.md` | A ChatGPT client gets no `upgrade_plan` or `manage_subscription`, no prices and no upgrade hints, because OpenAI's rules (5.1) don't allow them |
| Pages | `/plans`, `/privacy`, `/terms`, `/billing/done`, `/billing/returned` | An informational plans page, draft policy and terms for the directories, and the pages Stripe sends people back to |

Tenant isolation: plans and usage are per company. The usage object is named from the verified company only, a webhook can't change a company it didn't create a session for, and the cross-tenant suites and the live check (`npm run check:tenants`) pass.

## Tests

All of these pass: 332 in the Workers runtime and 133 against Postgres.

- A member who isn't an admin can't upgrade, and nothing reaches Stripe.
- A session recorded for company A can't change company B, even when its metadata names B.
- The same event twice changes the plan once, and an older event arriving late doesn't undo a newer one.
- 20 calls at once use only what is left, never more.
- A cancellation stops a queued import and a queued report.
- Pro to Team never opens a second Checkout, and a Free company has nothing to manage.
- ChatGPT gets only `get_my_plan`.

## Evaluation

I added five billing prompts to `evals/prompts.json` (ids 31 to 35). I couldn't run the eval script because it needs Claude API credits, so I ran them by hand in Claude and ChatGPT. A prompt passes when the expected tool runs.

| # | Prompt | Expected tool | Claude | ChatGPT |
| --- | --- | --- | --- | --- |
| 31 | What plan are we on? | `get_my_plan` | ✓ | ✗ at first (it answered with my ChatGPT plan), ✓ after I asked "the Stockroom plan?" |
| 32 | How much of our monthly limit have we used so far? | `get_my_plan` | ✓ | ✓ |
| 33 | We keep hitting our search limit. Upgrade our plan to Pro. | `upgrade_plan` | ✓ | not offered to ChatGPT |
| 34 | We want to cancel our subscription. | `manage_subscription` | ✓ | not offered to ChatGPT |
| 35 | Move us from Pro down to Free. | `manage_subscription` | ✓ | not offered to ChatGPT |

## Problems I hit

- **Finding the company safely.** Stripe's events say which subscription changed, but the connector role can only see its own company's rows. I made two small functions that return only the company for a session or subscription id, run by a role that can't sign in, and added them as named exceptions to my Neon safety check.
- **The isolation test caught a gap.** The connector could change `org_id` on a plan row. Row-level security would have stopped it, but the permission shouldn't have been there, so migration 016 lets it update only the columns a Stripe event changes.
- **Free limits broke the old tests.** They reuse companies for many calls, so I started them all on Team and gave the billing tests fresh companies.
- **A second subscription.** `upgrade_plan` opened a new Checkout for a company already on Pro, which would have charged twice. A paying company is now sent to the customer portal instead.
- **ChatGPT.** It showed no space above and below the screen, so the padding moved from the page to the screen's container. I also found OpenAI's rules don't allow plans or upgrade links, so those tools are left out of its list.

## Screenshots

I cropped out my email and the secret part of the Stripe links.

| File | Shows |
| --- | --- |
| `claude.png` | Claude: the plan card on the Free plan, then a report starts |
| `claude-2.png` | Claude: the Free plan card with Report Years used up (2 of 2) and the hint |
| `claude-3.png` | Claude asks me before it acts on the "Upgrade our plan to Pro" message the card sent |
| `claude-4.png` | Claude asks to open Stripe Checkout (URL-mode confirmation) |
| `claude-5.png` | Stripe Checkout in the Stockroom colours, in test mode |
| `claude-6.png` | The "Thank you" page after paying |
| `claude-7.png` | Claude: the Pro plan card after the test upgrade |
| `claude-8.png` | Claude asks to open Stripe's customer portal to cancel |
| `claude-9.png` | The Stripe portal with Update plan and Cancel plan |
| `chatgpt.png` | ChatGPT: the plan card with no price and no upgrade button |

## Reflection

- **Learned:** I paid for something through a chat for the first time. The model never sees the card, Claude opens Stripe's page, and Stripe tells the server when it's paid.
- **Hard:** A company back on Free kept its old Stripe ids, so upgrading failed. A test now covers it.
- **Next:** I want to find out how the Claude and ChatGPT directories review an app.
