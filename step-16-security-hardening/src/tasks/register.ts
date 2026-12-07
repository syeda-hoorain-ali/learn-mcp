// tasks/get, tasks/update and tasks/cancel. The SDK passes them to us like any
// request, behind the same sign-in check. Every one looks the task up among the
// reports this user may see, so another company's id is simply not found.
import {
  MissingRequiredClientCapabilityError,
  ProtocolError,
  ProtocolErrorCode,
  type McpServer,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ReportService } from "../reports/service";
import type { Report } from "../reports/store";
import { WRITES_PER_MINUTE, type Allowance } from "../state/user-state";
import type { Tenant } from "../tenant";
import { tenantKey } from "../tenancy/names";
import { appSupports, CONFIRM_KEY, detailedTask, TASKS } from "./protocol";

export const NO_TASK = "Failed to retrieve task: Task not found";

const params = z.looseObject({ taskId: z.string().max(200) });
const answerSchema = z.object({
  action: z.enum(["accept", "decline", "cancel"]),
  content: z.looseObject({ confirm: z.boolean().optional() }).optional(),
});

export function registerTasks(
  server: McpServer,
  reports: ReportService,
  tenant: Tenant,
  allowWrite: () => Promise<Allowance>,
): void {
  server.server.registerCapabilities({ extensions: { [TASKS]: {} } });

  function needTasks(ctx: ServerContext) {
    const app = appSupports(ctx);
    if (app.tasks) return app;
    throw new MissingRequiredClientCapabilityError({ requiredCapabilities: { extensions: { [TASKS]: {} } } });
  }

  /** A database's message can quote a row, so only its code is logged. */
  async function safely<Result>(action: string, run: () => Promise<Result>): Promise<Result> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof ProtocolError) throw error;
      const { code, name } = error as { code?: string; name?: string };
      console.error(`${tenantKey(tenant, "error")} Could not ${action}: ${code ?? name ?? "unknown error"}`);
      throw new ProtocolError(ProtocolErrorCode.InternalError, `Could not ${action} just now. Try again shortly.`);
    }
  }

  async function find(taskId: string): Promise<Report> {
    const found = z.uuid().safeParse(taskId).success ? await reports.look(taskId) : null;
    if (!found) throw new ProtocolError(ProtocolErrorCode.InvalidParams, NO_TASK);
    return found;
  }

  /** The same limit as for tools that change something. */
  async function countWrite() {
    const allowance = await allowWrite();
    if (allowance.allowed) return;
    throw new ProtocolError(
      ProtocolErrorCode.InternalError,
      `Rate limit reached: at most ${WRITES_PER_MINUTE} changes a minute. Wait ${allowance.retryAfterSeconds} seconds.`,
    );
  }

  server.server.setRequestHandler("tasks/get", { params }, async ({ taskId }, ctx) => {
    const app = needTasks(ctx);
    return safely("read the task", async () => detailedTask(await find(taskId), tenant, app.forms));
  });

  server.server.setRequestHandler("tasks/cancel", { params }, async ({ taskId }, ctx) => {
    needTasks(ctx);
    await safely("cancel the task", async () => {
      const report = await find(taskId);
      await countWrite();
      await reports.cancel(report);
    });
    return {};
  });

  server.server.setRequestHandler("tasks/update", { params }, async (request, ctx) => {
    needTasks(ctx);
    // The SDK may move the answers out of the params and into the context.
    const responses = ((request as { inputResponses?: unknown }).inputResponses ?? ctx.mcpReq.inputResponses) as
      | Record<string, unknown>
      | undefined;
    await safely("update the task", async () => {
      const report = await find(request.taskId);
      const raw = responses?.[CONFIRM_KEY];
      // Answers to questions we aren't asking are ignored, as the spec says.
      if (raw === undefined || report.status !== "awaiting_confirmation") return;
      if (report.created_by !== tenant.userId) {
        throw new ProtocolError(
          ProtocolErrorCode.InvalidParams,
          "Only the user who started this report can answer its question.",
        );
      }
      const answer = answerSchema.safeParse(raw);
      if (!answer.success) throw new ProtocolError(ProtocolErrorCode.InvalidParams, "That isn't an answer to the form.");
      await countWrite();
      await reports.answer(report, answer.data.action === "accept" && answer.data.content?.confirm === true);
    });
    return {};
  });
}
