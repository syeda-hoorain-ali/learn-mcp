// The three read-only tools about the sales data and its design. The company always comes from the verified
// sign-in, and no tool accepts SQL or a company id.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Query } from "../db";
import { COMPARISONS, COMPARISON_NAMES, compareDesigns } from "../sales/compare";
import { answerQuestion, QUESTION_NAMES, QUESTIONS, type Row } from "../sales/questions";
import { describeSchema } from "../sales/schema";
import type { Tenant } from "../tenant";
import { databaseError } from "./results";

/** Runs some queries in one transaction for the signed-in company. */
export type SalesDatabase = <Result>(run: (query: Query) => Promise<Result>) => Promise<Result>;

const READ_ONLY = { readOnlyHint: true, openWorldHint: false };

const NO_DATA =
  "This company has no sales data yet. Don't retry. Tell the user an administrator needs to load it.";

const cell = z.union([z.string(), z.number(), z.null()]);
const row = z.record(z.string(), cell);

// A small table of text, for clients that show only the text result.
export function asTable(rows: Record<string, unknown>[]): string {
  if (!rows.length) return "(none)";
  const columns = Object.keys(rows[0]!);
  const line = (values: unknown[]) => values.map((v) => v ?? "-").join(" | ");
  return [line(columns), ...rows.map((r) => line(columns.map((c) => r[c])))].join("\n");
}

const choices = (questions: Record<string, { asks: string }>) =>
  Object.entries(questions)
    .map(([name, { asks }]) => `${name}: ${asks}`)
    .join("\n");

export function registerSalesTools(server: McpServer, db: SalesDatabase, { orgId }: Tenant): void {
  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Show the sales database design: its tables, columns, primary and foreign keys, and how many rows the user's company has in each. Use it when the user asks how the data is organised, or what can be asked about.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        tables: z.array(
          z.object({
            name: z.string(),
            about: z.string(),
            rows: z.number(),
            columns: z.array(
              z.object({ name: z.string(), type: z.string(), nullable: z.boolean() }),
            ),
            keys: z.array(z.string()),
          }),
        ),
      }),
      annotations: READ_ONLY,
    },
    async () => {
      try {
        const tables = await db((query) => describeSchema(query, orgId));
        const text = tables
          .map(
            (t) =>
              `${t.name} (${t.rows} rows): ${t.about}\n  columns: ${t.columns
                .map((c) => `${c.name} ${c.type}`)
                .join(", ")}\n  ${t.keys.join("\n  ")}`,
          )
          .join("\n\n");
        return {
          content: [
            {
              type: "text",
              text: `Every table has org_id, the company that owns the row.\n\n${text}`,
            },
          ],
          structuredContent: { tables },
        };
      } catch (error) {
        return databaseError("describe the database", error, { orgId });
      }
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description: `Not for charts, rankings or breakdowns: for revenue month by month, the best-selling products or the biggest customers ("top ten customers"), use get_sales_summary, which shows them as a chart; for how a period went, use show_sales_dashboard. Use this tool for the other questions these ready-made reports answer. Choose the closest one. If none fits, tell the user which reports exist; don't guess numbers. Don't name a currency or a target unless get_company_settings gave it.\n${choices(QUESTIONS)}`,
      inputSchema: z.strictObject({
        question: z.enum(QUESTION_NAMES).describe("The report to run."),
      }),
      outputSchema: z.object({
        question: z.enum(QUESTION_NAMES),
        about: z.string(),
        rows: z.array(row),
      }),
      annotations: READ_ONLY,
    },
    async ({ question }) => {
      try {
        const rows: Row[] = await db((query) => answerQuestion(query, orgId, question));
        if (!rows.length) {
          const tables = await db((query) => describeSchema(query, orgId));
          if (tables.every((table) => table.rows === 0)) {
            return { content: [{ type: "text", text: NO_DATA }], isError: true };
          }
        }
        const { asks: about } = QUESTIONS[question];
        return {
          content: [{ type: "text", text: `${about}\n${asTable(rows)}` }],
          structuredContent: { question, about, rows },
        };
      } catch (error) {
        return databaseError("answer that question", error, { orgId });
      }
    },
  );

  const nullableNumber = z.number().nullable();
  server.registerTool(
    "compare_designs",
    {
      title: "Why the old sales spreadsheet was wrong",
      description: `Use this, not a search, when the user asks why the old sales spreadsheet gave wrong answers, what was wrong with it, or why the sales data was restructured. The spreadsheet is in this server, not in a file or drive. Runs one question against both the original flat spreadsheet and the normalized tables, reports where the answers differ, and lists the spreadsheet's anomalies (for example one customer with two cities, and why). Use it when the user asks why the old spreadsheet was wrong or why the data was restructured.\n${choices(COMPARISONS)}`,
      inputSchema: z.strictObject({
        question: z.enum(COMPARISON_NAMES).describe("The question to ask both designs."),
      }),
      outputSchema: z.object({
        question: z.enum(COMPARISON_NAMES),
        totals: z.object({ flat: z.number(), normalized: z.number() }),
        differences: z.array(
          z.object({ label: z.string(), flat: nullableNumber, normalized: nullableNumber }),
        ),
        differenceCount: z.number(),
        anomalies: z.object({
          customersWithSeveralCities: z.array(row),
          rowsWithSeveralValuesInACell: z.object({
            rows: z.number(),
            example: z.string().nullable(),
          }),
          storedOnOnlyOneRow: z.array(row),
        }),
      }),
      annotations: READ_ONLY,
    },
    async ({ question }) => {
      try {
        const result = await db((query) => compareDesigns(query, orgId, question));
        if (result.totals.flat === 0 && result.totals.normalized === 0) {
          return { content: [{ type: "text", text: NO_DATA }], isError: true };
        }
        const { anomalies } = result;
        const text = [
          `${COMPARISONS[question].asks}`,
          `Totals: spreadsheet ${result.totals.flat}, normalized ${result.totals.normalized}.`,
          `${result.differenceCount} difference(s):\n${asTable(result.differences.map((d) => ({ ...d })))}`,
          `Customers typed with more than one city. The spreadsheet repeats the city on every row, so older rows kept the old one. The new design stores it once, taken from the newest order:\n${asTable(anomalies.customersWithSeveralCities)}`,
          `Rows with several values in one cell: ${anomalies.rowsWithSeveralValuesInACell.rows}, for example "${anomalies.rowsWithSeveralValuesInACell.example}".`,
          `On only one row, so deleting it would erase them:\n${asTable(anomalies.storedOnOnlyOneRow)}`,
        ].join("\n\n");
        return {
          content: [{ type: "text", text }],
          structuredContent: { question, ...result },
        };
      } catch (error) {
        return databaseError("compare the designs", error, { orgId });
      }
    },
  );
}
