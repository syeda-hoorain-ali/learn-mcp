**Live MCP URL:** https://learn-mcp-step-04.syeda-hoorain-ali5.workers.dev/mcp

Moved to a second Cloudflare account on 2026-12-08, to stay inside the free plan's limits. The screenshots show the earlier address, `syeda-hoorain-ali.workers.dev`; the code and data are the same.

**Project defence video:** https://youtu.be/tIhuPSdJQ3A

# Step 04 notes

## In my words

Before this step, anyone with the link could read the notes. Now you have to sign in, and I used Better Auth for that. It saves users and companies in D1.
The server gets the company from the sign-in token, never from the tool. So Claude can't ask for another company's notes, even if it tries. And if I remove a member, they are blocked on their very next call.

## What I built

The notes server from step 3, now behind sign-in. Better Auth runs inside my Worker and stores users and companies in Cloudflare D1. Everyone gets a personal company at first sign-in, and sees only their own notes. An admin-only tool, `list_company_members`, shows the role check.

## Choices I made

- Email and password sign-in, open to anyone. Email addresses are not verified yet, so one address (IP) can create at most ten accounts an hour (`customRules` in `src/auth/options.ts`, tested in `test/signup-limit.test.ts`).
- The company comes only from the token. No tool accepts a company or user ID.
- Membership and role are checked on every request, so removing someone works on their next call.
- Notes are stored under `org:<orgId>:user:<userId>:note:<noteId>`.
- Better Auth's web pages that show company members are closed, so a member can't get around the admin-only tool.
- I changed the sign-in pages to a simple brown design with one card in the middle.

## Adding a member

Both people sign up first. Then I run:

```bash
npm run member:add -- <admin-email> <member-email>
```

## Single sign-on (SSO)

A company can sign in through its own OpenID Connect provider. Only I can link a provider (`npm run sso:add`), because every user is an admin of their own company. New staff join that company as members. It is tested with a pretend provider, and I have not connected a real one. SAML is not supported.

## Enterprise-Managed Authorization and SSO

With SSO, each person signs in through their company's provider in the browser and then allows the app. With Enterprise-Managed Authorization, the company's admin decides once who may use the server, and the provider gives the AI app a pass (an ID-JAG), so nobody clicks a consent screen.

To accept an ID-JAG, my auth server would need to:

1. check it against the provider's published keys
2. check its issuer, audience and expiry
3. map its subject (and email, for an existing account) to a user and company
4. issue its own token

I found no support for this in the Better Auth packages I installed, so I did not build it.

## Run it locally

Needs Node.js 24 or later. Inside `step-04-auth/`, copy `.dev.vars.example` to `.dev.vars` and set a secret. Then:

```bash
npm install
npm run db:migrate:local
npm run dev        # http://localhost:8787/mcp
```

## Test it

```bash
npm test
npm run typecheck
```

## Deploy it

```bash
npm run db:migrate   # database changes first
npm run deploy
```

On another Cloudflare account, first create the KV namespace and D1 database named in `wrangler.jsonc`, put their ids there, change `BASE_URL`, and set the secret with `npx wrangler secret put BETTER_AUTH_SECRET`.

## Reflection

- **Learned:** I learned about Cloudflare D1, which I didn't know before. Better Auth keeps users and companies there.
- **Hard:** Making sure a removed member is blocked on their next call, not later. A test that removes someone and calls again showed me it works.
- **Next:** Connect a real single sign-on provider instead of a pretend one.
