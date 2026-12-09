/// <reference types="vite/client" />
// Risk 7 in SECURITY.md: no secret in a log, an error or a result.
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { call, connect, signUp } from "../oauth";
import { callTool, rpc } from "../client";
import { useFakeDatabase } from "../fake-database";

beforeEach(() => useFakeDatabase());
afterEach(() => vi.restoreAllMocks());

// Every source file, as text, to read what each logging line mentions.
const sources = import.meta.glob("../../src/**/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("what the code logs", () => {
  it("never names a token, secret, password, key or connection string on a logging line", () => {
    const risky = /secret|token|password|authorization|connection ?string|credential|api[_ ]?key|whsec_|bearer/i;
    const found: string[] = [];
    let looked = 0;
    for (const [file, text] of Object.entries(sources)) {
      const lines = text.split("\n");
      lines.forEach((line, i) => {
        if (!/console\.(log|error|warn|info|debug)\(/.test(line)) return;
        looked++;
        // A call can run over several lines: look at it whole.
        const whole = lines.slice(i, i + 6).join(" ").split(");")[0]!;
        if (risky.test(whole)) found.push(`${file.replace("../../", "")}:${i + 1}: ${line.trim()}`);
      });
    }
    // A check that looked at nothing would prove nothing.
    expect(looked).toBeGreaterThan(10);
    expect(found).toEqual([]);
  });
});

describe("what a caller can see", () => {
  it("never includes a secret in a result, an error or a page, even when things go wrong", async () => {
    const { token } = await connect(await signUp("leaky"));
    const logs: string[] = [];
    const note = (...args: unknown[]) => logs.push(args.map(String).join(" "));
    vi.spyOn(console, "log").mockImplementation(note);
    vi.spyOn(console, "error").mockImplementation(note);
    vi.spyOn(console, "warn").mockImplementation(note);

    const seen: string[] = [];
    for (const [name, args] of [
      ["answer_inventory_question", { question: "fastest_moving" }],
      ["remove_member", { email: "nobody@example.com" }],
      ["get_import_status", { import_id: "00000000-0000-4000-8000-000000000000" }],
      ["list_purchase_orders", { limit: -1 }],
    ] as const) {
      seen.push(JSON.stringify(await callTool(name, args, token)));
    }
    seen.push(JSON.stringify(await rpc("tools/list", {}, token)));
    seen.push(JSON.stringify(await rpc("no/such/method", {}, token)));
    for (const path of ["/mcp", "/api/auth/get-session", "/api/auth/nothing", "/nothing", "/.well-known/oauth-protected-resource"]) {
      const response = await call(path);
      seen.push(`${response.status} ${[...response.headers].join(" ")} ${await response.text()}`);
    }

    const secrets = [env.BETTER_AUTH_SECRET, env.REQUEST_STATE_SECRET, token];
    for (const text of [...seen, ...logs]) {
      for (const secret of secrets) expect(text).not.toContain(secret);
      expect(text).not.toMatch(/postgres(ql)?:\/\//);
      expect(text).not.toMatch(/whsec_[A-Za-z0-9+/=]{20,}/);
    }
  });
});
