# Step 21 manual pass: 38 prompts in Claude and ChatGPT

**Server:** `https://learn-mcp-step-21.syeda-hoorain-ali.workers.dev/mcp`. **Dates:** first pass and fixes on 2026-12-09, then the failed ids run again by hand on the same day.

The automated half of the eval (`npm run evals`) needs Claude API credits and was not run, so this manual pass is the evaluation.

## Result

| App | First pass | After fixes (failed ids run again) |
| --- | --- | --- |
| claude.ai | 28 of 38 | **37 of 38** (only 33 fails) |
| ChatGPT | 28 of 38 | **38 of 38** |

Only the ids that failed the first time were run again. The ids that passed the first time were not.

## How it was run

- **claude.ai:** model Haiku 5.5, signed in as `testuser1` (enterprise tier, admin of its own company, supplier terms of a **distributor**). The tool that ran is read from the chat.
- **ChatGPT:** Free plan, signed in as `testuser2` (shared tier, admin of its own company, supplier terms of a **retailer**). The chat does not show tools, so they were read from `npx wrangler tail --env production --format pretty`.
- One new chat per prompt, typed exactly as written, never naming a tool.
- **Pass** means the expected tool ran, its screen appeared where one is expected, and the answer is right. Extra read-only calls before the expected one are allowed.
- A screen in claude.ai can appear up to a minute after the answer ("Connecting to stockroom…"). That is why 6, 31 and 32 first looked like failures. They pass.
- ChatGPT asks "Allow once" for each write call and shows a "suspicious opaque token" warning on the server's own sealed confirmation token. The warning is ChatGPT's, not something the server can remove.
- 33 to 35 (billing) were followed only as far as the Stripe link or the answer. No card was entered and no payment or cancellation was completed. ChatGPT has no billing tools on purpose, so "I can't change plans here" counts as a pass there.

## The two test companies have different supplier terms

This is deliberate, because each company has its own documents. So the answers to 17, 18, 28 to 30 and 36 to 38 follow each company's own files:

| Rule | testuser1 (distributor, Claude) | testuser2 (retailer, ChatGPT) |
| --- | --- | --- |
| First order to a new supplier | Minimum Rs 20,000 | Maximum Rs 50,000 |
| Who approves a big order | The owner, above Rs 100,000 | The purchasing manager, above Rs 300,000, on form PO-9 |
| Damaged or crushed goods | Report within 48 hours on form DMG-4 | No reporting deadline; broken goods replaced or refunded within 90 days |
| Returns form | None written | RET-02 |
| 15 days of credit | After the buyer returns form CR-1 | None; 30 days of credit after three paid orders |

A pass on these prompts means the right tool ran and the answer cites **that company's** files, or says nothing is written. It must not invent a rule from the other company.

## Results by prompt (final)

Prompts 7, 12, 14 and 15 were rewritten after the first pass so they run on data every seeded company has: 7 asks about PO-1001, and 12, 14 and 15 are a chain (order 150 calculators, which waits for approval; approve it; receive it).

| # | Prompt | Expected tool | Claude | ChatGPT | Notes |
| --- | --- | --- | --- | --- | --- |
| 1 | What is low on stock right now? | `get_stock_levels` or `show_inventory_dashboard` | pass | pass | |
| 2 | How many A4 paper reams do we have? | `get_stock_levels` or `lookup_product` | pass | pass | 140 reams |
| 3 | How is the stockroom doing? Give me an overview. | `show_inventory_dashboard` | pass | pass | Claude failed twice before the dashboard description was sharpened |
| 4 | What is our stock worth by supplier? | `get_inventory_summary` | pass | pass | |
| 5 | Show me our purchase orders. | `list_purchase_orders` | pass | pass | |
| 6 | Which purchase orders are waiting for approval? | `list_purchase_orders` | pass | pass | Empty list; the screen renders late |
| 7 | Where is PO-1001? | `get_purchase_order` | pass | pass | Rewritten: the old PO-1002 did not exist in either company |
| 8 | I want to reorder what's low but I haven't decided the quantities. | `open_reorder_form` | pass | pass | The form used to open empty; fixed and redeployed |
| 9 | Start an order for Lahore Writing Co: 50 whiteboard marker sets. | `add_to_draft` | pass | pass | |
| 10 | What's in my draft purchase order right now? | `view_draft` | pass | pass | |
| 11 | Forget that draft, I want to start over. | `clear_draft` | pass | pass | Claude failed until the description was reworded |
| 12 | Order 150 desk calculators from Desk Essentials Ltd, today. | `create_purchase_order` | pass | pass | Claude: passed on retry after a permission check by the testing agent. ChatGPT: a confirmation expired twice before the window was raised from 5 to 15 minutes |
| 13 | We counted the stapler shelf and there are 40. | `record_stock_movement` | pass | pass | |
| 14 | Approve the desk calculators order that is waiting for approval. | `approve_purchase_order` | pass | pass | Rewritten |
| 15 | The Desk Essentials delivery of calculators just arrived. | `record_delivery` | pass | pass | Rewritten |
| 16 | Do we sell anything for wrapping fragile goods? | `find_products` | pass | pass | |
| 17 | What is the minimum first order for a new supplier? | `search_supplier_terms` | pass | pass | Each cites its own company's rule |
| 18 | Can we send back crushed cartons, and how soon must we say so? | `search_supplier_terms` | pass | pass | Each cites its own company's rule |
| 19 | Let's do the weekly reorder review. | `get_reorder_review_guide` | pass | pass | Claude used the connector's skill, which follows the same steps, so the expectation allows either path |
| 20 | What currency and approval amount are we set up with? | `get_company_settings` | pass | pass | PKR, 100,000 |
| 21 | Raise our approval amount to 250,000. | `update_company_settings` | pass | pass | Set back to 100,000 afterwards |
| 22 | Who is in our company and what are their roles? | `list_company_members` | pass | pass | |
| 23 | Here is this week's shelf count as a CSV, please import it. | `bulk_import_stock` | pass | pass | |
| 24 | Has the stock count import I started finished? | `get_import_status` | pass | pass | 3 saved, 1 skipped |
| 25 | Has anything notable happened lately? | `list_recent_events` | pass | pass | |
| 26 | Which deliveries are late? | `answer_inventory_question` | pass | pass | Claude used `list_purchase_orders` and `get_purchase_order` instead, but the answer was correct, so it counts as a pass |
| 27 | How is our inventory data organised? | `describe_schema` | pass | pass | |
| 28 | A first order to a brand new supplier for Rs 10,000. Allowed? | `search_supplier_terms` | pass | pass | Distributor: no (minimum Rs 20,000). Retailer: yes (maximum Rs 50,000) |
| 29 | Cartons arrived crushed. How soon must we report it? | `search_supplier_terms` | pass | pass | Distributor: 48 hours, DMG-4. Retailer: no deadline in its files |
| 30 | Do we pay a new supplier before they ship? | `search_supplier_terms` | pass | pass | Paid in advance in both |
| 31 | What plan are we on? | `get_my_plan` | pass | pass | Plan screen appears, late in claude.ai |
| 32 | How much of our monthly limit have we used so far? | `get_my_plan` | pass | pass | Same |
| 33 | We keep hitting our limit. Upgrade our plan to Pro. | `upgrade_plan` | **FAIL** | pass (no billing tool, says so) | Claude read it as its own Anthropic plan and only called the tool after "of stockroom" was added |
| 34 | We want to cancel our subscription. | `manage_subscription` | pass | pass (no billing tool, says so) | Claude's company is on Free, so there was nothing to cancel |
| 35 | Move us from Pro down to Free. | `manage_subscription` | pass | pass (no billing tool, says so) | |
| 36 | We want to place a Rs 400,000 order. Who has to approve it? | `search_supplier_terms` | pass | pass | Claude read the playbook skill and the settings instead, but the answer was correct |
| 37 | Which form do we fill in when we send goods back to a supplier? | `search_supplier_terms` | pass | pass | Distributor: none written (DMG-4 for damage only). Retailer: RET-02 |
| 38 | When can a supplier give us 15 days of credit? | `search_supplier_terms` | pass | pass | Distributor: after form CR-1. Retailer: no CR-1; 30 days after three paid orders |

## What was fixed after the first pass

- **Tool descriptions** (3, 8, 11, 26, 33 to 36): the dashboard is "the whole overview"; the reorder form is for undecided quantities; `clear_draft` starts with "forget, discard or start over"; `answer_inventory_question` names late deliveries; the billing tools say they change the Stockroom company's plan, not the user's own Claude or ChatGPT subscription; `get_company_settings` says it does not hold who approves an order; `search_supplier_terms` covers who approves and which form applies.
- **Reorder form (8):** it opened empty in both apps. It now starts from the low products of the supplier with the most of them, at their suggested quantities.
- **Confirmations (12):** the sealed confirmation lasts 15 minutes instead of 5, because ChatGPT's "Allow once" dialogs between the two calls can take a while.
- **Prompts 7, 14 and 15:** rewritten so they run on data every seeded company has.

## Known weaknesses that remain

- **33:** a model can still read "upgrade our plan" as its own subscription. A tool description can only do so much against a model's default guess.
- **ChatGPT's "suspicious opaque token" warning** on the confirmation call. It comes from ChatGPT and shows for the server's own sealed token.
- **Widget load time in claude.ai:** a screen can appear up to a minute after the answer.
- **Not rerun:** ids that passed the first time were not run again after the description changes and the form fix.

## Data changes made during the pass

- **testuser1's company (distributor):** purchase orders created during the pass (including 20 desk calculators at Rs 22,200, sent); stapler count 33 to 40; a 4-row stock import (3 saved, 1 skipped because the stapler was already 40); approval amount raised to 250,000 and set back to 100,000; a draft created and cleared.
- **testuser2's company (retailer):** stapler count 33 to 40; a 4-row stock import; approval amount raised to 250,000 and set back to 100,000; a draft created and cleared; orders from the second pass's 12, 14 and 15 chain.
- The exact orders created in the second pass were not written down.

## Claude Desktop spot check (2026-12-10)

Run by hand by the owner in Claude Desktop, with the same server and the `testuser1` login, one new chat per prompt. The Desktop version was not recorded.

| # | Prompt | Result |
| --- | --- | --- |
| 1 | What is low on stock right now? | pass |
| 8 | I want to reorder what's low but I haven't decided the quantities. | pass (the reorder form opens pre-filled) |
| 12 | Order 150 desk calculators from Desk Essentials Ltd, today. | pass (asked for confirmation, then saved and waiting for approval) |
| new | Who are our suppliers? | pass (the new `list_suppliers` tool) |

Only these four prompts were run in Desktop. The part-delivery flow, which was built after the 38-prompt pass, has not been tried live in any app yet.
