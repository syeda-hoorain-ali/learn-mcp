# Releasing the server

## Environments

| Environment | Worker | Neon branch | Used for |
| --- | --- | --- | --- |
| local | `learn-mcp-step-21-dev` (not deployed) | `step-21`, through `.env` | `npm run dev`, `npm test` |
| production | `learn-mcp-step-21` | `step-21` | the server customers connect |

**There is no staging Worker.** Steps 19 and 20 dropped it to stay inside the free plan's Hyperdrive and D1 limits (see `wrangler.jsonc`), and this step does the same. So a release is tested twice before customers see it, and once after:

1. Locally: `npm run check:architecture`, `npm run typecheck`, `npm test` (the cross-tenant suite is part of it).
2. In CI (below), on every push.
3. Live, by hand, right after the deploy: `npm run smoke`, then a short manual pass.

The by-hand pass in `evals/MANUAL-PASS.md` therefore ran on production data (the two test companies). A real staging environment would need a second Worker (`learn-mcp-step-21-staging`) with its own D1 database, KV namespace, four queues, Workflow, a Neon branch and two Hyperdrive configs, plus its own secrets and Stripe webhook. Add one before this serves a paying client.

## The pipeline

`.github/workflows/step-21-ci-cd.yml`:

1. **tests**, on every push and pull request: architecture check, typecheck, the Workers-runtime tests and the Postgres tests.
2. **production**, on a push to main, after a required reviewer approves the `production` environment on GitHub: D1 migrations, deploy, smoke test.

Setup by hand, once: the repository secret `CLOUDFLARE_API_TOKEN` (Workers, D1, KV, Queues and Hyperdrive edit, on the account that owns `learn-mcp-step-21`), and a required reviewer on the `production` environment. Neon's owner connection string never goes to CI, so Neon migrations are run from your computer (below). Workers Builds can also build on a push; use one of the two, not both, so a release isn't deployed twice.

## Release checklist

**Before merging**

- [ ] `npm run check:architecture`, `npm run typecheck` and `npm test` pass locally.
- [ ] A breaking change? Keep the old field or tool for one release beside the new one. Never rename a field in one step.
- [ ] A new Neon migration? It must work with the code that is live now (add columns, don't drop or rename them in the same release). Run it before the deploy: `npm run neon:migrate`, then `npm run neon:check`.
- [ ] A new secret or binding? Add it to production first (`wrangler secret put --env production`, or the resource ids in `wrangler.jsonc`).

**Releasing**

- [ ] Approve the `production` job on GitHub, or run `npm run deploy` yourself. It goes to all traffic at once.
- [ ] For a risky change, release gradually instead:
      ```
      npm run release:upload -- --message "v1.1.0"        # prints the new version id
      npm run release:rollout -- <new-id>@10% <old-id>@90% --message "v1.1.0 at 10%"
      # watch for 15 to 30 minutes (below), then
      npm run release:rollout -- <new-id>@100% --message "v1.1.0 at 100%"
      ```
      The old id is the one `npx wrangler deployments status --env production` shows.
- [ ] `npm run smoke` passes.
- [ ] A short manual pass of the prompts this release changed, in claude.ai and in ChatGPT (ids in `evals/prompts.json`).

**Watching, for the first hour** (Cloudflare dashboard, `learn-mcp-step-21`, see `OBSERVABILITY.md`)

- [ ] Metrics: errors and CPU time compared with before the release.
- [ ] Logs: `audit = tool_call` lines with `result = threw`, and any new refused or failed pattern for one tool.
- [ ] Queues: nothing new in the dead-letter queues. Workflows: no failed `ApprovePurchaseOrder` runs.
- [ ] Stripe: the webhook endpoint shows no failed deliveries.

## Rolling back

If any of these get worse, roll back first and fix afterwards:

```
npx wrangler deployments list --env production      # find the last good version
npm run rollback -- <last-good-id> --message "rollback: <why>"
npm run smoke
```

A rollback changes only the code. It doesn't undo a Neon or D1 migration or change secrets, which is why migrations must work with the previous code too. Roll back to a version created after the secrets were set. Then fix the bug and release it again through the checklist.

## Practice release and rollback

Not run for this step yet. Step 18's `RELEASE.md` records one on that step's Worker. Run the same five commands here before the first real client, and add the table.
