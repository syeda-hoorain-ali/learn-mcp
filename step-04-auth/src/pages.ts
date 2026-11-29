// The three pages a person sees while connecting: sign in, choose a company and
// consent. Each one calls Better Auth's JSON endpoints. The query string was
// signed by our server, and sending it back lets the OAuth flow continue.

// Shared browser code. It is plain JavaScript, sent inside the page.
const COMMON = `
const query = location.search.slice(1);
const message = document.getElementById("message");
async function api(path, body) {
  const response = await fetch("/api/auth" + path, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(data?.message || data?.error_description || "Something went wrong.");
  }
  return data;
}
function follow(data) {
  const next = data?.url || data?.redirect_uri || data?.redirectURI;
  if (next) location.assign(next);
  else message.textContent = "Signed in. Start the connection again from your AI app.";
}
function run(task) {
  message.textContent = "";
  task().catch((error) => { message.textContent = error.message; });
}
`;

const PAGES: Record<string, { title: string; body: string; script: string }> = {
  "/sign-in": {
    title: "Sign in to Stockroom",
    body: `
<form id="form">
  <label>Name (new accounts only) <input id="name" autocomplete="name" maxlength="100"></label>
  <label>Email <input id="email" type="email" autocomplete="email" required></label>
  <label>Password (10 characters or more)
    <input id="password" type="password" autocomplete="current-password" minlength="10" required></label>
  <button value="sign-in">Sign in</button>
  <button value="sign-up" class="secondary">Create account</button>
</form>`,
    script: `
document.getElementById("form").addEventListener("submit", (event) => {
  event.preventDefault();
  const action = event.submitter?.value || "sign-in";
  const body = {
    email: document.getElementById("email").value,
    password: document.getElementById("password").value,
    oauth_query: query || undefined,
  };
  if (action === "sign-up") {
    body.name = document.getElementById("name").value.trim() || body.email.split("@")[0];
  }
  run(async () => follow(await api("/" + action + "/email", body)));
});`,
  },
  "/select-company": {
    title: "Choose a company",
    body: `<p>Which company's data should this connection use?</p><div id="list"></div>`,
    script: `
run(async () => {
  for (const company of await api("/organization/list")) {
    const button = document.createElement("button");
    // textContent never runs HTML, whatever the company is called.
    button.textContent = company.name + " (" + company.slug + ")";
    button.addEventListener("click", () => run(async () => {
      await api("/organization/set-active", { organizationId: company.id });
      follow(await api("/oauth2/continue", { postLogin: true, oauth_query: query }));
    }));
    document.getElementById("list").append(button);
  }
});`,
  },
  "/consent": {
    title: "Allow access?",
    body: `
<p><strong id="client">An app</strong> wants to read, create and delete your notes.</p>
<p>After you allow it, you are sent to <strong id="target"></strong>.</p>
<p>Only allow an app you just started connecting yourself.</p>
<button id="allow">Allow</button>
<button id="deny" class="secondary">Deny</button>`,
    script: `
const params = new URLSearchParams(query);
// The app chooses its own name, so also show where the result is sent.
try { document.getElementById("target").textContent = new URL(params.get("redirect_uri")).host; } catch {}
api("/oauth2/public-client?client_id=" + encodeURIComponent(params.get("client_id")))
  .then((client) => { if (client?.client_name) document.getElementById("client").textContent = client.client_name; })
  .catch(() => {});
for (const [id, accept] of [["allow", true], ["deny", false]]) {
  document.getElementById(id).addEventListener("click", () =>
    run(async () => follow(await api("/oauth2/consent", { accept, oauth_query: query }))));
}`,
  },
};

export function renderPage(pathname: string): Response | null {
  const page = PAGES[pathname];
  if (!page) return null;

  // Only the script carrying this one-time value may run.
  const nonce = crypto.randomUUID();
  const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${page.title}</title>
<style nonce="${nonce}">
  body { font-family: system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; }
  label { display: block; margin-bottom: 1rem; }
  input { display: block; width: 100%; box-sizing: border-box; padding: .5rem; margin-top: .25rem; }
  button { padding: .6rem 1rem; margin: 0 .5rem .5rem 0; cursor: pointer; }
  #message { color: #b00020; }
</style>
<h1>${page.title}</h1>
${page.body}
<p id="message" role="alert"></p>
<script nonce="${nonce}">${COMMON}${page.script}</script>
</html>`;

  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
      // The address holds sign-in details, so don't pass it to other sites.
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
}
