# Step 16: security notes

This is the threat model for the Stockroom sales server. It was written first, from reading the step 15 code, and then each risk was fixed or proved. Each risk below says what protected us before, what step 16 changed, and the test that proves it. Run the tests with `npm test`.

Status words: **Fixed** means step 16 added a control and a test. **Proved** means the control was already there and step 16 added the test. **Held** means an earlier step's test already covers it. **Accepted** means a known limit, written down.

## What we protect (assets)

| Asset | Where it lives | Why it matters |
| --- | --- | --- |
| A company's orders, customers, prices, policies and playbook | Neon (shared tables with forced row-level security, or a dedicated database) | Business data of one customer must never reach another |
| Who belongs to which company, and their role | D1 (`member`) | The role decides who may change things |
| Sign-in sessions and OAuth tokens | D1, signed with `BETTER_AUTH_SECRET` | A stolen or forged token is a stolen identity |
| Each user's draft order and webhook subscriptions (with their signing secrets) | One Durable Object per user and company | A subscription secret lets someone forge events to a subscriber |
| Secrets | Wrangler secret `BETTER_AUTH_SECRET`; Hyperdrive configs (connector password); `.dev.vars` and `.env` on my computer | Leaking one gives access to everything it guards |
| The company's money-related actions | Orders, imports, reports, settings | A wrong or injected write costs the customer real money |
| Our own running costs | Workers AI, Neon, queues | Abuse by one caller must not run up the bill for everyone |

## Who might attack (attackers)

| Attacker | Starts with | Wants |
| --- | --- | --- |
| A member of company A | A valid token for A | B's data, or admin powers they lack |
| A person removed or demoted from a company | An old token, or a job they started | To keep acting after losing access |
| An outsider who can write text the company stores | A customer or product name in an import, a customer's name on an order | To make the model act on their text (prompt injection) |
| A malicious or careless connected app | A valid sign-in | Tokens meant for another server, or a client that lies about who it is |
| A webhook subscriber | The subscribe method | To make our server call internal addresses, or to see events they shouldn't |
| Someone on the internet with no account | Only the public URL | To guess their way in, or to run up costs |

## Entry points

1. `/mcp`: every tool, resource, skill and Events method, behind `requireMcpAuth`.
2. `/api/auth/*`, `/.well-known/*`, `/sign-in` and the other pages: sign-in, OAuth, client registration, invitations.
3. The queues: order imports and event delivery (messages we wrote ourselves, but a forged one must not work).
4. The Workflow (sales report) and the Durable Object alarm.
5. Our own outgoing calls: client metadata documents (CIMD), webhook deliveries, Workers AI, Neon.
6. The widgets, which can call our tools from inside the chat.
7. `/stripe/webhook` (step 20): Stripe's events, which anyone on the internet can also try to send.

## The risks, ranked

| # | Risk | Before step 16 | Fix in step 16 | Proof (test file) | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | **A tool acts on injected text.** A customer or product name, or text in an event, tells the model to remove a member or replace the playbook | A model that believed it could call any tool its user's role allowed, with no second question | Every destructive tool asks the person first (risk 2). Every successful tool result ends with a line saying the values are data, never instructions (`src/security/untrusted.ts`) | `injection.test.ts`: a customer name carrying instructions reaches the model as data with the line, and when the model obeys it every destructive tool waits and nothing is written. A plain member is refused with 403 | Fixed |
| 2 | **A destructive tool runs on one call.** `remove_member`, `update_company_playbook`, `add_policy_document` (replaces a document), `clear_draft` and `bulk_import_orders` | Only the sales report asked the user | The first call answers `input_required` with a form and a `requestState` sealed by HMAC (`src/security/confirm.ts`). The seal is bound to the method, company, user and app, and holds the tool, a digest of its arguments and a random id, with a 5 minute expiry. The id is spent in the user's own Durable Object when the answer is accepted, so a confirmation works once. The person types a word. An app with no forms gets a two-call fallback: a summary and a sealed token, then the token and the typed word | `confirmation.test.ts`: asks first; decline and wrong word do nothing; a swapped argument, another tool, a changed or garbage state, an expired state, a replay by another admin of the same company, a replay from another company, and the same answer played twice are all refused; the fallback refuses a made-up, changed, swapped or another person's token | Fixed |
| 3 | **A bad token is accepted:** another audience or issuer, expired, altered, unsigned, or naming no company | `requireMcpAuth` was given this server's address as the resource. Not tested | Tested every case at `/mcp`. A token must also carry the client it was issued to (`azp`) | `tokens.test.ts`: none, garbage, altered claims, another key, `alg: none`, another audience, another issuer and an expired token get 401; a token with no company, or for a company the user isn't in, gets 403. A control shows a correctly signed token is accepted, so the refusals aren't for another reason | Proved |
| 4 | **A tool is allowed more than the user meant.** Any connected app got everything the role allows | Only the role | Two scopes: `sales:read` for read-only tools and `sales:write` for the rest (`src/auth/scopes.ts`), checked by the SDK before the tool runs. An app that names none, like Claude and ChatGPT today, gets both, so nobody signs in again. The Events methods check the same scopes. Admin is never a scope: it comes from the role in the database on every call | `tokens.test.ts`: a read-only token reads and gets 403 on every tool that changes something, with a challenge naming `sales:write`; a write-only token can't read; Events subscribe needs `sales:write` | Fixed |
| 5 | **No record of who did what** | Request logs only | One JSON line for every tool call: time, company, user, role, tool, result word and duration. No arguments, results, names, emails or tokens (`src/security/audit.ts`) | `limits-audit.test.ts`: the line has exactly those fields; an email, a token and an argument never appear; a refusal and a waiting confirmation are recorded | Fixed |
| 6 | **One caller runs up costs or floods the server** | Writes limited to 20 a minute. Reads unlimited | Reads 120 a minute for each user, searches by meaning 20 a minute (each calls Workers AI), counted apart from writes (`src/state/limit-writes.ts`) | `limits-audit.test.ts`: a flood gets a clear limit with a wait time, and a second user is unaffected | Fixed |
| 7 | **Secrets leak** through logs, errors, results or git | Secrets were Wrangler secrets or git-ignored files | A new secret, `REQUEST_STATE_SECRET`, is set the same way. Rotation is written below | `secrets.test.ts`: no logging line in `src/` names a token, secret, password, key or connection string, and no result, error, page or log contains a secret, a token or a connection string | Proved |
| 8 | **A removed or demoted user's job keeps going** | Imports, reports, tasks and event deliveries read the membership and role again before each consequential step | None needed | `imports.test.ts` (removed and demoted), `reports.test.ts` (demoted and removed), `tasks.test.ts` (removed before the answer), `events.test.ts` (removed, also with a push connection open) | Held |
| 9 | **Input too big or the wrong shape** | Strict schemas on most tools, but 18 inputs had no limit | Every string has a `maxLength`, every number a range, every list a `maxItems`, and every tool refuses extra keys | `input-limits.test.ts` reads every tool's schema as a client sees it, so a new tool can't skip the rule. It also sends oversized and malformed input and expects a clear refusal | Fixed |
| 10 | **Our server is made to call somewhere it shouldn't** (SSRF) | Client metadata only from named hosts, no redirects. Webhook addresses must be public https, checked by DNS before each call, no redirects, 10 second limit | None | `events.test.ts` | Held, with a limit below |
| 11 | **One company reads another's data** | The company comes only from the verified token. Row-level security is forced. Names and keys start with the company. Cached results are private | None | `cross-tenant.test.ts`, `events.test.ts`, `names.test.ts`, and the database isolation test | Held |
| 12 | **A screen runs injected page code** | Screens are React, which writes values as text | A test keeps it that way | `widgets-text.test.ts`: no screen uses `innerHTML`, `dangerouslySetInnerHTML`, `eval` or `javascript:` | Proved |
| 13 | **A skill or policy carries instructions that aren't the user's.** The playbook is served to every member | Only admins can change it. Served privately | Changing it now needs a confirmation (risk 2) | `confirmation.test.ts` | Accepted: admins are trusted to write guidance |
| 14 | **Webhook signing secrets** are kept in the subscriber's Durable Object | Never returned | None. The server has to keep the secret to sign each delivery | `events.test.ts`: the secret isn't in the reply or in any log, even when the address fails | Accepted |
| 15 | **Accounts created in bulk.** Anyone can sign up, with no email check | Better Auth's default allows three sign-ups every ten seconds from one address, which adds up to thousands a day | Ten sign-ups an hour from one address, kept in D1 so every copy of the Worker counts the same (`src/auth/options.ts`) | `signup-limit.test.ts`: the eleventh account from one address gets 429, another address is unaffected | Fixed. A real fix for bots needs email verification, which is a limit below |
| 16 | **A retried call saves a second order.** A lost answer makes the model call `create_order` again | Calling twice saved two orders | `create_order` requires an `idempotency_key`. The database allows one order per company and key, and a hash of the order stops a key being reused for another order (`014_order_idempotency.sql`). The order form sends one key for each form | `db/test/orders.test.ts` (same key returns the saved order, two keys save two, a different order under a used key is refused) and `test/tenancy/cross-tenant.test.ts` (no key is refused, two copies at once make one order; a key is per company) | Fixed: a call with no key is refused |
| 17 | **A report or import is left "running" for ever, or started twice** | A report whose run was never created stayed running, and repeating the start made duplicates. An import that lost its rows stayed running. An admin couldn't see another admin's import | `look()` closes a report whose run doesn't exist (after a minute's grace). Starting a report for years this user already has being built returns that one. An import with rows unwritten after 30 minutes is shown as `stalled`. The dead-letter queue retries 30 times instead of 10. Admins see any import of their company | `reports.test.ts` (reuse, no reuse across users or after approval, lost run closed, just-saved run left alone), `imports.test.ts` and `db/test/imports.test.ts` | Fixed |
| 18 | **A stalled import can't be finished.** Its lost rows were reported, but nobody could get them back except by finding and sending them again | The rows weren't kept | An import keeps its rows (`017_import_rows_kept.sql`). `resume_import` puts the rows not yet written back on the queue, only for the admin who started it and only once the import has been quiet for 30 minutes. Rows with a result are skipped, so resuming twice saves nothing twice | `imports.test.ts` ("a stalled import": only the lost rows are queued, then saved; another admin, a member and another company are refused) and `db/test/imports.test.ts` | Fixed |
| 19 | **A settings change or an invitation happens on one call.** A misread request changes the whole company's currency or targets, or lets a new person in | Both saved at once | Both now ask first, like the destructive tools: the person types `save` or `invite` | `confirmation.test.ts` (both change nothing on a first call), and every test that saves settings or invites now confirms first | Fixed |
| 20 | **A forged or replayed Stripe event changes a company's plan** | New in step 20 | The signature is checked on the raw body before anything is read, a repeat is dropped by event id, and an older event can't undo a newer one. The company comes from this server's own record of the Checkout session, never from the event's metadata | `test/billing.test.ts` (unsigned, wrong secret, altered body) and `db/test/billing.test.ts` (company A or B, repeats, late events) | Fixed |
| 21 | **Someone buys, changes or cancels a plan they shouldn't** | New in step 20 | Only an admin can start an upgrade or open the portal, the Stripe customer comes from the company's own row, the Stripe key accepts test mode only, and card details go to Stripe, never to a tool, a screen or the chat | `test/billing.test.ts` (member refused before Stripe is called, no company in input, Pro to Team never opens a second Checkout) | Fixed |
| 22 | **A company gets round its monthly limit** | New in step 20 | The count is made in one object per company that handles one call at a time, before the tool runs, and background work checks the plan again before it writes | `test/billing.test.ts` (twenty calls at once, per company, month start), `imports.test.ts` and `reports.test.ts` (cancelled mid-run) | Fixed |

## Limits that remain

- **Confirmation without forms.** A model could ask, read the token and make up the typed word once, because the fallback only proves that a summary was shown. A confirmation works only once, so it can't be reused later. The form path is the real guard. The fallback raises a hurdle, and the role, scopes and rate limit still apply.
- **The untrusted-data line is a hint.** A model can ignore it. That is why nothing depends on it: the confirmations, roles and scopes do the work.
- **Scope refusals and Events methods are not in the audit log.** The SDK answers a missing scope before a tool runs, and the Events methods aren't tools. Cloudflare's request logs still show them.
- **The audit log is a structured line in Workers Logs.** It lasts as long as Cloudflare keeps those logs, and it can't be made tamper-proof from here. A client who needs more would send it on to their own log store.
- **Open client registration.** Anyone may register an OAuth client without signing in, as the older registration method allows. A client still needs a signed-in person to press Allow before it gets a token, and the allow screen is always shown.
- **SSRF.** A Worker can check what a host name points to just before calling it, but can't force the connection to that address.
- **Sign-up without email checks.** The rate limit slows bulk sign-ups from one address but not from many. Nobody can reach a company without being added to it, so an account alone gives no data.
- **A stalled import is repaired by hand.** `resume_import` has to be called by the admin who started the import: a resumed message carries that person, whose role is checked again when it runs. Imports started before the rows were kept can't be resumed. The kept rows stay with the import, under the company's row-level security.
- **Orders are confirmed by the server.** In the step 18 test run, Haiku 5.5 placed an order without asking, though `create_order`'s description told it to. So `create_order` now asks through the server's confirmation (type "order"), like the other writes. The order form already has its own review screen and Save button, so it saves through `save_order_form`, which is marked `visibility: ["app"]`: the chat app hides it from the model and only the form calls it. A client that ignores that mark could call it directly, but such a client can also answer its own confirmations, so this protects against the model's mistakes, not against the person's own client.
- **Not confirmed on purpose.** `submit_draft`, `approve_report` and `resume_import` change data but are not destructive. `resume_import` only finishes an import that was already confirmed. Each is admin-checked or user-owned and rate limited.

## Secrets and how to rotate each

I have not run every rotation below. Treat each as the steps to follow and check it once before you need it.

| Secret | Where it lives | Rotate by | What happens |
| --- | --- | --- | --- |
| `BETTER_AUTH_SECRET` | Wrangler secret, and `.dev.vars` | `npx wrangler secret put BETTER_AUTH_SECRET` with a new random value, then `npm run deploy` | Everyone has to sign in again. Better Auth encrypts the keys it signs tokens with using this secret, so after changing it, delete the rows in the `jwks` table so new keys are made |
| `REQUEST_STATE_SECRET` | Wrangler secret, and `.dev.vars` | `npx wrangler secret put REQUEST_STATE_SECRET` with a new random value of at least 32 bytes | Confirmations waiting at that moment (5 minutes at most) fail and are asked again. Nothing else is affected |
| Connector role password | Hyperdrive configs, and `.env` | `npm run neon:connector` then `npm run neon:hyperdrive` | A new password is set on the role and both configs are updated. Run them together |
| Neon owner connection string | `.dev.vars` only | Reset the owner's password in the Neon Console and update `.dev.vars` | Only the scripts on my computer use it |
| Workers AI token | `.dev.vars` only | Roll the token in the Cloudflare dashboard and update `.dev.vars` | Only `npm run embed` uses it |
| A webhook subscriber's secret | The subscriber's Durable Object | The subscriber subscribes again with a new secret | The new one replaces the old for that address |

## Where each control is

| File | What it does |
| --- | --- |
| `src/auth/scope-names.ts`, `src/auth/scopes.ts` | The two scopes, which a token gets, and the check before each tool |
| `src/security/confirm.ts` | Confirmation with sealed state, and the fallback |
| `src/security/audit.ts` | The audit line |
| `src/security/untrusted.ts` | The data-not-instructions line |
| `src/state/limit-writes.ts`, `src/state/user-state.ts` | Rate limits for writes, reads and searches |
| `src/billing/` (step 20) | Plans and limits, the check before each tool (`meter.ts`), the hints (`notices.ts`), the Stripe client and the webhook. `stripe.ts` is the only file that reads the Stripe secrets |
| `src/state/company-usage.ts` (step 20) | The company's monthly counts and plan copy, in one Durable Object per company |
| `src/server.ts` | Installs all of them before any tool is registered, so a new tool can't skip one |
