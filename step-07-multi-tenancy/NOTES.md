**Live MCP URL:** https://learn-mcp-step-07.syeda-hoorain-ali5.workers.dev/mcp

Moved to a second Cloudflare account on 2026-12-08, to stay inside the free plan's limits. The screenshots show the earlier address, `syeda-hoorain-ali.workers.dev`; the code and data are the same.

# Step 07 notes

## In my words

This step lets one server serve many companies without mixing them up. Most companies share one database. An enterprise company gets a database of its own, and the tools don't know the difference.

The company always comes from the sign-in, never from what the model types. Each company has its own settings, and admins can invite and remove people.

## New tools

| Tool | What it does | Who |
| --- | --- | --- |
| `list_my_companies` | Your companies, and which one this connection uses | Anyone |
| `get_company_settings` | Currency, financial year start, large sale threshold | Anyone |
| `update_company_settings` | Changes those settings | Admins |
| `invite_member` | Makes an invitation link | Admins |
| `remove_member` | Removes a person or cancels their invitation | Admins |

The tools from step 6 are still here. No tool takes a company or user ID.

## How companies stay apart

The decision record, the list of places that touch company data and the test results are in [TENANCY.md](TENANCY.md).

- **Practice setup:** the enterprise database is a second database on the same Neon branch. A real enterprise customer should get its own Neon project.
- **Currency:** changing it changes the label only. Stored amounts aren't converted.
- **Settings cache:** an update writes the new values into KV at once, and a cached copy lasts at most 60 seconds, so a change shows everywhere within about a minute. The tool's answer says so.
- **Orders:** `create_order` needs an `idempotency_key` (from step 6), and a key belongs to one company only.
- **Connecting:** you choose an account, then a company if you have more than one, then allow the app.

## Screenshots

testuser1 owns the enterprise company. testuser2 owns a shared company and was invited into testuser1's as a member.

| File | Who | Shows |
| --- | --- | --- |
| `claude.png` | testuser1 | Creates SO-1146 and sees it |
| `claude-2-enterprise-settings-and-invite.png` | testuser1 | Changes currency to USD, invites testuser2 |
| `claude-3-shared-cross-company-refused.png` | testuser2 | Own orders and settings; can't open the other company's order |
| `chatgpt.png` | testuser1 | Own settings (USD) and orders, with SO-1146 |
| `chatgpt-2-shared-own-data.png`, `chatgpt-3-shared-own-data-continued.png` | testuser2 | Own settings (PKR) and orders, without SO-1146 |
| `chatgpt-4-shared-cross-company-refused.png` | testuser2 | Asking for the other company's order is refused |
| `chatgpt-5-shared-accepts-invitation.png` | testuser2 | The invitation page |
| `chatgpt-6-shared-picks-company.png` | testuser2 | The company picker |
| `chatgpt-7-member-sees-enterprise.png` | testuser2 | Connected to testuser1's company as a member |
| `chatgpt-8-member-change-refused.png` | testuser2 | A member can't change the currency |

## Which database got the queries

After the tests, I counted rows in Neon, one database at a time. SO-1146 and the USD setting were only in `enterprise`. testuser2's company in `neondb` still had 145 orders and default settings.

## Run it locally

Needs Node.js 24 or later and a Neon branch. Run these inside `step-07-multi-tenancy/`:

```bash
npm install
cp .dev.vars.example .dev.vars   # then fill in the secret and DATABASE_OWNER_URL
npm run db:migrate:local         # sign-in tables
npm run neon:create-database     # the enterprise database
npm run neon:migrate             # both databases
npm run neon:connector           # writes .env for the Worker's connections
npm run neon:check               # confirms the safety rules on both
npm run dev                      # http://localhost:8787/mcp
```

For test accounts: `npm run tenant:set -- <email> enterprise --local` moves a company to the enterprise tier, `npm run sales:seed -- <email> --local` gives it sample sales, and `npm run member:verify -- <email> --local` lets it accept an invitation.

## Test it

```bash
npm test
npm run typecheck
```

## Reflection

- **What I learned:** the multi-tenant ideas weren't new to me. What I learned is that you can create multiple databases on a single Neon branch.
- **What was hard, and how I got past it:** testing with two users was confusing, because reconnecting kept using the account already signed in. I asked Claude for a screen to choose an account, like Google's, and then I could switch between them.
- **What I will learn next on my own:** how to limit one company's heavy use so it doesn't slow the others, and measure whether the limit works.
