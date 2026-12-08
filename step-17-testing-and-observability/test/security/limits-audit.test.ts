// Risks 5 and 6 in SECURITY.md: every call is recorded without secrets, and one
// person can't flood the server with reads or searches.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callConfirmed, callTool, rpc } from "../client";
import { useFakeDatabase } from "../fake-database";
import { connect, signUp } from "../oauth";
import { READS_PER_MINUTE, SEARCHES_PER_MINUTE } from "../../src/state/user-state";
import { UNTRUSTED_NOTE } from "../../src/security/untrusted";
import { span } from "../../src/observability";

beforeEach(() => useFakeDatabase());
afterEach(() => vi.restoreAllMocks());

const text = (reply: { content: { text: string }[] }) => reply.content.map((c) => c.text).join("\n");

function logged() {
  const lines: string[] = [];
  const spy = (...args: unknown[]) => lines.push(args.map(String).join(" "));
  vi.spyOn(console, "log").mockImplementation(spy);
  vi.spyOn(console, "error").mockImplementation(spy);
  vi.spyOn(console, "warn").mockImplementation(spy);
  return lines;
}

describe("the audit log", () => {
  it("records who called which tool and how it ended, and nothing else", async () => {
    const user = await signUp("audited");
    const { token, claims } = await connect(user);
    const lines = logged();

    await callTool("list_my_companies", {}, token);
    await callConfirmed("invite_member", { email: "secret-guest@example.com" }, token);

    const audit = lines.filter((l) => l.includes('"audit":"tool_call"')).map((l) => JSON.parse(l));
    expect(audit.map((a) => [a.tool, a.result])).toEqual([
      ["list_my_companies", "ok"],
      // The first call asks the person to confirm and changes nothing.
      ["invite_member", "refused_or_failed"],
      ["invite_member", "ok"],
    ]);
    expect(audit[0]).toMatchObject({ org: claims.org_id, user: user.userId, role: "admin" });
    expect(typeof audit[0].ms).toBe("number");
    expect(Object.keys(audit[0]).sort()).toEqual(["at", "audit", "ms", "org", "result", "role", "tool", "user"]);

    // No argument, email, name or token anywhere in the log.
    const everything = lines.join("\n");
    for (const secret of ["secret-guest@example.com", user.email, token, token.split(".")[1]!]) {
      expect(everything).not.toContain(secret);
    }
  });

  it("records a refusal and a confirmation that is still waiting", async () => {
    const { token } = await connect(await signUp("asked"));
    const lines = logged();
    await rpc("tools/call", { name: "clear_draft", arguments: {} }, token, { elicitation: { form: {} } });
    await callTool("remove_member", { email: "nobody@example.com" }, token);
    const results = lines.filter((l) => l.includes('"audit"')).map((l) => JSON.parse(l).result);
    expect(results).toEqual(["asked", "refused_or_failed"]);
  });
});

describe("spans", () => {
  it("run the work, return its result and pass an error on unchanged", async () => {
    expect(await span("test.ok", { n: 1 }, async () => "done")).toBe("done");
    const failure = new TypeError("holds a secret value");
    await expect(span("test.fails", {}, async () => Promise.reject(failure))).rejects.toBe(failure);
  });
});

describe("limits on reads", () => {
  it("answers one person's flood of reads with a clear limit, and no one else is affected", async () => {
    const flooder = (await connect(await signUp("flooder"))).token;
    const other = (await connect(await signUp("calm"))).token;
    let limited = "";
    for (let i = 0; i <= READS_PER_MINUTE; i++) {
      const reply = await callTool("get_company_settings", {}, flooder);
      if (reply.isError) limited = text(reply);
    }
    expect(limited).toMatch(new RegExp(`at most ${READS_PER_MINUTE} reads a minute`));
    expect(limited).toContain("Wait");
    expect((await callTool("get_company_settings", {}, other)).isError).toBeFalsy();
  }, 120_000);

  it("counts searches apart, with a lower limit, because each one calls Workers AI", async () => {
    const { token } = await connect(await signUp("searcher"));
    let limited = "";
    for (let i = 0; i <= SEARCHES_PER_MINUTE; i++) {
      const reply = await callTool("find_products", { query: "a blue pen" }, token);
      if (reply.isError && /Rate limit/.test(text(reply))) limited = text(reply);
    }
    expect(limited).toMatch(new RegExp(`at most ${SEARCHES_PER_MINUTE} searches a minute`));
    // Other reads still work.
    expect((await callTool("get_company_settings", {}, token)).isError).toBeFalsy();
  }, 120_000);
});

describe("results from tools", () => {
  it("end with a line saying the values are data, and errors don't", async () => {
    const { token } = await connect(await signUp("marked"));
    const ok = await callTool("get_company_settings", {}, token);
    expect(ok.content.at(-1)!.text).toBe(UNTRUSTED_NOTE);
    expect(ok.content[0]!.text).not.toBe(UNTRUSTED_NOTE);

    const refused = await callTool("remove_member", { email: "nobody@example.com" }, token);
    expect(refused.isError).toBe(true);
    expect(text(refused)).not.toContain(UNTRUSTED_NOTE);
  });
});
