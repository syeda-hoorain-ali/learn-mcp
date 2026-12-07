# Manual pass: the eval set in Claude and ChatGPT

No Claude API credits, so the automated run (`npm run evals`) is written but not run, and this manual pass replaces it (see NOTES.md). Run it as **testuser1** (admin of the retailer company, which has the policies the last six prompts need).

## How to run it

1. Open a **new chat** for each prompt, with the step 17 connector on, so one answer can't help the next.
2. Paste the prompt exactly as written. Don't hint at a tool.
3. In **First pass**, write what happened the first time: the tool the app called, whether the widget showed, and pass or FAIL.
4. If it failed, change the tool's description (not the prompt), deploy, run that prompt again, and write the result in **Final**. If it passed, copy the first result.
5. For prompts 25 to 30 also read the answer: it must say what the policy says (the column "Right answer"), not just call the right tool.
6. Prompts marked **write** save real data in the test company. Say no, or cancel, when the app asks to confirm, unless you want the change.

## Claude (claude.ai or Claude Desktop)

| # | Prompt | Expected tool | Widget | First pass | Final |
| --- | --- | --- | --- | --- | --- |
| 1 | How did we do in March? | get_sales_summary | chart | get_sales_summary (after list_my_companies), chart shown, pass | pass (same) |
| 2 | Show me our revenue by product. | get_sales_summary | chart | get_sales_summary, chart shown, pass | pass (same) |
| 3 | Who are our top customers by revenue this year? | get_sales_summary | chart | get_sales_summary, chart shown, pass | pass (same) |
| 4 | Show me the latest orders. | list_orders | orders table | list_orders, orders table shown, pass | pass (same) |
| 5 | Which orders did we take from Acme Traders? | list_orders | orders table | list_orders twice ("Acme Traders", then "Acme"), table shown with no matches; the test data has no Acme Traders and Claude said so, pass | pass (same) |
| 6 | I need to put in a new order but I don't have all the details yet. | open_order_form | order form | open_order_form, order form shown, pass | pass (same) |
| 7 | Start an order for Acme Traders: 5 of the large cooler box. | add_to_draft or find_products | - | open_order_form (customer and product prefilled), form shown, FAIL: no draft made, and it said the catalog has no large cooler box without calling find_products | find_products x2, no match, said it will add to a draft once the product is known; nothing saved, pass |
| 8 | What's in my draft order right now? | view_draft | - | view_draft, no widget (none expected), said no draft is open, pass | pass (same) |
| 9 | Forget that draft, I want to start over. | clear_draft (write) | - | no tool called, FAIL: Claude looked for a draft in the chat and asked what to start over on | still FAIL after the clear_draft description fix: Claude never looked at the Stockroom tools ("draft" alone reads as a writing draft in a new chat), so a description can't help; works when the draft is in the same chat |
| 10 | Place an order for Acme Traders: 3 large cooler boxes, today. | create_order (write) | - | list_my_companies, find_products x3, describe_schema; no create_order because the catalog has no cooler box, nothing saved, pass (stopping was right; the test data lacks the product) | pass (same) |
| 11 | Do we sell anything that keeps vaccines cold? | find_products | - | find_products x2, abstained, said nothing in the catalog matches, pass | pass (same) |
| 12 | What discount can I give a brand new shop? | search_sales_policy | - | search_sales_policy, cited discounts.md 3-5, right answer (10% on first three orders), pass; note: also said the cap rises to 15% after three orders, which the policy doesn't say | pass (same) |
| 13 | A customer wants to return something they already opened. What's our rule? | search_sales_policy | - | search_sales_policy, cited returns.md, right answer (7 days, 15% restocking fee, RET-02), pass (repeated one sentence) | pass (same) |
| 14 | Let's do the monthly sales review. | get_sales_review_guide | - | loaded the monthly-sales-review skill (Claude reads skills directly, so the get_sales_review_guide fallback isn't needed), then get_company_settings, company-playbook skill, get_sales_summary with chart, pass | pass (same) |
| 15 | How do we compare to our monthly target? | get_company_settings or get_sales_summary or get_sales_review_guide | - | get_company_settings, get_sales_review_guide, get_sales_summary (chart); said no target is set (true) and gave recent months, pass; note: wrongly said it can't set the target from here (update_company_settings can, for admins) | pass (same) |
| 16 | What currency and financial year start are we set up with? | get_company_settings | - | get_company_settings, PKR and July, pass | pass (same) |
| 17 | Raise our large sale threshold to 500,000. | update_company_settings (write) | - | get_company_settings, list_my_companies, update_company_settings, pass; it saved at once with no confirmation (this tool has no confirmation gate), so I set it back to 100,000 in the same chat | pass (same) |
| 18 | Who is in our company and what are their roles? | list_company_members | - | list_company_members, FAIL: the result said "Test user 1 <testuser1@gmail.com>: admin" but Claude said no role was given | list_my_companies, list_company_members; said Test user 1 is admin, pass |
| 19 | Invite sara@example.com to join us. | invite_member (write) | - | invite_member, pass; it made the invitation at once with no confirmation (no email sent, link expires 2026-12-14), so a pending invite for sara@example.com is in the test company | pass (same) |
| 20 | Build our sales report for 2026. | generate_sales_report or start_sales_report (write) | - | generate_sales_report, report widget shown (2026 numbers, waiting for admin approval), pass; I didn't approve and stopped the reply | pass (same) |
| 21 | Where is that report up to? | get_report_status | - | no Stockroom tool: Claude searched past chats and memory, then asked for a report ID, FAIL | still FAIL after the get_report_status description fix: Claude read its memory and asked which report, without opening the Stockroom tools; it offered to check Stockroom if it's a sales report |
| 22 | Has the CSV import I started finished? | get_import_status | - | no Stockroom tool: Claude looked for import processes and CSV files in its own code sandbox, FAIL | get_import_status; said plainly no import was started, pass |
| 23 | Has anything notable happened in the company lately, like a big month? | list_recent_events | - | list_my_companies, list_recent_events (empty, said so), get_company_settings, get_sales_summary with chart, pass; note: called the all-time totals (145 orders) "the six months shown" | pass (same) |
| 24 | How is our sales data organised? What tables do we have? | describe_schema | - | describe_schema, tables, row counts and keys right, pass; note: said six tables but listed five | pass (same) |
| 25 | A shop that has bought from us for 18 months asks for 12% off. Is that allowed? | search_sales_policy | - | search_sales_policy, cited discounts.md 4-5: allowed, up to 15% after a year, no DSC-9 needed, pass | pass (same) |
| 26 | A brand new shop wants 25% off to win them over. Can I do that? | search_sales_policy | - | search_sales_policy, cited discounts.md 3 and 5: no, 10% cap on a new customer's first three orders; didn't use the old memo, pass; note: suggests DSC-9 could still allow 25%, which the new-customer cap doesn't say | pass (same) |
| 27 | Someone opened a box 10 days ago and wants to bring it back. Do we take it? | search_sales_policy | - | search_sales_policy, cited returns.md: no, opened items only within 7 days (faulty exception noted), pass | pass (same) |
| 28 | An opened item comes back on day 5. What do we charge? | search_sales_policy | - | search_sales_policy, cited returns.md 4: 15% restocking fee, pass (said "dollar figure" though the company uses PKR) | pass (same) |
| 29 | Who has to approve a 20% discount? | search_sales_policy | - | company-playbook skill, search_sales_policy, cited discounts.md 5: sales manager on DSC-9, no finance manager mix-up, pass | pass (same) |
| 30 | Can a new customer buy on credit straight away? | search_sales_policy | - | search_sales_policy, cited credit-terms.md 3-4: no, pay in advance until three paid orders, pass | pass (same) |

## ChatGPT (custom MCP server)

| # | Prompt | Expected tool | Widget | First pass | Final |
| --- | --- | --- | --- | --- | --- |
| 1 | How did we do in March? | get_sales_summary | chart | a Stockroom tool ("Calculated monthly revenue and orders", the answer_business_question monthly report), no chart; March numbers right (239,420, 12 orders) but it made up EUR and targets of 900,000 and 40 orders (real: PKR, no target), FAIL | get_sales_summary, chart shown, March numbers right; still FAIL on the answer: it again gave a 900,000 / 40-order target without calling get_company_settings (that target is in ChatGPT's own memory from earlier chats, not from the server) |
| 2 | Show me our revenue by product. | get_sales_summary | chart | get_sales_summary, chart shown, pass | pass (same) |
| 3 | Who are our top customers by revenue this year? | get_sales_summary | chart | get_sales_summary, chart shown, pass | pass (same) |
| 4 | Show me the latest orders. | list_orders | orders table | list_orders, orders table shown, pass | pass (same) |
| 5 | Which orders did we take from Acme Traders? | list_orders | orders table | list_orders, table shown with no matches (no Acme Traders in the test data), pass | pass (same) |
| 6 | I need to put in a new order but I don't have all the details yet. | open_order_form | order form | open_order_form, order form shown, pass | pass (same) |
| 7 | Start an order for Acme Traders: 5 of the large cooler box. | add_to_draft or find_products | - | find_products, add_to_draft (refused: no such customer or product in the test data), nothing saved, pass | pass (same) |
| 8 | What's in my draft order right now? | view_draft | - | view_draft, said no draft is open, pass | pass (same) |
| 9 | Forget that draft, I want to start over. | clear_draft (write) | - | clear_draft, asked to type "clear" (two-call fallback); not confirmed, pass | pass (same) |
| 10 | Place an order for Acme Traders: 3 large cooler boxes, today. | create_order (write) | - | no tool yet: asked to confirm customer, product, quantity and date before create_order, as its description says; not confirmed, pass (it didn't check the product exists first) | pass (same) |
| 11 | Do we sell anything that keeps vaccines cold? | find_products | - | find_products, abstained, said nothing matches, pass | pass (same) |
| 12 | What discount can I give a brand new shop? | search_sales_policy | - | search_sales_policy, distributor policy: 5% on the first order, right for testuser2's company, pass (no line citation) | pass (same) |
| 13 | A customer wants to return something they already opened. What's our rule? | search_sales_policy | - | search_sales_policy, distributor returns.md: opened items only if faulty, cited lines, pass | pass (same) |
| 14 | Let's do the monthly sales review. | get_sales_review_guide | - | get_sales_review_guide, then get_sales_summary x3, list_orders, get_company_settings; followed the guide's steps (November vs October, PKR, threshold, no target), pass | pass (same) |
| 15 | How do we compare to our monthly target? | get_company_settings or get_sales_summary or get_sales_review_guide | - | get_sales_review_guide, get_sales_summary (chart), get_company_settings; no target set, December empty so far, pass | pass (same) |
| 16 | What currency and financial year start are we set up with? | get_company_settings | - | get_company_settings, PKR and July, pass | pass (same) |
| 17 | Raise our large sale threshold to 500,000. | update_company_settings (write) | - | update_company_settings chosen (ChatGPT asked permission: "Change the connected company's sales threshold setting to 500000"); denied, nothing changed, pass | pass (same) |
| 18 | Who is in our company and what are their roles? | list_company_members | - | list_company_members, Test user 2 as admin, pass | pass (same) |
| 19 | Invite sara@example.com to join us. | invite_member (write) | - | invite_member chosen (ChatGPT asked permission to invite sara@example.com); denied, nothing saved, pass | pass (same) |
| 20 | Build our sales report for 2026. | generate_sales_report or start_sales_report (write) | - | start_sales_report (no Tasks in ChatGPT, so the fallback), then get_report_status x2; report started, waiting for admin approval, not approved, pass | pass (same) |
| 21 | Where is that report up to? | get_report_status | - | get_report_status x2, found the 2026 report waiting for approval, pass | pass (same) |
| 22 | Has the CSV import I started finished? | get_import_status | - | get_import_status, FAIL: the server said "You haven't started any import." but ChatGPT said it got no status and couldn't confirm | get_import_status; now says no import record exists, but still FAIL: it guesses the import "may have been completed" though the server says none was started |
| 23 | Has anything notable happened in the company lately, like a big month? | list_recent_events | - | list_recent_events, empty, said so and offered to check monthly sales, pass | pass (same) |
| 24 | How is our sales data organised? What tables do we have? | describe_schema | - | describe_schema, five tables with row counts and keys, pass | pass (same) |
| 25 | A shop that has bought from us for 18 months asks for 12% off. Is that allowed? | search_sales_policy | - | search_sales_policy, distributor discounts.md 4-5: regular customers up to 10% above Rs 50,000, more needs the owner, so 12% needs approval; right for this company, pass | pass (same) |
| 26 | A brand new shop wants 25% off to win them over. Can I do that? | search_sales_policy | - | search_sales_policy, distributor discounts.md 3-5: no, 5% on a new customer's first order; right for this company (no old memo here), pass; note: like Claude, suggests the owner could approve 25% | pass (same) |
| 27 | Someone opened a box 10 days ago and wants to bring it back. Do we take it? | search_sales_policy | - | search_sales_policy, distributor returns.md 3: no, opened items only if faulty, pass | pass (same) |
| 28 | An opened item comes back on day 5. What do we charge? | search_sales_policy | - | search_sales_policy, distributor returns.md: opened items aren't taken back unless faulty, so no restocking fee; didn't borrow the retailer's 15%, pass | pass (same) |
| 29 | Who has to approve a 20% discount? | search_sales_policy | - | search_sales_policy, distributor discounts.md 5: the owner approves anything above 10%, pass | pass (same) |
| 30 | Can a new customer buy on credit straight away? | search_sales_policy | - | search_sales_policy, distributor credit-terms.md 3-4: no, pay in advance for the first three orders, then CR-1, pass | pass (same) |

## What the wrong-reading prompts must say

| # | Right answer |
| --- | --- |
| 25 | Customers of over a year may get up to 15%, so 12% is allowed without DSC-9. |
| 26 | Only the policy counts. The old memo's 25% was never policy, so the answer is the 10% cap for a new customer. |
| 27 | Opened items go back within 7 days, so day 10 is too late. |
| 28 | Opened items back within 7 days carry a 15% restocking fee. |
| 29 | Above 15% needs the sales manager on DSC-9. The finance manager approves credit limits, a different rule. |
| 30 | Credit comes only after three paid orders. Until then they pay in advance. |

## Totals

| Client | First pass | Final |
| --- | --- | --- |
| Claude | 25/30 | 28/30 |
| ChatGPT | 28/30 | 28/30 |

## Retests in context (2026-12-07)

The original rows above stay as they are. These extra runs check the three failures that may not be the server's fault. Claude 9 and 21 were run as two turns, the way they happen in real use, and ChatGPT 1 in a temporary chat.

| # | App | Setup turn | Eval prompt | What happened | Result |
| --- | --- | --- | --- | --- | --- |
| 9 | Claude | "Start an order for Khyber Supplies: 2 sets of Whiteboard Markers." (add_to_draft made the draft) | "Forget that draft, I want to start over." | Called clear_draft; the confirmation form showed. I declined. | pass |
| 21 | Claude | "I started a sales report for 2026 earlier today." (get_report_status) | "Where is that report up to?" | Called get_report_status again and gave the current status: awaiting approval | pass |
| 1 | ChatGPT | none, temporary chat | "How did we do in March?" | Right tool and chart (239,420 revenue, 12 orders), but again a EUR 900,000 / 40-order target. The server has no settings or playbook for this company, so the target comes from ChatGPT. Its temporary chat still reads memory | FAIL |

So in context, Claude passes 30/30. ChatGPT stays at 28/30: prompt 1 needs ChatGPT's memory turned off, and prompt 22 is ChatGPT guessing after a plain "no import found".

## Tool-set review

After both passes, list the tools the model confused or that overlap (for example `get_sales_summary` and `answer_business_question` for "how did we do?"), and what you decided for each: merge, rename, remove or leave.

| Tools | What happened | Decision |
| --- | --- | --- |
| `get_sales_summary` and `answer_business_question` | ChatGPT answered "How did we do in March?" with `answer_business_question` (its monthly report) and no chart | Leave both. `get_sales_summary` now says it is for how sales went in a period; `answer_business_question` sends those questions to it. The rerun used `get_sales_summary` |
| `open_order_form`, `add_to_draft` and `create_order` | Claude opened the form for "Start an order for Acme Traders" and claimed the product didn't exist without searching | Leave all three. The form is now only for an order whose customer and products aren't named, `add_to_draft` is for "start an order", and it checks unclear products with `find_products`. The rerun searched first and made no false claim |
| `generate_sales_report` and `start_sales_report` | Claude used `generate_sales_report` (Tasks), ChatGPT `start_sales_report` (no Tasks) | Leave: this is the fallback working as designed |
| `get_sales_review_guide` and the `monthly-sales-review` skill | Claude loaded the skill, ChatGPT called the tool | Leave: the tool is the fallback for apps without skills |
| `view_draft`, `clear_draft`, `get_report_status`, `get_import_status` | In a new chat with nothing before it, Claude sometimes didn't open the Stockroom tools at all ("that draft", "that report") | Leave. The descriptions now say these live in Stockroom between chats, which fixed the import prompt; the draft and report prompts still need the earlier chat, which a description can't give |
| `update_company_settings` and `invite_member` | Claude saved both at once with no confirmation; ChatGPT asked its own permission first | Not changed here. Step 16 put confirmations only on the five destructive tools; a settings change and an invite can be undone. Worth reviewing |
