**Live MCP URL:** https://learn-mcp-step-18.syeda-hoorain-ali8.workers.dev/mcp

Staging: https://learn-mcp-step-18-staging.syeda-hoorain-ali8.workers.dev/mcp

**Defence video:** https://youtu.be/1TYGvAvMpuY

# Step 18 notes

## In my words

In this step I split the server into two environments, staging and production, and they don't share anything, not even the database or the secrets. Until now I just ran deploy from my laptop and hoped it worked. Now when I push to main, GitHub workflow tests it, puts it on staging and checks that the two test companies still can't see each other. Then it stops and waits for me to approve before anything goes to production. I also tried a rollback on production, and going back to the old version took a few seconds.

## Where it runs

On the third free Cloudflare account, like steps 16 and 17, with no custom domain (I don't own one; `RELEASE.md` says what would change with one). The Neon branches are `step-18` (production) and `step-18-staging`, both made from `step-17`, in the same Neon project as steps 14 to 17.

| | Local | Staging | Production |
| --- | --- | --- | --- |
| Worker | not deployed (`learn-mcp-step-18-dev` can't deploy, its queues don't exist) | `learn-mcp-step-18-staging` | `learn-mcp-step-18` |
| Sign-in database (D1) | local | `learn-mcp-step-18-staging-auth` | `learn-mcp-step-18-auth` |
| Neon branch, through Hyperdrive | `step-18-staging` | `step-18-staging` | `step-18` |
| Queues, Workflow, settings store | local | `learn-mcp-step-18-staging-…` | `learn-mcp-step-18-…` |
| Secrets | `.dev.vars` | set with `wrangler secret put --env staging` | set with `--env production` |

A token from one is refused by the other, because each token names its server's address.

## What this step adds

| Piece | Where | What it does |
| --- | --- | --- |
| Environments | `wrangler.jsonc` | Local, staging and production, each with its own bindings and resources |
| One flag for every script | `scripts/lib/stage.mjs` | The Neon and D1 scripts work on staging unless `--production` is given, so production is never touched by mistake |
| Safer Hyperdrive script | `scripts/neon-hyperdrive.mjs` | Finds each config by its name and refuses to update one that belongs to something else (in step 17 the old script changed step 16's configs) |
| Test users | `npm run user:add` | Creates a test user, their password login and their own company straight in an environment's sign-in database |
| Smoke test | `scripts/smoke.sh` | After each deploy: `/mcp` refuses a request with no token, and the server names its own address |
| Live cross-tenant check | `npm run check:tenants` | Signs in the two test users on a deployed server: different companies, neither sees the other's members, and the other environment refuses the token |
| Eval gate | `scripts/evals.mjs` | Fails below a 90% pass rate (`EVAL_MIN_PASS_RATE`) |
| CI/CD | `.github/workflows/step-18-ci-cd.yml` | tests → staging → release checks → production after an approval |
| Release checklist | `RELEASE.md` | Versioning, the changelog, migrations, gradual rollout, what to watch, rollback |
| Changelog | `CHANGELOG.md` | Version 1.0.0, the first production release |
| Cross-client test plan | `TEST-PLAN.md` | Every tool and screen, with a column for claude.ai, Claude Desktop and ChatGPT |

## The pipeline

1. **tests** on every push: architecture check, typecheck, 287 tests in the Workers runtime (with the cross-tenant suite) and 109 against Postgres.
2. **staging** on a push to main: sign-in database migrations, deploy, smoke test.
3. **release-checks**: the live cross-tenant check against staging, then the eval gate. I have no Claude API credits, so the gate fails unless the `staging` environment has an `EVALS_WAIVER` variable naming the manual pass that stands in for the evals. A skipped run can no longer pass silently: the waiver is in the run's summary for the person approving production.
4. **production**: waits for me to approve, then migrations, deploy, smoke test.

The first run proved the gate works: the release checks failed because a GitHub secret held the wrong password, so production never ran (`ci-blocked.png`). With the secret fixed, the failed jobs ran again, production waited for me (`ci-approval.png`), and after I approved, every job passed (`ci.png`).

Neon's owner connection strings never go to GitHub: Neon migrations run from my computer, before the approval (`RELEASE.md`).

## Practice release and rollback

On production, with the same code so no user noticed:

1. Uploaded a new version without sending it traffic.
2. Sent it 10% of the traffic, then 100%.
3. Rolled back to the previous version.
4. Rolled forward again.

The smoke test passed after each step, and each switch took a few seconds. The version ids are in `RELEASE.md`.

## Problems I hit

- The two Neon strings I pasted named the `enterprise` database instead of `neondb`. The scripts need `neondb`, so Claude changed the name in both.
- Loading production's policies wrote 27 rows into the staging database, because one helper read the staging settings file first. Nobody could see them (no staging company has those ids). Claude deleted exactly those rows, fixed the helper and loaded them into production.
- The first version of the live cross-tenant check left out the tool-name header the server needs, so it got empty answers and two lines passed by accident. It now fails on any empty or error answer.
- The local Workers runtime accepts compatibility dates only up to 2026-12-04, so this step uses that date instead of 2026-12-07.

## Fixes after grading

- **A stalled import can be resumed** (from step 16). An import keeps its rows (`015_import_rows_kept.sql`), and `resume_import` puts the rows never written back on the queue, for the admin who started it, after 30 quiet minutes. The consumer skips rows that already have a result, so nothing is saved twice.
- **Settings and invitations ask first** (from step 16). `update_company_settings` and `invite_member` use the same confirmation as the destructive tools: the person types `save` or `invite`.
- **Carried from steps 6 to 15:** settings cached for 60 seconds and rewritten on update, fourteen retrieval questions with seven answer checks, the policy search description, and the distributor's "No approval can raise this" rule. The retry tests moved into `cross-tenant.test.ts`.
- **The eval gate no longer passes silently.** Without an Anthropic key the release now stops, unless the `staging` environment has an `EVALS_WAIVER` variable naming the manual pass that stands in for the evals. The waiver goes into the run's summary, where the production approver reads it.

401 tests: 289 in the Workers runtime and 112 against Postgres. All pass.

## Screenshots

| File | Shows |
| --- | --- |
| `claude.png` | Production in Claude as `testuser1`: "Show me the latest orders" calls `list_orders` and shows the orders table |
| `chatgpt.png` | Production in ChatGPT as `testuser2`: the same prompt opens the orders table |
| `ci.png` | The pipeline passing: tests, staging, release checks and production |
| `ci-approval.png` | Production waiting for my approval |
| `ci-blocked.png` | The release checks failing and stopping the release before production |

In the cross-client test plan, row R1 was checked on production in both apps (the screenshots above).

## Reflection

- **Learned:** How GitHub environments work, and how a workflow uses them: each environment keeps its own secrets, and production can wait for my approval before it deploys.
- **Hard:** The first pipeline run failed because a GitHub secret had the wrong password. The same check passed from my computer, which showed the problem was the secret, not the server.
- **Next:** I want to set up Cloudflare alerts, so a rise in errors after a release emails me
