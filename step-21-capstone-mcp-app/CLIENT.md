# CLIENT.md: Stockroom Inventory

> **The client is simulated.** There is no real business behind this file: a Claude agent played the owner of a small stationery distributor, and answered the interview below on 2026-12-09. The notes are its answers, not a real person's. Use them as practice for the process, not as proof that a real business wants the product. The demo feedback and acceptance results come from sessions in which the same kind of agent used the real app: they show how the app behaves, not what a real owner would say.

## Discovery notes (30-minute interview with the simulated owner)

**Who.** A stationery and office-supplies distributor. About 1,400 products from 38 suppliers. Nine people work there, but only two touch the stock: the owner and his nephew Bilal.

**How they track stock today.** A big ledger book and an Excel sheet. Bilal updates the sheet on Saturday evenings from the shelf counts. The owner reorders by phone, or by WhatsApp if the supplier doesn't pick up. Bilal checks a delivery against the supplier's challan and writes it in the ledger, and sometimes forgets the sheet.

**What goes wrong.**
- The sheet is up to a week old. They promised 200 files to a school while the sheet said 60 in stock. They really had 6, so the owner had to phone the school.
- Finding out whether they have something means phoning Bilal.
- The Saturday count takes a long time.
- A delivery can be in the ledger but not in the sheet.

**Approval.** The owner approves anything over Rs 50,000. He is usually in the shop, so there is always someone to ask.

**Devices.** Phones, and one laptop for Bilal. The owner uses WhatsApp all day. He tried ChatGPT once, to write a letter, and has never used Claude.

**Budget.** Rs 3,000 a month at most. He compares it with what he pays his accountant, and isn't sure the tool is worth more than that.

**What they asked for, in their words.**
> "When I can ask 'how many A4 reams do we have?' and get the right number without calling Bilal." It "would also have to be right after a delivery, not just on Saturday." If it "stopped me from promising a school 200 files we don't have, that would count too." And "it has to cost less than what I pay the accountant."

**What they did not ask for** (so it is not built): selling prices, customer orders, accounting export, barcode scanning, email to suppliers from the app.

## Proposal (one page)

**Scope.** Stockroom Inventory, connected to Claude on the owner's phone and to Bilal's laptop:
- Ask how many of a product are in stock, and what is low, with the answer kept right after every delivery or sale.
- Before promising a quantity, check what is on hand and what is already on order.
- Draft a purchase order by chat. An order over the owner's approval amount (Rs 50,000) waits for his approval, and nothing is sent until he confirms.
- When a delivery arrives, record it and the stock goes up.
- Load the 1,400 products and 38 suppliers from the sheet, and a stock count from CSV on any Saturday.
- Their company's data only, with two roles: the owner as manager, Bilal as staff.

**Not included.** Messages to suppliers (the app marks an order *sent* and the owner phones or WhatsApps as now), selling prices and customers, barcode scanning, accounting export, single sign-on.

**Timeline.** One week to load the products and suppliers and set the approval amount, one week of use alongside the sheet, then stop updating the sheet.

**What the client does.** Give us the sheet, say who approves, and nominate Bilal to try the acceptance tests.

**Risks to say out loud.**
- The Free plan allows 200 imported rows a month, so the first load of 1,400 products needs the Pro plan for a month, or loading in pieces.
- Staff must record sales and deliveries when they happen. The app can only be right if the shop tells it. This is the same weakness as the sheet, but one chat message replaces the Saturday count.
- The owner has never used Claude. One training call is part of the setup.

## Price

The client's limit is **Rs 3,000 a month**, and he compares it with his accountant. At an assumed Rs 280 to the dollar (check the day's rate) that is about **$10.70**.

| Plan | Monthly | Fits Rs 3,000? | What it allows |
| --- | --- | --- | --- |
| Free | $0 | Yes | 300 tool calls, 30 searches, 10 purchase orders and 200 imported rows a month |
| Pro | $29 (about Rs 8,100) | **No** | 5,000 calls, 500 searches, 200 purchase orders and 5,000 imported rows |

What this means for the proposal:
- **Free fits the budget but is tight**: 300 calls is about ten questions a day for the whole company, and ten purchase orders a month. For two people who check stock a few times a day, that is enough on most days, not all.
- **Pro is more than the client will pay.** I won't hide that by quoting Pro as if it fit. Options to offer, each of which is a real change to the product or the offer:
  1. Start on Pro for the first month only, to load the 1,400 products, then move back to Free (Stripe's portal does it).
  2. Add a cheaper plan between Free and Pro (about $10). The plans are code and Stripe prices, so this is a small change, but it isn't built.
  3. Keep Free, and charge a one-time setup fee for loading the data.

Our running cost for one company of this size is about $1 to $3 a month (Workers, the shared Neon database, Workers AI for search), so a $10 plan would leave a margin and a Free plan would not.

**One-time setup** (loading products and suppliers, one training call): to agree with the client. **The price is a proposal until a real client agrees it.**

## Demo feedback

From two sessions on 2026-12-09 and 2026-12-10 in which a Claude agent played the owner, using claude.ai with the app connected as the test company. It typed like a shopkeeper and never named a tool. These are the agent's reactions, quoted or close to it.

**What worked**
- "How many A4 reams do we have?" got an answer straight away, with the same number in the stock table on the same screen.
- Telling it a delivery had arrived added the stock and left the other open order alone.
- The school question got a useful answer: "You can promise 200 only once the open order arrives. The stockroom shows 196 on hand and 20 more on order... Until those 20 land, you can safely commit to 196."
- Orders waited for approval, and every change asked for a typed confirmation first.

**What confused the owner**
- **Which company it is.** The first answer called the account "Test User 1's company" and showed 17 products, where the owner has about 1,400. The test data is small, but nothing in the app says "this is your shop".
- **Where a number comes from.** The stock table is marked "Unverified", and no answer says when the count was taken.
- **"On order" counted an order that was only waiting for approval.** The count showed "500 more on order" for an order the owner had not approved and that had not been sent. For the school question, that makes "on order" look better than it is. (This is how the product counts it: pending, approved and sent orders.)
- **"Manager" and "owner" for the same person.** One reply said an order needs the owner's approval and the next said manager's.
- **Two limits at once.** After the approval amount was changed to 50,000, the first big order was held with the reason "above Rs 100,000 needs the owner". The company's written supplier terms still say 100,000, while the setting said 50,000. The second run, with an order between the two amounts, quoted 50,000 correctly.
- **Wrong currency label.** A cancel reply called the total "KSh 440,000" instead of Rs. The app's own setting is PKR, so this came from the wording of the reply, not from the data.
- **Which order is "the order that was sent".** Two orders had been sent, and the agent had to pick one.
- **Missing:** order dates, values and expected delivery dates in the list of open orders.

**Mistakes in the first session, not in the app.** The first run gave the owner a wrong "right number" for A4 reams (140, the demo company's, not this company's 150 at the time), asked about a product that doesn't exist ("desk calendars", the product is Desk Calculator), and made the delivery a stock adjustment, not a real delivery. Its failures on tests 1 to 3 came from those mistakes, so the second session fixed them and its results are the ones below.

## Acceptance tests

The client's own tests, taken from his words in the interview, and tried by the simulated owner on 2026-12-10.

| # | The client says it works when… | What happened | Result |
| --- | --- | --- | --- |
| 1 | I ask "how many A4 reams do we have?" and get the right number straight away, without calling Bilal | The answer came at once: 160 on hand, and the stock table on the same screen showed 160. The database held the same number. | **Passed** |
| 2 | The number is right after a delivery, not just on Saturday | Desk Calculators were 176 with two orders of 20 on the way. After "PO-1002 arrived" and a typed confirmation they were 196, and a new chat gave 196 with 20 still on order. | **Passed** |
| 3 | I ask whether I can promise a school 200 of something, and the answer says what we really have and what is already on order | "196 on hand, 20 on order, so 216 in total. Until those 20 land, you can safely commit to 196." | **Passed** (but see "On order" above) |
| 4 | An order over Rs 50,000 waits for my approval instead of going out by itself | With the approval amount set to 50,000, an order of Rs 66,600 was held as "waiting for manager approval" and quoted the 50,000 limit. Nothing was approved. | **Passed** |
| 5 | It costs less than I pay the accountant (Rs 3,000 a month) | The company is on **Pro, $29 a month (about Rs 8,100)**. The only plan under Rs 3,000 is Free ($0), with 300 tool calls and 30 searches a month, and this company had already used its 30 searches, so Free would be full for the month. | **Failed** |

Result: **4 of 5 passed.** The one that failed is the client's price, which is the most important thing the owner said. The tool as priced is not one he would buy.

## What I would change after this

1. **Price:** offer Free for the daily use plus a one-time setup fee, or add a plan of about $10 between Free and Pro. This needs the client to say yes, and it is a change to the plans, which are code and Stripe prices.
2. **"On order":** show an order that is waiting for approval separately from one that has been sent, so a promise isn't made against stock that may never arrive.
3. **One word for the approver** in every reply, and one source for the approval amount (the setting), with the written supplier terms pointing at it.
4. **A line saying which company** the answers are for, and when the count was taken.

None of these has been built.

## Cleanup after the sessions

The agent cancelled the orders it created (PO-1005 and PO-1006) and put the approval amount back to 100,000. One delivery was recorded for real (PO-1002, +20 Desk Calculators), and one stock adjustment of +10 for A4 reams was left in place, so the test company's counts are no longer the original sample numbers.
