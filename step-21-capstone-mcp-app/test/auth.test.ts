import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { createClientMetadataFetch } from "../src/auth/client-fetch";
import { callTool, send } from "./client";
import { companies, database, useFakeDatabase } from "./fake-database";
import { addMember, call, connect, signUp } from "./oauth";

// Which companies the database is asked about when this token asks a question.
async function companiesQueried(token: string) {
  useFakeDatabase();
  database.rows = [{ product: "Stapler" }];
  await callTool("answer_inventory_question", { question: "fastest_moving" }, token);
  return companies();
}

describe("a request without a valid token", () => {
  it.each([null, "not-a-real-token"])("gets 401 and is told where to sign in", async (token) => {
    const response = await send("tools/list", {}, token);

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      "/.well-known/oauth-protected-resource",
    );
  });

  it("can discover the sign-in server", async () => {
    const resource = (await (
      await call("/.well-known/oauth-protected-resource/mcp")
    ).json()) as any;
    expect(resource.resource).toBe("http://localhost:8787/mcp");
    expect(resource.authorization_servers).toEqual(["http://localhost:8787/api/auth"]);

    const server = (await (
      await call("/.well-known/oauth-authorization-server/api/auth")
    ).json()) as any;
    expect(server.client_id_metadata_document_supported).toBe(true);
    expect(server.registration_endpoint).toContain("/oauth2/register");
    expect(server.code_challenge_methods_supported).toEqual(["S256"]);
  });

  it.each(["/sign-in", "/consent", "/select-account", "/select-company"])("serves %s safely", async (path) => {
    const response = await call(path);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });

  it("can't use the jwt plugin's own token route", async () => {
    expect((await call("/api/auth/token")).status).toBe(404);
  });
});

describe("companies", () => {
  it("gives a first-time user a personal company, as its admin", async () => {
    const sara = await signUp("sara");
    const { token, claims, pages } = await connect(sara);

    expect(pages).toEqual(["/select-account", "/consent"]);
    expect(claims.org_id).toEqual(expect.any(String));

    const members = await callTool("list_company_members", {}, token);
    expect(members.structuredContent.members).toMatchObject([
      { email: sara.email, role: "admin" },
    ]);
  });

  it("asks only about each user's own company", async () => {
    const a = await connect(await signUp("amna"));
    const b = await connect(await signUp("bilal"));

    expect(a.claims.org_id).not.toBe(b.claims.org_id);
    expect(await companiesQueried(a.token)).toEqual([a.claims.org_id]);
    expect(await companiesQueried(b.token)).toEqual([b.claims.org_id]);
  });

  it("lets a colleague read the company's stock but not use the admin tool", async () => {
    const owner = await signUp("owner");
    const company = (await connect(owner)).claims.org_id as string;
    const colleague = await signUp("colleague");
    await addMember(colleague.userId, company);

    // Two companies now, so the user is asked to choose.
    const member = await connect(colleague, company);
    expect(member.pages).toEqual(["/select-account", "/select-company", "/consent"]);
    expect(member.claims.org_id).toBe(company);

    const admin = await connect(owner);
    expect(await companiesQueried(member.token)).toEqual([company]);

    const refused = await callTool("list_company_members", {}, member.token);
    expect(refused.isError).toBe(true);
    expect(refused.content[0]?.text).toContain("403");
    expect(JSON.stringify(refused)).not.toContain(owner.email);

    const allowed = await callTool("list_company_members", {}, admin.token);
    expect(allowed.structuredContent.members).toHaveLength(2);
  });

  it("applies a demotion and a removal on the very next call", async () => {
    const owner = await signUp("boss");
    const { token, claims } = await connect(owner);
    const where = 'WHERE "userId" = ? AND "organizationId" = ?';

    await env.AUTH_DB.prepare(`UPDATE "member" SET "role" = 'member' ${where}`)
      .bind(owner.userId, claims.org_id)
      .run();
    expect((await callTool("list_company_members", {}, token)).isError).toBe(true);

    await env.AUTH_DB.prepare(`DELETE FROM "member" ${where}`)
      .bind(owner.userId, claims.org_id)
      .run();
    expect((await send("tools/list", {}, token)).status).toBe(403);
  });
});

describe("the company web endpoints", () => {
  it("don't let a member see who else is in the company", async () => {
    const owner = await signUp("chief");
    const company = (await connect(owner)).claims.org_id as string;
    const colleague = await signUp("junior");
    await addMember(colleague.userId, company);
    const { browser } = colleague;

    for (const path of ["list-members", "get-full-organization"]) {
      const response = await browser.fetch(
        `/api/auth/organization/${path}?organizationId=${company}`,
      );
      expect(response.status).toBe(404);
    }
    const chosen = await browser.fetch("/api/auth/organization/set-active", {
      organizationId: company,
    });
    expect(await chosen.json()).toEqual({ ok: true });
    const list = await browser.fetch("/api/auth/organization/list");
    expect(await list.text()).not.toContain(owner.email);
  });

  it("don't let a user pick a company they don't belong to", async () => {
    const stranger = await signUp("stranger");
    const company = (await connect(await signUp("victim"))).claims.org_id;

    const response = await stranger.browser.fetch("/api/auth/organization/set-active", {
      organizationId: company,
    });
    expect(response.ok).toBe(false);
  });
});

describe("client metadata downloads", () => {
  const fetchMetadata = createClientMetadataFetch(new Set(["claude.ai"]));

  it.each([
    "https://evil.example/client.json",
    "https://claude.ai.evil.example/client.json",
    "http://claude.ai/client.json",
    "https://claude.ai:8443/client.json",
    "https://user@claude.ai/client.json",
    "https://127.0.0.1/client.json",
  ])("refuses %s", async (url) => {
    await expect(fetchMetadata(url)).rejects.toThrow("Refused");
  });

  async function answering(status: number) {
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status, headers: { location: "https://evil.example/" } }));
    try {
      return await fetchMetadata("https://claude.ai/client.json");
    } finally {
      spy.mockRestore();
    }
  }

  it.each([301, 302, 303, 307, 308])("refuses a %i redirect", async (status) => {
    await expect(answering(status)).rejects.toThrow("Refused a redirect");
  });

  it("passes on 304, which says the saved copy is still right", async () => {
    expect((await answering(304)).status).toBe(304);
  });
});
