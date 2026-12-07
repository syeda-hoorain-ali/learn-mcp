# Changelog

Every production release gets an entry here before it ships: the version (also in
`package.json` and the server's name in `src/server.ts`), the date, and what a
connected AI app or a company would notice. Breaking changes say what to do.

Versions: the first number changes when a tool, field or argument is removed or
renamed (a breaking change), the second when tools or fields are added, the third
for fixes.

## 1.0.0, 2026-12-07

First production release, on separate staging and production environments.

- Production: `https://learn-mcp-step-18.syeda-hoorain-ali8.workers.dev/mcp`.
  Staging: `https://learn-mcp-step-18-staging.syeda-hoorain-ali8.workers.dev/mcp`.
  Each has its own sign-in database, Neon branch, queues, settings store and
  secrets, so a sign-in on one is refused by the other.
- Tools, widgets and skills are the same as step 17.
- Breaking for anyone connected to an earlier step: this is a new server address,
  so connect the app again.
