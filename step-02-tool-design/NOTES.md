**Live MCP URL:** https://learn-mcp-step-02.syeda-hoorain-ali5.workers.dev/mcp

Moved to a second Cloudflare account on 2026-12-08, to stay inside the free plan's limits. The screenshots show the earlier address, `syeda-hoorain-ali.workers.dev`; the code and data are the same.

# Step 02 notes

## In my words

This step was about writing tools that a model can use well. My notes server for Stockroom has four tools: `list_notes`, `get_note`, `create_note` and `delete_note`. The names, descriptions and error messages are written for the model, not for user. If a note isn't found, the error tells the model to call `list_notes`.

I keep the notes in Workers KV, not in the Worker's memory, because the next call can land on another copy of the Worker. I also learned that a new or deleted note can take up to a minute to show, because KV is eventually consistent.

## What I built

A notes server for stockroom, running on cloudflare workers at `/mcp`. It has 4 tools: list_notes, get_note, create_note and delete_note. The notes are saved in workers KV.

## Choices I made

- Notes go in KV, not memory: another copy of the worker may answer the next call, and it can't see the first one's memory.
- Clear annotations: the two read tools are read-only, and only `delete_note` is marked destructive.
- Helpful errors: if a note isn't found, the error tells the model to call `list_notes`.
- A new or deleted note can take up to a minute to show correctly, because KV is eventually consistent. So `create_note` answers with the whole saved note, and `create_note`, `delete_note` and `list_notes` all tell the model that a list straight after may not show the change yet, so it shouldn't list again to check.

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

## Reflection

- **Learned:** Annotations like `readOnlyHint` and `destructiveHint` tell the app how careful to be.
- **Hard:** KV is eventually consistent, so a new note can take a minute to appear. I wrote it down instead of hiding it.
- **Next:** Add sign-in so each person has their own notes.
