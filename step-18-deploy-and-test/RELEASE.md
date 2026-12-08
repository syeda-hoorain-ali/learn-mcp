# Releasing the server

Two deployed environments and a local one, set in `wrangler.jsonc`:

| Environment | Worker | Neon branch | Used for |
| --- | --- | --- | --- |
| local | (not deployed) | `step-18-staging` through `.env` | `npm run dev`, `npm test` |
| staging | `learn-mcp-step-18-staging` | `step-18-staging` | every merge to main, test users only |
| production | `learn-mcp-step-18` | `step-18` | the server customers connect |

Each has its own sign-in database (D1), settings store (KV), queues, Workflow,
Hyperdrive configs and secrets. Nothing is shared, so a test in staging can't
touch a customer's data, and a token from one is refused by the other.

There is no custom domain: that needs a domain added to this Cloudflare account.
With one, production would get a `routes` entry with `custom_domain: true` in
`env.production`, `BASE_URL` would change to it, and every connected app would have
to connect again, because a token names the server's address (its audience).

## The pipeline

`.github/workflows/step-18-ci-cd.yml`:

1. **tests**, on every push and pull request: architecture check, typecheck, the
   Workers-runtime tests (with the cross-tenant suite) and the Postgres tests.
2. **staging**, on a push to main: D1 migrations, deploy, smoke test.
3. **release-checks**: the live cross-tenant check against staging
   (`npm run check:tenants`), then the eval gate (`npm run evals`, blocks below a
   90% pass rate). With no `ANTHROPIC_API_KEY` secret the gate fails, unless the
   `staging` environment has a variable `EVALS_WAIVER` saying why this release may
   go without the evals (for example, the date of the manual pass in
   `evals/MANUAL-PASS.md`). A waiver is written into the run's summary, so the
   production approver reads it before approving. Remove it once there is a key.
4. **production**, after a required reviewer approves the `production`
   environment on GitHub: D1 migrations, deploy, smoke test.

Secrets: the repository secret `CLOUDFLARE_API_TOKEN` (Workers Scripts, KV, D1,
Queues and Hyperdrive edit, on this account only), and in the `staging`
environment the two test users' logins (and the Anthropic key, when there is one).
Neon's owner connection strings never go to CI.

## Release checklist

**Before merging**

- [ ] `npm run check:architecture`, `npm run typecheck` and `npm test` pass locally.
- [ ] Version bumped in `package.json` and `src/server.ts` (see `CHANGELOG.md` for
      which number), and a `CHANGELOG.md` entry written.
- [ ] Breaking change? Keep the old field or tool for one release beside the new
      one, and say so in the changelog. Never rename a field in one step.
- [ ] A new Neon migration? Run it on staging: `npm run neon:migrate`, then
      `npm run neon:check`. Migrations must work with the code that is live now
      (add columns, don't drop or rename them in the same release).

**After the merge (CI runs staging and the checks)**

- [ ] The staging and release-checks jobs are green. Read the eval results, or the
      waiver in the run's summary and the manual pass it names.
- [ ] Manual pass in staging: the cross-client plan in `TEST-PLAN.md`, at least the
      tools this release changed, in Claude and in ChatGPT.
- [ ] A Neon migration? Run it on production now, before approving:
      `npm run neon:migrate -- --production`, then `npm run neon:check -- --production`.

**Releasing to production**

- [ ] Approve the `production` job on GitHub. It deploys to all traffic at once.
- [ ] For a risky change, release gradually instead (from your computer):
      ```
      npm run release:upload -- --message "v1.1.0"        # prints the new version id
      npm run release:rollout -- <new-id>@10% <old-id>@90% --message "v1.1.0 at 10%"
      # watch for 15 to 30 minutes (below), then
      npm run release:rollout -- <new-id>@100% --message "v1.1.0 at 100%"
      ```
      The old id is the one `npx wrangler deployments status --env production` shows.
- [ ] `npm run smoke:production` passes.

**Watching, for the first hour** (Cloudflare dashboard, `learn-mcp-step-18`,
see `OBSERVABILITY.md`)

- [ ] Metrics: errors and CPU time compared with before the release.
- [ ] Logs: `audit = tool_call` lines with `result = threw`, and any new
      `refused_or_failed` pattern for one tool.
- [ ] Traces: `tool.call` and `db.transaction` durations for the tools that changed.
- [ ] Queues: nothing new in the `-dlq` queues. Workflows: no failed runs.

**Rolling back.** If any of these get worse, roll back first and fix afterwards:

```
npx wrangler deployments list --env production      # find the last good version
npm run rollback -- <last-good-id> --message "rollback: <why>"
npm run smoke:production
```

A rollback changes only the code. It doesn't undo a Neon or D1 migration or
change secrets, which is why migrations must work with the previous code too.
Roll back to a version created after the secrets were set: the first upload of a
new Worker has none. Then fix the bug, and release it through the pipeline.

## Practice release and rollback (2026-12-07)

Run on production with the same code, so users saw no change:

| # | Command | Production served | Smoke test |
| --- | --- | --- | --- |
| 1 | `versions upload` "v18.1 practice release" | `2543b465` (new `697f6ab8` uploaded, no traffic) | n/a |
| 2 | `versions deploy 697f6ab8@10% 2543b465@90%` | 10% new, 90% old | passed |
| 3 | `versions deploy 697f6ab8@100%` | `697f6ab8` | passed |
| 4 | `rollback 2543b465` "practice rollback to v18.0" | `2543b465` | passed |
| 5 | `versions deploy 697f6ab8@100%` "roll forward" | `697f6ab8` | passed |

Each step took effect in seconds. `npx wrangler deployments list --env production`
shows the history with the messages.
