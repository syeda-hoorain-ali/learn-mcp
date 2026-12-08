**Live MCP URL:** https://learn-mcp-step-15.syeda-hoorain-ali6.workers.dev/mcp

# Step 15 notes

## In my words

The server can now tell an app that something happened. When an order is saved, it records an `order.created` event, and when the month's sales reach the company's target, it records a `sales.threshold_reached` event. An app can read them with poll, a push connection or a signed webhook, and each company only ever sees its own events. Because Claude and my free ChatGPT can't receive Events yet, I also added a plain tool, `list_recent_events`, so they can ask what is new.

## Where it runs

On the second free Cloudflare account, like steps 11 to 14. It is deployed from my computer with `npm run deploy`, not by Workers Builds. The database is a `step-15` branch in the Neon project I made for step 14.

## What this step adds

| Piece | Where | What it does |
| --- | --- | --- |
| Two events | `src/events/types.ts` | `order.created` and `sales.threshold_reached`, each documented with its payload |
| Outbox | `db/migrations/013_events.sql`, `src/events/outbox.ts` | Each event is saved in the same transaction as the order that caused it |
| Publishing and delivery | `src/events/publish.ts` | A queue sends events to subscribers, one message for each delivery |
| Events methods | `src/events/register.ts` | `events/list`, `poll`, `stream`, `subscribe` and `unsubscribe` |
| Webhook safety | `src/events/webhook.ts` | Address checks, a challenge, and signed requests |
| `list_recent_events` | `src/tools/events.ts` | The same events for apps without the extension |
| `monthly_sales_target` | company settings | Admins set it. 0 means no target |

## The events

| Event | Carries | When |
| --- | --- | --- |
| `order.created` | Order number, date, customer name, total, currency | `create_order` or `submit_draft` saves an order |
| `sales.threshold_reached` | Month, total, target, currency | The current month's sales (UTC) first reach the target. Once for a month and target |

No email, address or order lines travel in an event. The customer name is text someone typed, so the tool tells the model to treat it as data, never as instructions.

Bulk imports load past orders, so they raise no `order.created`. They can still raise the target event.

## How an event is never lost or repeated

- **Outbox:** a rolled-back order leaves no event, and a saved order always has one.
- **Safety message:** a delayed queue message is sent before saving. If sending right after the commit fails, that one finds the event. A timer every minute would have kept my free Neon database awake all day.
- **Stable ID:** each event keeps its `eventId` on every delivery, and each subscription remembers what it was sent.
- **Target:** the database allows one target event for each month and target.
- **Order:** events are numbered within one company, and the number is the cursor.

## Where subscriptions and threshold state live

Webhook subscriptions are in each user's `UserState` Durable Object. Whether a month already reached its target is in Neon, in the same transaction as the order, and each subscription also remembers the last target it was told of.

| | In each user's object (chosen) | One object for each company |
| --- | --- | --- |
| Sending a company-wide event | Must ask every member's object | One place to ask |
| Removing a user | Their subscriptions are only theirs, and they are no longer in the member list | Must find and delete their entries |
| One busy object | No | Holds every member's subscriptions |

Asking every member is fine for small companies. Publishing reads at most 200 members, so a larger company would need the other design.

## From an event to an action

1. A manager asks whether the target was reached.
2. The model calls `list_recent_events` and finds `sales.threshold_reached`.
3. The tool's description tells it to offer the year's sales report, and to start one only if the user agrees.
4. If they agree, `generate_sales_report` or `start_sales_report` runs and the report screen follows it.

For `order.created`, the model is pointed to `list_orders`, which shows the orders screen. In my Claude test it did steps 1 to 3 and asked, "Would you like me to start this year's sales report?" I did not start it in that test.

## Client support, as of 2026-12-06

The [support matrix](https://modelcontextprotocol.io/extensions/client-matrix) lists **webhook** Events for ChatGPT and nothing for Claude on the web, Claude Desktop or Claude Code.

| App | What I used | Result |
| --- | --- | --- |
| Claude (web) | `list_recent_events` | Worked |
| ChatGPT (free plan) | `list_recent_events` | Worked |

I did not try webhook Events in ChatGPT: [OpenAI's guide](https://developers.openai.com/plugins/build/mcp-events) offers them in Work chats, and I use the free plan. Poll, push and webhook are checked by automated tests only.

ChatGPT follows an earlier draft: it reads a plain `events` capability, while the final specification names `io.modelcontextprotocol/events`. The server announces both.

## Why there are two ways to start a report

`generate_sales_report` and `start_sales_report` start the same report, so they overlap on purpose. The README keeps `start_sales_report` as the fallback for apps without MCP Tasks, such as my Claude and ChatGPT tests. `generate_sales_report` answers with a task in apps that support them, and can cover several years only after the user confirms. Both call the same `reports.start`, and both say so in their descriptions, so a model picks one by what the app supports and never calls both.

## Fixes carried forward from steps 6 to 10

On 2026-12-08 I brought the later fixes from steps 6 to 10 into this step:

- **Orders can be retried safely (step 6).** `create_order` needs an `idempotency_key`. A retry with the same key and order returns the order already saved, the same key with a different order is refused, and a key belongs to one company only (migration `090_order_idempotency.sql`, numbered high so this step's own migrations still sort before it). `submit_draft` keeps using the draft's id the same way.
- **One key per order form (step 9).** The form sends the same key on every save, so a double press can't record a second order.
- **Settings cache (step 7).** An update writes the new values into KV instead of deleting the copy, and a copy lasts at most 60 seconds. The tool's answer says other connections may see the old settings for up to a minute.
- **Answer checks (step 8).** The question set has 14 questions, and 7 also check that the rules given to the model hold the facts the right answer needs. The distributor's new-customer discount now says "No approval can raise this", and the `search_sales_policy` description says a narrower rule wins and a no-approval rule can't be raised.

## Tests

On 2026-12-08, after the fixes above: typecheck passes, 237 tests in the Workers runtime and 110 database tests. The cross-tenant suite also sends the same `create_order` twice at once and checks that one order is saved.

`test/tenancy/events.test.ts` runs the real server against real Postgres, with the queue and the subscriber's address stood in for.

```
npx vitest run test/tenancy/events.test.ts
```

The whole suite (`npm test`) uses one worker, set in `vitest.config.ts`, because the tests share one real Postgres.

It covers: another company's events by tool, poll, webhook and a forged queue message; a duplicate delivery; a rolled-back order; a lost send; a removed user, also with a push connection open; unsafe addresses, redirects and a failed challenge; and the subscription limit.

While building this I fixed a fault it would have caused: the daily cleanup of an old draft order emptied the whole `UserState` object, which would have deleted subscriptions too.

## Tested in Claude and ChatGPT

Each company set a target of 5,000 and made orders of 1,590 and 4,770. Each saw two `order.created` events, and one target event at 6,360 only after the second order.

- **Claude** (enterprise company) showed no events at the start, although ChatGPT's company already had three. It then showed only its own orders, for Bismillah Stationers.
- **ChatGPT** (shared company) showed its own orders, for Al-Noor General Store. It also said the earlier target was 900,000 PKR, which was wrong: there was none, and the server sends no earlier value.

Both companies have orders numbered SO-1146 and SO-1147, because each company numbers its own.

## Screenshots

| File | Shows |
| --- | --- |
| `claude.png` | The target event and both orders, then the offer of a report |
| `claude-2.png` | No events at the start, then the target set |
| `claude-3.png` | The first order and its event |
| `chatgpt.png` | The target event and both orders |
| `chatgpt-2.png` | The target set, with the wrong earlier value, and the first order |
| `chatgpt-3.png` | The first order saved |
| `chatgpt-4.png` | Its event |
| `chatgpt-5.png` | The second order saved |
| `chatgpt-6.png` | The target reached |

## Limits

- A Worker can check which addresses a host name points to just before calling, but can't force the connection to that address.
- A webhook subscription lasts at most a day, until the app refreshes it. At most 10 for each user.
- A push connection closes after about a minute, and the app reconnects with its cursor.
- A delivery that keeps failing is set aside in the dead-letter queue. The event stays readable by poll and by the tool.
- Setting a target below the month's sales raises the event at the next order, not at once.

## Project defence

Video link: https://youtu.be/Cb2AwWSbRnk

## Reflection

- **Learned:** Events let an app hear about changes, but a plain tool like `list_recent_events` is still needed while support is rolling out.
- **Hard:** Neither of my apps could receive Events live, so I used the fallback tool and relied on tests for poll, push and webhook.
- **Next:** I want to try a real webhook subscription when I have an app that supports it.
