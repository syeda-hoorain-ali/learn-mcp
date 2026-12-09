# Architecture: the boundaries of this server

Coding agents write most of the changes to this server, and nobody reads every line. So these few rules, not a reviewer's memory, keep the shape of the server. `scripts/check-architecture.sh` checks them on every push (CI) and fails, naming the rule, file and line, when a change crosses one.

The rules are the owner's. An agent may propose a change to a rule, but a rule and the code it governs are never changed in the same commit.

| # | Rule | Why | Allowed only in |
| --- | --- | --- | --- |
| 1 | Only the database module opens a transaction or sets the tenant (`BEGIN`, `set_config`). | One place decides which company a query runs for, so row-level security can't be skipped by a new file. | `src/db.ts` |
| 2 | Only the database module imports the Postgres driver (`pg`). Tools, resources, widgets, skills and pages never import the database module either; they are handed a query function. | A tool that opens its own connection would run outside the tenant's transaction. | `src/db.ts` (driver), and nothing in `src/tools/`, `src/widgets/`, `src/skills/`, `src/pages/` |
| 3 | KV keys and Durable Object names are built only by the tenant helpers. No hand-written `org:` key, and every `getByName` or `idFromName` takes `tenantObjectName(...)` (a company-wide object, such as step 20's `org:<orgId>:usage`, uses `tenantObjectName.forCompany`). | Every key starts with the company, so one company can't read another's state. | `src/tenancy/names.ts` |
| 4 | No tool input has a company or user id field (`orgId`, `userId`, `org_id`, `user_id`). | The company and user come from the verified token, never from what the model sends. | nowhere |
| 5 | Only three files read a secret from `env` (any `*_SECRET`, which also catches `STRIPE_SECRET_KEY`). | Secrets stay where they are used, and no log or result can pick one up by accident. | `src/auth/index.ts`, `src/server.ts`, `src/billing/stripe.ts` (step 20: the Stripe key and the webhook signing secret, read only where Stripe is called and its signatures checked) |

## What the check cannot catch

- It searches text. A value built in an unusual way (for example a key assembled from pieces in a variable) can get past rules 3 and 5.
- It looks only at `src/`. Scripts and tests are not checked.
- It doesn't prove a rule is right, only that the code keeps it. The tenant tests (`test/tenancy/`) prove isolation at run time.
- Rule 2's "handed a query function" is not checked; only the imports are.

## Changing a rule

Open a change that edits this file and the script and nothing else. Say why the old rule was wrong. Only after it is merged may the code that needed the new rule be changed.
