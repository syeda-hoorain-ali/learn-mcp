**Live MCP URL:** https://learn-mcp-step-08.syeda-hoorain-ali.workers.dev/mcp

**Project defence video:** https://youtu.be/iDNi1td2LQA

# Step 08 notes

## In my words

The server can now search by meaning. Each company's policy rules are stored as numbers made by a model, in the same database as its sales. A question gets the nearest rules with their document and line. If nothing is close enough, the tool says the policies don't cover it.

## New tools

| Tool | What it does | Who |
| --- | --- | --- |
| `search_sales_policy` | Up to three rules that answer a question, with citations, or an abstention | Anyone |
| `find_products` | Products that match what you need, from their descriptions | Anyone |
| `add_policy_document` | Adds or replaces a policy document | Admins |

The tools from step 7 are still here.

## Retrieval results

Details are in [SEARCH.md](SEARCH.md).

- **Found in the top three:** 10 of 10 with `bge-m3`.
- **Abstained when it should:** 2 of 2.
- **Threshold:** 0.5 for policies, 0.6 for products.

## Screenshots

testuser1 owns an enterprise company and used Claude. testuser2 owns a shared company and used ChatGPT.

| File | App | Shows |
| --- | --- | --- |
| `claude.png` | Claude | Discount answer with its citation (10% limit), annual leave not covered, opened-item return rule |
| `claude-2.png` | Claude | Finds bubble wrap by meaning, and nothing for keeping vaccines cold |
| `claude-3.png` | Claude | An admin adds a delivery policy, after confirming the text |
| `claude-4.png` | Claude | The new policy is searched and cited |
| `chatgpt.png` | ChatGPT | The same questions get the other company's rules: no return for opened items, 5% limit |
| `chatgpt-2.png` | ChatGPT | Annual leave not covered, bubble wrap found, nothing for vaccines |
| `chatgpt-3.png` | ChatGPT | After the rule was tightened: 5% at most, and the owner can't approve more |

## What the question set doesn't check

It checks which rules come back, not what the model then says. In `chatgpt.png` the right rules were returned, but the answer suggests the owner's approval would allow 15% for a new customer. The rules limit a new customer to 5%, and don't say approval changes that. A person still has to read answers that matter.

I then added "No approval can raise this." to the distributor's discount rule and loaded it again. ChatGPT now answers that even the owner can't approve more (`chatgpt-3.png`), and the question set still scores 10 of 10 and 2 of 2.

## Run it locally

Needs Node.js 24 or later, a Neon branch and a Workers AI token. Run these inside `step-08-semantic-search-pgvector/`:

```bash
npm install
cp .dev.vars.example .dev.vars   # then fill in the values
npm run db:migrate:local         # sign-in tables
npm run neon:create-database     # the enterprise database
npm run neon:migrate             # both databases
npm run neon:connector           # writes .env for the Worker's connections
npm run neon:check               # confirms the safety rules on both
npm run dev                      # http://localhost:8787/mcp
```

`wrangler dev` runs the `AI` binding on your Cloudflare account, so it needs `npx wrangler login`.

For test accounts: `npm run tenant:set -- <email> enterprise --local`, then `npm run sales:seed -- <email> --local` and `npm run embed -- <email> retailer --local` (or `distributor`).

## Test it

```bash
npm test                 # includes the question set, with the test embedder
npm run typecheck
npm run eval:retrieval   # the question set with the real model
npm run eval:retrieval -- --test   # the same set with the test embedder, as CI runs it
```

## CI

`.github/workflows/step-08-retrieval.yml` (at the repo root, where GitHub reads it) runs `npm run eval:retrieval -- --test` and the typecheck on every push or pull request that touches this step. The test embedder needs no secrets or network. The run fails if fewer expected passages are found in the top three, or if an off-topic question stops abstaining.

## Reflection

- **What I learned:** finding the right rule isn't enough. The AI can still read it wrongly, so I have to check the answers too.
- **What was hard, and how I got past it:** ChatGPT suggested the owner could approve 15% for a new customer. The search was right but my rule was unclear, so I added "No approval can raise this" and tested again.
- **What I will learn next on my own:** combining search by meaning with exact word search, for things like product codes.

