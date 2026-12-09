// The eval set: does the model choose the right tool and widget, and read the
// answer right? Two parts, both through the Claude API.
//
//   npm run evals                 both parts
//   npm run evals -- choice       part 1 only
//   npm run evals -- run          part 2 only
//   npm run evals:dashboard       both parts, on step 19's dashboard set
//   (any part with --set <file> runs another prompt file)
//
// Part 1, choice only: the tool definitions come from the server's tools/list and
// go to the Claude API as ordinary tools. Nothing runs. It checks which tool the
// model picks, the arguments, and the widget that tool is wired to.
// Part 2, a short live run: only prompts whose expected tool is read-only, with the
// server attached through the MCP connector, so the tools really run (no widgets
// are drawn through the API). It checks the tool that ran and, where a prompt has
// a "reading", what the final answer says, because a right policy search can still
// be read wrongly. Write tools never run: they are left out of the toolset.
//
// Needs in .dev.vars: ANTHROPIC_API_KEY, and either EVAL_MCP_TOKEN or
// EVAL_EMAIL + EVAL_PASSWORD (an ordinary user of the server). EVAL_MCP_URL
// defaults to the deployed step 21 server. It costs a little per run.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mintToken } from "./lib/eval-token.mjs";

try {
  process.loadEnvFile(".dev.vars");
} catch {}

const KEY = process.env.ANTHROPIC_API_KEY;
const MODEL = process.env.EVAL_MODEL ?? "claude-sonnet-5-5";
const URL_ = process.env.EVAL_MCP_URL ?? "https://learn-mcp-step-21.syeda-hoorain-ali.workers.dev/mcp";
const part = process.argv[2] ?? "both";
const PROTOCOL = "2026-07-28";
const SYSTEM =
  "You are Stockroom Inventory's assistant for a small distributor or retailer. Use the tools to answer the user's request. " +
  "Call the tool that best fits. If a tool needs a detail you don't have, make a sensible choice or ask.";

if (!KEY) {
  console.error("Put ANTHROPIC_API_KEY in .dev.vars (it is not committed).");
  process.exit(1);
}
const SET = process.argv.includes("--set") ? process.argv[process.argv.indexOf("--set") + 1] : "evals/prompts.json";
const prompts = JSON.parse(readFileSync(SET, "utf8"));
const setName = SET.replace(/^.*\//, "").replace(/\.json$/, "");
const token = process.env.EVAL_MCP_TOKEN ?? (await mintToken(URL_));

async function listTools() {
  const response = await fetch(URL_, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL,
      "mcp-method": "tools/list",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL,
          "io.modelcontextprotocol/clientInfo": { name: "evals", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  const text = await response.text();
  const body = text.startsWith("event:") || text.includes("\ndata:") ? text.match(/data: (.*)/)?.[1] : text;
  const tools = JSON.parse(body ?? "{}").result?.tools;
  if (!tools) throw new Error(`tools/list failed (${response.status}): ${text.slice(0, 200)}`);
  return tools;
}

async function claude(body, beta) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": KEY,
        "anthropic-version": "2023-06-01",
        ...(beta ? { "anthropic-beta": beta } : {}),
      },
      body: JSON.stringify(body),
    });
    if (response.status === 429 || response.status >= 500) {
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
      continue;
    }
    const json = await response.json();
    if (!response.ok) throw new Error(`${response.status}: ${json.error?.message ?? JSON.stringify(json)}`);
    return json;
  }
  throw new Error("The Claude API kept failing");
}

/** Runs `work` over the items, a few at a time. */
async function pool(items, work, size = 3) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await work(items[i]).catch((error) => ({ error: String(error.message ?? error) }));
      }
    }),
  );
  return out;
}

const tools = await listTools();
const byName = new Map(tools.map((t) => [t.name, t]));
const expected = (p) => (Array.isArray(p.expect.tool) ? p.expect.tool : [p.expect.tool]);
const widgetOf = (tool) => tool?._meta?.ui?.resourceUri ?? tool?._meta?.["ui/resourceUri"] ?? null;
const isSubset = (want, got) =>
  Object.entries(want ?? {}).every(([k, v]) => JSON.stringify(got?.[k]) === JSON.stringify(v));
const regex = (source) => {
  const flags = source.startsWith("(?i)") ? "i" : "";
  return new RegExp(source.replace(/^\(\?i\)/, ""), flags);
};

const results = { model: MODEL, at: new Date().toISOString(), server: URL_, choice: [], run: [] };

if (part === "both" || part === "choice") {
  console.log(`Part 1: ${prompts.length} prompts, choice only, ${tools.length} tools`);
  const defs = tools.map((t) => ({ name: t.name, description: t.description ?? "", input_schema: t.inputSchema }));
  results.choice = await pool(prompts, async (p) => {
    const reply = await claude({ model: MODEL, max_tokens: 1024, system: SYSTEM, tools: defs, messages: [{ role: "user", content: p.prompt }] });
    const use = reply.content.find((b) => b.type === "tool_use");
    const checks = {
      tool: !!use && expected(p).includes(use.name),
      // A prompt may accept more than one screen; null means no screen at all.
      widget: p.expect.widget === undefined || (!!use && [p.expect.widget].flat().includes(widgetOf(byName.get(use.name)))),
      args: !p.expect.args || (!!use && isSubset(p.expect.args, use.input)),
    };
    return { id: p.id, prompt: p.prompt, chose: use?.name ?? "(no tool)", expected: expected(p), checks, pass: Object.values(checks).every(Boolean) };
  });
}

if (part === "both" || part === "run") {
  const readOnly = new Set(tools.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name));
  const live = prompts.filter((p) => expected(p).every((n) => readOnly.has(n)));
  console.log(`Part 2: ${live.length} read-only prompts through the MCP connector`);
  // An allowlist: only read-only tools exist for the model in this run.
  const configs = Object.fromEntries([...readOnly].map((n) => [n, { enabled: true }]));
  results.run = await pool(
    live,
    async (p) => {
      const reply = await claude(
        {
          model: MODEL,
          max_tokens: 1500,
          system: SYSTEM,
          messages: [{ role: "user", content: p.prompt }],
          mcp_servers: [{ type: "url", url: URL_, name: "stockroom", authorization_token: token }],
          tools: [{ type: "mcp_toolset", mcp_server_name: "stockroom", default_config: { enabled: false }, configs }],
        },
        "mcp-client-2025-11-20",
      );
      const used = reply.content.filter((b) => b.type === "mcp_tool_use");
      const failed = reply.content.some((b) => b.type === "mcp_tool_result" && b.is_error);
      const answer = reply.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
      const toolOk = used.some((u) => expected(p).includes(u.name));
      const reading = p.reading;
      const readingOk = !reading || (reading.mustMatch.every((s) => regex(s).test(answer)) && !reading.mustNotMatch.some((s) => regex(s).test(answer)));
      return { id: p.id, prompt: p.prompt, called: used.map((u) => u.name), expected: expected(p), toolOk, toolFailed: failed, reading: reading ? readingOk : null, answer: answer.slice(0, 600), pass: toolOk && !failed && readingOk };
    },
    2,
  );
}

mkdirSync("evals/results", { recursive: true });
const stamp = results.at.slice(0, 10);
writeFileSync(`evals/results/${stamp}-${setName}-${part}.json`, JSON.stringify(results, null, 2));

const mark = (ok) => (ok === null ? "n/a" : ok ? "pass" : "FAIL");
const rows = [`# Eval results (${stamp})`, "", `Model: ${MODEL}. Server: ${URL_}`, ""];
if (results.choice.length) {
  rows.push("## Part 1: tool choice", "", "| # | Prompt | Chose | Expected | Tool | Widget | Args |", "| --- | --- | --- | --- | --- | --- | --- |");
  for (const r of results.choice) {
    if (r.error) rows.push(`| ? | error | ${r.error} | | | | |`);
    else rows.push(`| ${r.id} | ${r.prompt} | ${r.chose} | ${r.expected.join(" or ")} | ${mark(r.checks.tool)} | ${mark(r.checks.widget)} | ${mark(r.checks.args)} |`);
  }
  const ok = results.choice.filter((r) => r.pass).length;
  rows.push("", `**${ok} of ${results.choice.length} passed.**`, "");
}
if (results.run.length) {
  rows.push("## Part 2: live run, read-only", "", "| # | Prompt | Tools that ran | Tool | Reading | Result |", "| --- | --- | --- | --- | --- | --- |");
  for (const r of results.run) {
    if (r.error) rows.push(`| ? | error | ${r.error} | | | |`);
    else rows.push(`| ${r.id} | ${r.prompt} | ${r.called.join(", ") || "(none)"} | ${mark(r.toolOk)} | ${mark(r.reading)} | ${mark(r.pass)} |`);
  }
  const ok = results.run.filter((r) => r.pass).length;
  rows.push("", `**${ok} of ${results.run.length} passed.**`, "");
}
writeFileSync(`evals/results/${stamp}-${setName}-${part}.md`, rows.join("\n"));
console.log(rows.join("\n"));
// The release gate: CI blocks production if the pass rate falls below
// EVAL_MIN_PASS_RATE (0 to 1). Without it, every prompt must pass. The manual
// pass in step 17 got 28 of 30 in Claude, so CI sets 0.9.
const all = [...results.choice, ...results.run];
const rate = all.length ? all.filter((r) => r.pass).length / all.length : 0;
const min = Number(process.env.EVAL_MIN_PASS_RATE ?? 1);
console.log(`Pass rate ${(rate * 100).toFixed(1)}%, the gate is ${(min * 100).toFixed(0)}%.`);
process.exit(rate >= min ? 0 : 1);
