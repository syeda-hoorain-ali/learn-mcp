// Bulk import: one tool puts the rows on a queue and answers at once, and one
// reports how far the import has got. The consumer is in src/imports.
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { COLUMNS, MAX_CHARS, MAX_ROWS, parseCsv, type CsvRow } from "../imports/csv";
import { ROWS_PER_MESSAGE, type ImportMessage } from "../imports/message";
import {
  createImport,
  importStatus,
  markQueued,
  refuseImport,
  resumableRows,
  STALLED_AFTER_MINUTES,
  type ImportStatus,
} from "../imports/store";
import { span } from "../observability";
import type { Tenant } from "../tenant";
import { tenantEnvelope } from "../tenancy/names";
import { confirmationFields, type Confirm } from "../security/confirm";
import { databaseError, forbidden, toolError } from "./results";
import type { InventoryDatabase } from "./database";
import { WIDGETS } from "../widgets/uris";

const statusSchema = z.object({
  import: z
    .object({
      import_id: z.string(),
      status: z.enum(["running", "finished", "refused", "stalled"]),
      total_rows: z.number(),
      saved: z.number(),
      failed: z.number(),
      not_written: z.number(),
      refused_reason: z.string().nullable(),
      failures: z.array(z.object({ reason: z.string(), count: z.number(), rows: z.array(z.number()) })),
      more_failure_reasons: z.number(),
    })
    .nullable(),
});

function describe(found: ImportStatus): string {
  const { status, saved, failed, not_written: left, total_rows: total } = found;
  return [
    `Import ${found.import_id}: ${status}. ${saved} of ${total} rows saved as stock counts, ${failed} failed, ${left} not written.`,
    ...(found.refused_reason ? [found.refused_reason] : []),
    ...(status === "running" ? ["It is still working. Check again in a little while, not straight away."] : []),
    ...(status === "stalled"
      ? [`Stopped: nothing has changed for ${STALLED_AFTER_MINUTES} minutes, so the ${left} rows not written were lost on the way, for example because the Worker stopped before they were queued. The person who started it can call resume_import with this id to queue them again.`]
      : []),
    ...found.failures.map(
      (f) => `- ${f.count} row(s): ${f.reason} (row ${f.rows.join(", ")}${f.count > f.rows.length ? ", …" : ""})`,
    ),
    ...(found.more_failure_reasons ? [`…and ${found.more_failure_reasons} more reasons.`] : []),
    ...(failed ? ["Row 1 is the first row under the header. To fix failed rows, import only those rows again."] : []),
  ].join("\n");
}

export function registerImportTools(
  server: McpServer,
  db: InventoryDatabase,
  tenant: Tenant,
  queue: Queue<ImportMessage>,
  confirm: Confirm,
): void {
  const { orgId, userId, role } = tenant;

  /** Puts rows on the queue. At most 10 messages, so one call sends them all or none. */
  async function send(importId: string, rows: CsvRow[]): Promise<void> {
    const envelope = tenantEnvelope(tenant);
    const messages: { body: ImportMessage }[] = [];
    for (let from = 0; from < rows.length; from += ROWS_PER_MESSAGE) {
      messages.push({ body: { ...envelope, importId, rows: rows.slice(from, from + ROWS_PER_MESSAGE) } });
    }
    await span("queue.sendBatch", { queue: "imports", messages: messages.length }, () => queue.sendBatch(messages));
  }

  server.registerTool(
    "bulk_import_stock",
    {
      title: "Import a stock count from CSV",
      description: `Import a stock count from CSV text: the units counted on the shelf for many products at once. Admins only. The first line must be exactly ${COLUMNS.join(",")}, and each row is one product: its SKU and the whole number counted. Each count sets that product's stock to the number counted, by recording the difference as a movement, and a row that matches what is on hand records nothing. Products must already exist. Send every row exactly as the user gave it. If a row looks wrong, such as a text quantity, don't change or drop it yourself: tell the user and ask what to do before calling. At most ${MAX_ROWS} rows. It answers at once with an import id and the rows are saved in the background: use get_import_status to follow it. Calling it again with the same rows counts them again against the new stock, so never repeat a call that returned an id.`,
      inputSchema: z.strictObject({
        csv: z.string().min(1).max(MAX_CHARS).describe("The whole CSV file as text, header first."),
        ...confirmationFields,
      }),
      outputSchema: z.object({ import_id: z.string(), total_rows: z.number() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ csv, confirmation_token, typed_confirmation }, ctx) => {
      if (role !== "admin") return forbidden("import stock counts");
      const parsed = parseCsv(csv);
      if ("problem" in parsed) return toolError(`Nothing was imported. ${parsed.problem}`);
      const { rows } = parsed;
      const gate = await confirm(
        ctx,
        {
          tool: "bulk_import_stock",
          args: { csv },
          summary: `This sets the stock of up to ${rows.length} products to the counted numbers, in the background. It can't be taken back as a whole, and each count is a recorded stock movement.`,
          word: "import",
        },
        { confirmation_token, typed_confirmation },
      );
      if (!gate.go) return gate.result;
      const importId = crypto.randomUUID();
      try {
        // Recorded first, so the consumer always finds the import.
        await db((query) => createImport(query, orgId, userId, importId, rows));
      } catch (error) {
        return databaseError("start the import", error, tenant);
      }
      try {
        await send(importId, rows);
      } catch (error) {
        console.error("Could not queue an import:", (error as Error).name);
        await db((query) =>
          refuseImport(query, orgId, userId, importId, "Stopped: its rows couldn't be put on the queue."),
        ).catch(() => {});
        return toolError("Could not queue the import just now, so nothing was imported. Try again shortly.");
      }
      return {
        content: [
          {
            type: "text" as const,
            text: `Import ${importId} started: ${rows.length} rows are being saved in the background. Use get_import_status to see the result.`,
          },
        ],
        structuredContent: { import_id: importId, total_rows: rows.length },
      };
    },
  );

  registerAppTool(
    server,
    "get_import_status",
    {
      title: "Check a bulk import",
      _meta: { ui: { resourceUri: WIDGETS.importStatus } },
      description:
        "Show how far a bulk import has got, on a screen that keeps checking while it runs: rows saved, rows failed with reasons, and whether it is finished, still running or stalled (its remaining rows were lost on the way: resume_import queues them again). An admin sees any import of the company, other users only their own. Without import_id, shows the latest one. Imports are tracked only here, so when the user asks whether their import or CSV upload has finished, even in a new chat, call it without import_id. If it says no import was started, tell the user that plainly.",
      inputSchema: z.strictObject({
        import_id: z.uuid().max(36).optional().describe("The id bulk_import_stock returned."),
      }),
      outputSchema: statusSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ import_id }) => {
      try {
        const found = await db((query) => importStatus(query, orgId, userId, import_id, role === "admin"));
        const text = found
          ? describe(found)
          : import_id
            ? "You have no import with that id."
            : "No import found: you haven't started any bulk import, so there is nothing to finish.";
        return { content: [{ type: "text" as const, text }], structuredContent: { import: found } };
      } catch (error) {
        return databaseError("read the import", error, tenant);
      }
    },
  );

  server.registerTool(
    "resume_import",
    {
      title: "Resume a stalled import",
      description:
        "Put the rows of a stalled bulk import that were never written back on the queue. Use it only when get_import_status says the import is stalled. Only the admin who started the import can resume it. Rows already saved or failed are left alone, so a second call saves nothing twice. It answers at once: follow it with get_import_status.",
      inputSchema: z.strictObject({
        import_id: z.uuid().max(36).describe("The id of the stalled import, from get_import_status."),
      }),
      outputSchema: z.object({ import_id: z.string(), queued_rows: z.number() }),
      // No confirmation: it only finishes the import the user already confirmed.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ import_id }) => {
      if (role !== "admin") return forbidden("resume an import");
      let found;
      try {
        found = await db((query) => resumableRows(query, orgId, userId, import_id));
      } catch (error) {
        return databaseError("read the import", error, tenant);
      }
      switch (found.outcome) {
        case "missing":
          return toolError("You have no import with that id. Only the admin who started an import can resume it.");
        case "refused":
          return toolError("That import was stopped, so it can't be resumed. get_import_status says why.");
        case "not_kept":
          return toolError("That import began before rows were kept, so its rows can't be queued again. Import the rows not written again.");
        case "finished":
          return toolError("Every row of that import was already saved or failed. Nothing was queued.");
        case "running":
          return toolError(`That import is still running. It can be resumed once nothing has changed for ${STALLED_AFTER_MINUTES} minutes.`);
      }
      try {
        await send(import_id, found.rows);
      } catch (error) {
        console.error("Could not queue an import again:", (error as Error).name);
        return toolError("Could not queue the rows just now, so nothing changed. Try again shortly.");
      }
      // If this fails the rows are still queued; it would only show stalled again early.
      await db((query) => markQueued(query, orgId, userId, import_id)).catch(() => {});
      return {
        content: [
          {
            type: "text" as const,
            text: `Import ${import_id} resumed: ${found.rows.length} rows not written are back on the queue. Use get_import_status to see the result.`,
          },
        ],
        structuredContent: { import_id, queued_rows: found.rows.length },
      };
    },
  );
}
