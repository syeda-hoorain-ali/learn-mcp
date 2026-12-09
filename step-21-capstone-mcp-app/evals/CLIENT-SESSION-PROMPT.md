# Client session with a Claude agent as the client

There is no real client, so a Claude agent plays one. **Say so in CLIENT.md.** Everything below is a simulation: it shows the process and whether the app meets stated needs, not that a real business wants it.

Use three separate chats so the agent doesn't see more than a real client would.

## Part 1: the interview (a plain Claude chat, no tools)

Open a new chat (claude.ai, no connectors) and paste this first:

```text
Play a client for a role-play. You are the owner of a small stationery and office-supplies distributor in a Pakistani city. Invent the details yourself and stay consistent: business name, number of staff, about how many products and suppliers, how you track stock today, and one or two things that really annoy you about it. Speak like a busy owner, in plain words, not like a consultant. Do not mention being an AI or a role-play while it runs. Do not suggest features or technology: you only know your own business. You have heard that a developer is building a chat-based inventory tool and you are mildly curious but cost-conscious. Answer only what you are asked, briefly, and let me ask follow-ups. Wait for my first question.
```

Then ask the 10 interview questions (see below), with your own follow-ups. When done, ask: "Now say in three to five sentences, in your own words, when you would say the tool works." Copy the whole chat into your notes.

1. What do you sell, and how many products and suppliers? How many people work in the stockroom?
2. How do you track stock today? Who updates it, and when?
3. What went wrong in the last month?
4. How do you reorder? Who decides, and how do you tell the supplier?
5. Does anyone approve orders? Above what amount? What happens if nobody does?
6. When a delivery arrives, what do you do?
7. What would you stop doing by hand if you could ask a chat instead?
8. Phones or computers? Do you already use Claude or ChatGPT?
9. What is the most you would pay per month, and what do you compare it to?
10. What would make you say "it works"?

## Part 2: the proposal

Give the notes to me (Claude Code in this folder) and ask for the proposal and price sections of CLIENT.md, written from the notes only, with the Cloudflare and Neon costs behind the price. Check the figures yourself.

## Part 3: the demo and acceptance tests (a Claude agent with Claude in Chrome)

Sign in to claude.ai as `testuser1` (the connector must be on) and give this to Claude Code with the browser tools, after pasting the client's five sentences from Part 1 in place of the list:

```text
You are playing the owner of the business in the notes below, trying a new inventory tool inside claude.ai (the "stockroom 21" connector, signed in as testuser1) for the first time. Use claude.ai in Chrome as that owner. Speak and type like the owner, in plain words, never naming a tool or a screen.

Owner's notes: a stationery distributor with about 1,400 products from 38 suppliers. Nine staff, but only the owner and his nephew Bilal touch the stock. They use a ledger book and an Excel sheet that Bilal updates on Saturday evenings. They once promised 200 files to a school while the sheet said 60 and they really had 6. The owner approves anything over Rs 50,000. He uses WhatsApp all day, tried ChatGPT once, never Claude. Budget Rs 3,000 a month at most.

The owner's five "it works when..." sentences are the five acceptance tests in step-21-capstone-mcp-app/CLIENT.md (read that file for the exact wording).

Step 1, demo. Ask three things the owner would ask in the first five minutes. After each answer, write down in one or two sentences what the owner would say: what was clear, what was confusing, what is missing. Quote what the screen showed. Do not be polite for its own sake.

Step 2, acceptance. For each of the five tests, try it in a new chat and mark it passed or failed. Failed if the owner's words are not met, even partly. Write one line of evidence for each: what you asked and what happened. Do not mark a test passed because the app tried. Test 4: set the approval amount to 50,000 first, create an order worth more, check that it waits for approval, then set the amount back to 100,000. Test 5 is the price: compare the Free and Pro plans in the app's plan screen with Rs 3,000 (about $10.70).

Do not change any data except what a test needs, and list every change you made at the end. Save the results to step-21-capstone-mcp-app/evals/CLIENT-RESULTS.md and do not edit CLIENT.md.
```

## Part 4: write CLIENT.md

Give me `evals/CLIENT-RESULTS.md` and your notes. I will rewrite CLIENT.md with: a banner saying the client is a Claude agent playing a small distributor, the discovery notes from the interview, the proposal and price, the demo feedback exactly as the agent gave it, and the five acceptance results with their evidence. Failures stay failures.

## What stays honest

- The banner says the client is simulated, in the first lines of CLIENT.md.
- The demo feedback and results are the agent's, not a person's. Don't call it a "client", a "customer" or "validated with a client" in NOTES.md or your defence. Say "tested with a simulated client".
- If the agent invents a requirement the app doesn't meet, keep it in the file as an unmet need.
