**Live MCP URL:** https://learn-mcp-step-09.syeda-hoorain-ali5.workers.dev/mcp

Moved to a second Cloudflare account on 2026-12-08, to stay inside the free plan's limits. The screenshots show the earlier address, `syeda-hoorain-ali.workers.dev`; the code and data are the same.

# Step 09 notes

## In my words

The server now has screens. A tool can point to a small React page, which Claude or ChatGPT shows inside the chat in a locked frame. The tool's result fills the page, and buttons on it call tools back as the same signed-in user.

## The screens

| Screen | Tool | What you can do |
| --- | --- | --- |
| Orders table | `list_orders` | Read orders, sort by order, date, customer or total, load more |
| Sales chart | `get_sales_summary` | See bars by month, product or customer; switch revenue, units or orders |
| Order form | `open_order_form` (new, reads only) | Fill in an order, check it, then save it with `create_order` |

Each tool still returns text, so an app without screens keeps working. Only the standard MCP Apps APIs are used.

## Decisions

- **A separate tool opens the form.** `create_order` saves at once, so it can't be what opens an empty form.
- **One idempotency key per form.** The form sends the same `idempotency_key` on every save, so a double press or a retry can't record a second order.
- **Nothing is saved without a review step.** If the answer to a save is unclear, the form doesn't offer to save again.
- **No `<form>` element.** A host's frame may block form submission.
- **Pages load nothing from outside** and hold no company's data. Each is one HTML file of about 460 KB, mostly React and the MCP Apps library.

- **Sorting covers only the orders already loaded**, and the table says so while there are more.
- **Own dropdown in the shadcn style**, without adding that library or Tailwind. The browser's own list couldn't be styled.
- **Narrow screens:** the orders table scrolls sideways with the order number fixed, the chart puts each bar under its name, and the form stacks, with a bin icon to remove a line.

## Prompts that should each pick a screen

| Prompt | Expected screen |
| --- | --- |
| Show me my latest orders | Orders table |
| Chart my sales by month | Sales chart |
| Which products earn the most? Show a graph | Sales chart |
| I want to enter a new order | Order form |
| Open an order form for 3 of any one product | Order form, filled in ahead where the name matches |

## Tested in Claude and ChatGPT

testuser1 owns an enterprise company and used Claude. testuser2 owns a shared company and used ChatGPT. Tested on 2026-12-04 (UTC 2026-12-03).

| Check | Claude | ChatGPT |
| --- | --- | --- |
| The three screens appear | Yes | Yes |
| Dark theme is readable | Yes | Yes |
| The form fills in what the user already said | Not tried | Yes |
| The form saves an order after the review step | Yes | Yes |
| The order is recorded once | Yes | Yes |
| Each company's new order shows only in its own list | Yes | Yes |

Both new orders are numbered SO-1146, because each company counts its own orders.

## Differences between the apps

- **ChatGPT wrote the data out again** under the table and the form. Each result with a screen now asks the model not to repeat it. The screenshots were taken before that change.
- **After a save**, ChatGPT shows the note the form sends the model as a removable "Context" chip.
- **Claude labels the screen "Unverified"**, as it does for any custom connector.

## Screenshots

| File | Shows |
| --- | --- |
| `claude.png` | The orders table |
| `claude-2.png` | The sales chart by month |
| `claude-3.png` | The order form |
| `claude-4.png` | The review step |
| `claude-5.png` | The saved order at the top of the list |
| `chatgpt.png` | The orders table |
| `chatgpt-2.png` | The sales chart by product |
| `chatgpt-3.png` | The order form, filled in from the request |
| `chatgpt-4.png` | The saved order |
| `chatgpt-5.png` | The saved order at the top of the list |

## Run it locally

Needs Node.js 24 or later, a Neon branch and a Workers AI token. Run these inside `step-09-generative-ui-mcp-apps/`:

```bash
npm install
cp .dev.vars.example .dev.vars   # then fill in the values
npm run db:migrate:local         # sign-in tables
npm run neon:create-database     # the enterprise database
npm run neon:migrate             # both databases
npm run neon:connector           # writes .env for the Worker's connections
npm run neon:check               # confirms the safety rules on both
npm run dev                      # builds the screens, then http://localhost:8787/mcp
```

For test accounts: `npm run tenant:set -- <email> enterprise --local`, then `npm run sales:seed -- <email> --local` and `npm run embed -- <email> retailer --local` (or `distributor`).

## Look at the screens

`npm run preview:widgets`, then open http://127.0.0.1:4599. It uses made-up data, with no sign-in or database.

## Test it

```bash
npm test                 # builds the screens first
npm run typecheck
npm run eval:retrieval   # the question set with the real model
```

## Reflection

- **Learned:** An MCP tool can show a real screen in the chat, and that screen can call tools back.
- **Hard:** ChatGPT repeated the data under the screen. I noticed it while testing, and we changed the tool's reply to ask it not to. Getting the screens to feel right in a small frame was also hard, especially the table, scrolling and phones, so I checked them locally and fixed it.
- **Next:** Build a screen for one of my own projects.
