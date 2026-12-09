// The MCP Tasks extension (io.modelcontextprotocol/tasks): what an app declares,
// and how a report looks as a task. A task's id is its report's id, which is
// also its Workflow run's id, so any copy of the Worker can answer for it.
import { CLIENT_CAPABILITIES_META_KEY, type ServerContext } from "@modelcontextprotocol/server";
import { describe, viewOf, yearsOf } from "../reports/describe";
import type { Report } from "../reports/store";
import type { Tenant } from "../tenant";

export const TASKS = "io.modelcontextprotocol/tasks";
/** The key of the one question a report task asks. */
export const CONFIRM_KEY = "confirm_report_size";
const POLL_MS = 5000;

interface ClientCapabilities {
  extensions?: Record<string, unknown>;
  elicitation?: { form?: unknown; url?: unknown };
}

/** What the app says it can do. It says so again with every request. */
export function appSupports(ctx: ServerContext): { tasks: boolean; forms: boolean; urls: boolean } {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const capabilities = envelope?.[CLIENT_CAPABILITIES_META_KEY] as ClientCapabilities | undefined;
  const asks = capabilities?.elicitation;
  return {
    tasks: Boolean(capabilities?.extensions?.[TASKS]),
    // A bare `elicitation: {}` means forms.
    forms: Boolean(asks && (asks.form || !asks.url)),
    // URL mode must be named: it opens a page outside the chat (step 20, Stripe Checkout).
    urls: Boolean(asks?.url),
  };
}

const STATUS = {
  awaiting_confirmation: "input_required",
  running: "working",
  awaiting_approval: "working",
  published: "completed",
  refused: "failed",
  expired: "failed",
  failed: "failed",
  cancelled: "cancelled",
} as const;

/** The fields every task answer has. */
export function taskOf(report: Report) {
  return {
    taskId: report.report_id,
    status: STATUS[report.status],
    statusMessage: report.reason ?? report.progress,
    createdAt: report.created_at,
    lastUpdatedAt: report.updated_at,
    // The report stays in the company's database.
    ttlMs: null,
    pollIntervalMs: POLL_MS,
  };
}

/** The task as tasks/get answers it: with its question, result or error. */
export function detailedTask(report: Report, tenant: Tenant, forms: boolean) {
  const task = taskOf(report);
  if (task.status === "input_required") {
    // Only the starter is asked, and only through an app that can show a form.
    if (report.created_by !== tenant.userId || !forms) return { ...task, status: "working" as const };
    return {
      ...task,
      inputRequests: {
        [CONFIRM_KEY]: {
          method: "elicitation/create",
          params: {
            mode: "form",
            message: `${report.progress}.`,
            requestedSchema: {
              type: "object",
              properties: { confirm: { type: "boolean", title: `Build the report for ${yearsOf(report)}` } },
              required: ["confirm"],
            },
          },
        },
      },
    };
  }
  if (task.status === "completed") {
    return {
      ...task,
      result: {
        content: [{ type: "text", text: describe(report, tenant.role) }],
        structuredContent: {
          run_id: report.report_id,
          year: report.year,
          to_year: report.to_year,
          report: viewOf(report, tenant.userId),
        },
      },
    };
  }
  if (task.status === "failed") {
    return { ...task, error: { code: -32603, message: report.reason ?? "The report failed." } };
  }
  return task;
}
