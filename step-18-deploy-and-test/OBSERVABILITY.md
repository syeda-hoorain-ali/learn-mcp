# Observability: where to look when something breaks

The server writes one log line for every tool call and records a trace of each call. Both live in the Cloudflare dashboard, under this Worker (`learn-mcp-step-18` for production, `learn-mcp-step-18-staging` for staging), in **Observability**. Logs and traces are kept for a limited time (traces for 7 days), so look soon after a report.

## What is recorded

| What | Where it comes from | Holds | Never holds |
| --- | --- | --- | --- |
| **Audit line**, one per tool call | `src/security/audit.ts`, as JSON in Workers Logs | time, company id, user id, role, tool name, result (`ok`, `asked`, `refused_or_failed`, `threw`), the error type if it threw, milliseconds | arguments, results, names, emails, tokens |
| **Trace**, one per request | Cloudflare, with our spans from `src/observability.ts` | the request, Durable Object and KV calls, and spans named `tool.call`, `db.transaction`, `queue.send`, `queue.sendBatch` and `workflow.create` | SQL values, arguments, results. Spans carry ids, tool names, counts and the error type only |
| **Error line**, when something fails | `console.error` in the code | what failed and the kind of error | the error's message when it could hold values |

The `result` word in the audit line: `ok` is a normal answer, `asked` is a confirmation waiting for the person, `refused_or_failed` is a clear refusal or error the model can read, and `threw` is a bug.

## "A user says a tool didn't work"

1. In **Logs**, filter the audit lines by `audit = tool_call` and the person's user id (the admin can find it with `list_company_members`), then by the tool name and the time they remember.
2. Read `result` and `ms`. `refused_or_failed` with a short `ms` is usually a limit or a role. `threw` shows the error type.
3. Open the **trace** for that time and look at the `tool.call` span: its child spans show where the time went.

## "It is slow"

- Open a slow call's trace. A long `db.transaction` span means Neon: check the Hyperdrive config, or a sleeping Neon branch waking up. A long `queue.sendBatch` or `workflow.create` span means the queue or the Workflow service. A long `tool.call` with short children means the tool's own code.
- Compare `ms` across the audit lines of one tool to see whether it is always slow or only sometimes.

## "Did a background job run?"

- Imports and events: look for the queue's consumer in **Logs**, and `get_import_status` for the import's own record. A message that keeps failing ends in the `-dlq` queue.
- Sales reports: `get_report_status` shows the step the Workflow reached. The Workflows page of the dashboard lists each run.

## "One company sees something odd"

The tenant tests (`test/tenancy/`) run on every push. If one fails, treat it as a leak, not a flake. The audit line has the company id, so you can see which company the call ran as without reading its data.

## Metrics

The Worker's **Metrics** page shows requests, errors and CPU time. A rise in errors without a deploy usually means Neon, Hyperdrive or a client sending something new. Check the audit lines for `threw` first.

## Sampling and cost

Traces are on at `head_sampling_rate: 1` (every request) in `wrangler.jsonc`, which suits a bootcamp server. Cloudflare Observability pricing applies to stored traces from 2026-12-01, so lower the rate (0 to 1) if traffic grows. Logs are not sampled.

## Limits

- The audit line is in Workers Logs, so it lasts as long as Cloudflare keeps them. Sending it to a longer-lasting store is a next step.
- Tracing is sampled by request, so a rare failure may have no trace. Its audit line is still there.
- No alerts are set up yet: someone has to look.
