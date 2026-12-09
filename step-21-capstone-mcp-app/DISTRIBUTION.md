# Distribution: listing Stockroom in Claude and ChatGPT

What it takes to list this server in Claude's connector directory and as a ChatGPT plugin, checked against each directory's own rules (read December 2026). Nothing has been submitted. The list of what's still missing is at the end.

Sources:
- Claude: [submission](https://claude.com/docs/connectors/building/submission) and [review criteria](https://claude.com/docs/connectors/building/review-criteria), plus the `build-mcp-app` skill's directory checklist.
- OpenAI: [plugin guidelines](https://developers.openai.com/apps-sdk/plugin-guidelines) and [submission](https://developers.openai.com/apps-sdk/deploy/submission).

## The two listings differ in one way: selling

| | Claude | ChatGPT |
| --- | --- | --- |
| Limits per company per month | Enforced | Enforced, the same |
| `get_my_plan` (plan, use, hints) | Plan, price, compare plans, upgrade hints | Plan name and use only: no price, no other plans, no upgrade hint |
| `upgrade_plan`, `manage_subscription` | Listed: open Stripe Checkout or the customer portal outside the chat | **Not listed at all** |
| "Monthly limit reached" message | Names the next plan and `upgrade_plan` | Says when the count resets and that an admin can change the plan on Stockroom's website |

**Why the difference.** OpenAI's guidelines (5.1, Commerce and monetization) don't let a plugin sell digital subscriptions, show subscription plans, start a subscription or promote upgrades. It may say a feature isn't on the current plan, or link to an informational plans page. Claude's review criteria have no rule against upgrade links. The one Claude rule that touches this is that it doesn't accept tools that move money: ours open Stripe's own page, and the user pays there.

**How the server knows.** The setting comes from the app that connected, not from a flag someone has to remember. Each request carries its verified OAuth client id: a Client ID Metadata Document URL, and only `claude.ai` and `chatgpt.com` are allowed (`CIMD_ALLOWED_HOSTS`). `src/billing/listing.ts` treats a `chatgpt.com` or `openai.com` client as the ChatGPT listing. `createServer` then leaves out the two billing tools, and `get_my_plan` and the limit message drop prices, plans and upgrade hints. A test registers the billing tools both ways and checks that ChatGPT gets only `get_my_plan` (`test/billing.test.ts`, "the tools a ChatGPT listing gets").

## Checklist

### Both directories

- [x] Remote server over HTTPS, Streamable HTTP at `/mcp`: `https://learn-mcp-step-21.syeda-hoorain-ali.workers.dev/mcp`.
- [x] OAuth 2.1 sign-in (Better Auth), with Client ID Metadata Documents for Claude and ChatGPT. No static tokens or API keys.
- [x] Every tool has a `title` and explicit `readOnlyHint`, `destructiveHint`, `idempotentHint` and `openWorldHint` booleans (`test/mcp.test.ts` checks the read and write split). `upgrade_plan` and `manage_subscription` are `openWorldHint: true`, because they reach Stripe.
- [x] Tool names are snake case and under 64 characters, with no catch-all tools. Descriptions say what each tool does, and don't tell the model to call other tools or promote anything.
- [x] Every tool returns a clear, recoverable error, never a bare "Internal Server Error".
- [x] Least privilege: tools take no company or user id. Row-level security and the cross-tenant suites keep companies apart (see `TENANCY.md`, `SECURITY.md`).
- [x] Screens: React, one self-contained HTML file each, no outside requests (no CSP domains), light and dark themes, phone width checked in the local preview.
- [x] Privacy policy (draft): `/privacy`. It covers what is collected, why, who processes it (Cloudflare, Neon, Stripe), retention and the user's choices.
- [x] Terms of service (draft): `/terms`.
- [x] Informational plans page: `/plans`. ChatGPT may link to this; it has no checkout.
- [ ] Screenshots (see below).
- [ ] Reviewer test account (see below).

### Claude connector directory

| Field | Value |
| --- | --- |
| Name | Stockroom |
| One-liner (≤ 200) | Ask what is low in your stockroom, draft and approve purchase orders, record deliveries, with your data kept to your company. |
| Description (≤ 2,000) | Stockroom Inventory connects Claude to a small distributor's stockroom. Ask what is low or out of stock, see a dashboard, draft purchase orders to suppliers that a manager approves, record deliveries, import a stock count from CSV, and search supplier terms with citations. Each company sees only its own data. Plans: Free, Pro and Team, with monthly limits per company; payment happens on Stripe's page. |
| Categories | Operations, Data and analytics |
| Documentation URL | This repo's step 21 README and NOTES.md (until there's a product site) |
| Privacy policy URL | `…/privacy` |
| Support contact | **Missing**: needs a real support address |
| Icon | The Stockroom logo (brown box), as on the sign-in page |
| Allowed link URIs | `https://checkout.stripe.com`, `https://billing.stripe.com`, so Stripe's pages open without an extra prompt |

- [x] Screens stay within 500 px inline height. Buttons are 32 px or taller on the desktop card; touch targets on a phone still need checking against the 44 pt guideline.
- [ ] Run every tool once in Claude yourself before submitting. The submission's "Test and launch" step asks for this, and prompt 7 covers it.
- [ ] Seven compliance acknowledgements in the portal (done at submission).

### ChatGPT plugin

| Field | Value |
| --- | --- |
| displayName (≤ 30) | Stockroom |
| shortDescription (≤ 30) | Your stockroom, in chat |
| longDescription | The Claude description without the plans sentence |
| developerName | **Missing**: the real company or developer |
| category | Business |
| websiteURL, supportURL | **Missing**: a product site and support page |
| privacyPolicyURL, termsOfServiceURL | `…/privacy`, `…/terms` |
| auth.type | `oauth` (HTTPS authorization and token URLs from `/.well-known/oauth-authorization-server`) |
| review.commerce | `false`: the ChatGPT listing sells nothing |

- [ ] Domain verification: serve OpenAI's token at `/.well-known/openai-apps-challenge`. Add it when OpenAI issues the token.
- [ ] Five positive and three negative test cases, and a demo recording. Prompt 7's walkthrough is the base for both. A good negative case: "upgrade our plan" in ChatGPT, where the right answer is that plans aren't changed there.
- [ ] Plugin ZIP with one MCP server and the fields above.

## Screenshots

Claude wants 3 to 5 PNGs, each at least 1000 px wide and cropped to the app's answer, with a separate prompt for each. To take in Claude:

1. "Show our inventory dashboard": the dashboard screen.
2. "What is low on stock?": the stock table.
3. "Start a purchase order to Karachi Paper Mills: 20 reams of A4": the draft purchase order, then the order card with Approve.
4. "What plan are we on?": the plan screen with its bars and a hint.
5. "Import this stock count" with a CSV: the import progress.

Save them in this folder, at 2x on a wide window, as `directory-1.png` to `directory-5.png`.

## Reviewer test account

- **A company made only for reviewers**, "Stockroom Review Co.", seeded with the same sample data as the test companies: suppliers, products, a stock history, one received purchase order and a supplier terms document. It has no MFA and no sign-up step, because OpenAI rejects both.
- **Two users:**
  - an **admin**, who can try `upgrade_plan` with Stripe's test card;
  - a **member**, who shows the admin-only refusals.
- **The Team plan**, set through a test-mode subscription, so a reviewer never meets a limit by accident. A second, Free company near its search limit shows the hints and the limit message.
- **Credentials never go in this repo or in the listing.** They go in OpenAI's dashboard form, and to Anthropic only by email if they ask during a Verified review.
- **The account is not removed after review.** Listings are re-checked, so the account stays as long as the listing does.

## What's still missing before a real submission

1. **A real business behind it.** Stockroom is the bootcamp's fictional client. Both directories need a real developer name, a support contact, a website and a support page.
2. **Live payments.** `src/billing/stripe.ts` refuses any key that isn't a test key, on purpose. Going live needs live-mode prices, a live webhook secret and that check changed, in a change with its own review.
3. **Legal review** of the `/privacy` and `/terms` drafts.
4. **A product domain** instead of `workers.dev`, so the listing's URLs don't change if the Worker is renamed.
5. **The screenshots, the reviewer company and its users**, as above.
6. **ChatGPT's domain token, test cases, demo video and plugin ZIP.**
7. **A live check in ChatGPT** that its client id is recognised, so the billing tools really are absent there (prompt 7).
