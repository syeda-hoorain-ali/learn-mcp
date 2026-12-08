**Live MCP URL:** https://learn-mcp-step-01.syeda-hoorain-ali5.workers.dev/mcp

Moved to a second Cloudflare account on 2026-12-08, to stay inside the free plan's limits. The screenshots show the earlier address, `syeda-hoorain-ali.workers.dev`; the code and data are the same.

# Step 01 notes

## In my words

I built a remote MCP server. It runs on Cloudflare Workers and has two tools: `greet` says hello and `get_time` tells the time in a time zone. Claude and ChatGPT can both call them, because the server follows the standard MCP rules and doesn't depend on one app.

The part I got stuck on was `timezone`. MCP Inspector rejected an empty value, so I made a missing, empty or blank time zone mean UTC and added tests for it.

## What I built

A small remote MCP server built using typescript and run on cloudflare worker, using streamable http at `/mcp`. It have 2 tools, greet and get_time. It works in claude, chatgpt, or any other ai assistant,

## Choices I made

- Older clients still work: I kept the handler's default stateless support for clients that use an earlier version of MCP than 2026-07-28.
- UTC by default.: A missing, empty or blank `timezone` all mean UTC. I got validation error while testing it in MCP Inspector, so I removed the minimum length and added tests.

## Run it locally

Needs Node.js 24 or later. Run these inside `step-01-hello-world/`:

```bash
npm install
npm run dev        # http://localhost:8787/mcp
```

To inspect it, keep that running and start the MCP Inspector in a second terminal:

```bash
npx @modelcontextprotocol/inspector
```

Choose **Streamable HTTP**, enter `http://localhost:8787/mcp` and connect.

## Test it

```bash
npm test           # runs in the Workers runtime
npm run typecheck  # generates Worker types, then checks them
```

## Deploy it

```bash
npx wrangler login
npx wrangler whoami   # check it is the right account
npm run deploy
```

A new Cloudflare account has to register a `workers.dev` subdomain before the first deploy.

## Reflection

- **Learned:** Tool inputs must be checked. The server can't trust what the model sends.
- **Hard:** MCP Inspector rejected an empty `timezone`. I made blank mean UTC and added tests.
- **Next:** Try another host to see how Workers differ.
