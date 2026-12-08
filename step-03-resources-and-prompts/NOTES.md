**Live MCP URL:** https://learn-mcp-step-03.syeda-hoorain-ali5.workers.dev/mcp

Moved to a second Cloudflare account on 2026-12-08, to stay inside the free plan's limits. The screenshots show the earlier address, `syeda-hoorain-ali.workers.dev`; the code and data are the same.

# Step 03 notes

## In my words

Until now the server only had tools. Now it has all three MCP parts: tools, resources and a prompt. The difference is who chooses. The model picks a tool, and only the user picks a resource `note://{id}` or a prompt `summarize_notes`.

Claude showed my resources and the prompt, but ChatGPT only showed the four tools. That is why prompts are used rarely, and why step 10 teaches skills for reusable steps instead.

## What I built

The notes server from step 2, now with all three MCP primitives: 4 tools, each note as a `note://{id}` resource, and one prompt called `summarize_notes` with an optional `tag` (the note type).

## Tool, resource or prompt?

| Feature | Type | Who chooses it | Why |
| --- | --- | --- | --- |
| `list_notes`, `get_note` | Tool | The model | It can look up notes when a question needs them |
| `create_note`, `delete_note` | Tool | The model | They change data, so they are actions |
| `note://{id}` | Resource | User | It attach the exact note that user want the model to read |
| `summarize_notes` | Prompt | User | It is a ready-made request that user pick from a menu |

## Client support I saw

- **Claude:** shows the prompt and the resources. A note saved after connecting only appeared after I disconnected and reconnected the connector.
- **ChatGPT:** it reported only the 4 tools, with no resources or prompts advertised to it. The tools still work there. On 2026-12-07 OpenAI's pages on [building an MCP server](https://developers.openai.com/plugins/build/mcp-server) and [using MCP](https://developers.openai.com/api/docs/mcp/) described tools, but did not mention MCP resources or prompts, so I treat them as not shown to ChatGPT rather than as impossible.

My server sends `ttlMs: 0` with the resource list and a list-changed notice when a note is created or deleted. The notice only reaches clients listening on the same Worker copy, so it is best-effort: a client should read `resources/list` again when it needs the current notes, not wait for the notice. The note resource's description says so, and `create_note` and `delete_note` say a change can take up to a minute to show in `list_notes` and `resources/list`.

## Why MCP prompts are rarely used

A person has to find the prompt in a menu and run it, the model can't start it, and not every client shows prompts.

A skill served over MCP (step 10) is different:

- **Who picks it:** the model can pick it when the task matches its description.
- **When it loads:** the full instructions load only when needed.
- **Across clients:** it is meant to work without a prompt menu, but client support for Skills over MCP is still rolling out.

## Run it locally

Needs Node.js 24 or later. Run these inside `step-03-resources-and-prompts/`:

```bash
npm install
npm run dev        # http://localhost:8787/mcp
```

To inspect it, run `npx @modelcontextprotocol/inspector` in a second terminal, choose **Streamable HTTP** and connect to `http://localhost:8787/mcp`.

## Test it

```bash
npm test
npm run typecheck
```

## Deploy it

```bash
npx wrangler login
npm run deploy
```

On Cloudflare account, first create a KV namespace with `npx wrangler kv namespace create learn-mcp-step-03-notes` and put its id in `wrangler.jsonc`.

## Reflection

- **Learned:** Why prompts are rarely used. The model can't start one, and not every app shows them.
- **Hard:** A new note only appeared in Claude after I reconnected. The list-changed notice only reaches the same Worker copy.
- **Next:** Find out how apps refresh their resource lists.
