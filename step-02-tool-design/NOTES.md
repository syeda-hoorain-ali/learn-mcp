**Live MCP URL:** https://learn-mcp-step-02.syeda-hoorain-ali.workers.dev/mcp

# Step 02 notes

## What I built

A notes server for stockroom, running on cloudflare workers at `/mcp`. It has 4 tools: list_notes, get_note, create_note and delete_note. The notes are saved in workers KV.

## Choices I made

- Notes go in KV, not memory: another copy of the worker may answer the next call, and it can't see the first one's memory.
- Clear annotations: the two read tools are read-only, and only `delete_note` is marked destructive.
- Helpful errors: if a note isn't found, the error tells the model to call `list_notes`.
- A new or deleted note can take up to a minute to show correctly, because KV is eventually consistent.

I compared a badly designed tool with a good one in `TOOL-DESIGN.md`.

## Run it locally

Needs Node.js 24 or later. Run these inside `step-02-tool-design/`:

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

On Cloudflare account, first create a KV namespace with `npx wrangler kv namespace create learn-mcp-step-02-notes` and put its id in `wrangler.jsonc`.
