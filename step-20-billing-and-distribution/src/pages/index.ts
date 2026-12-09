// The three pages a person sees while connecting: sign in, choose a company and
// consent. Each one calls Better Auth's JSON endpoints. The query string was
// signed by our server, and sending it back lets the OAuth flow continue.
import { METER_NAMES, METERS, PLANS } from "../billing/plans";
import { BRAND, ICONS, STYLES } from "./theme";

// Shared browser code. It is plain JavaScript, sent inside the page.
const COMMON = `
const query = location.search.slice(1);
const $ = (id) => document.getElementById(id);
const message = $("message");
async function api(path, body) {
  const response = await fetch("/api/auth" + path, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(data?.message || data?.error_description || "Something went wrong. Try again.");
  }
  return data;
}
function follow(data) {
  // Someone who came to sign in for an invitation goes back to it.
  const invite = new URLSearchParams(query).get("invite");
  if (invite && /^[A-Za-z0-9_-]{1,128}$/.test(invite)) {
    location.assign("/invitation?id=" + invite);
    return true;
  }
  const next = data?.url || data?.redirect_uri || data?.redirectURI;
  if (next) { location.assign(next); return true; }
  message.className = "ok";
  message.textContent = "You're signed in. Now start the connection from your AI app.";
  return false;
}
// Runs a task with the buttons disabled, so nothing is sent twice.
async function run(button, task) {
  const buttons = [...document.querySelectorAll("button")];
  const spinner = document.createElement("span");
  spinner.className = "spinner";
  message.textContent = "";
  message.className = "";
  buttons.forEach((b) => (b.disabled = true));
  button?.prepend(spinner);
  let leaving = false;
  try { leaving = await task(); }
  catch (error) { message.textContent = error.message; }
  // Stay disabled while the browser moves to the next page.
  if (!leaving) { spinner.remove(); buttons.forEach((b) => (b.disabled = false)); }
}
async function showWho() {
  const session = await api("/get-session").catch(() => null);
  if (!session?.user) return;
  // textContent never runs HTML, whatever the person typed as their name.
  $("who-name").textContent = session.user.name || session.user.email;
  $("who-email").textContent = session.user.email;
  $("who").hidden = false;
}
`;

const WHO = `
<p class="who" id="who" hidden>You are <strong id="who-name"></strong><br><span class="hint" id="who-email"></span></p>`;

interface Page {
  title: string;
  body: string;
  script: string;
}

// Every page is one card in the middle of the screen.
const card = (heading: string, content: string, after = "") => `
<main>
  ${BRAND}
  <section class="card">
    <header>${heading}</header>
    ${content}
    <p id="message" role="alert"></p>
  </section>
  ${after ? `<p class="after">${after}</p>` : ""}
</main>`;

const PAGES: Record<string, Page> = {
  "/invitation": {
    title: "Join a company | Stockroom",
    body: card(
      `<h1>Join a company?</h1><p class="lead">Accept the invitation to see that company's data.</p>`,
      `<div class="stack">${WHO}<button type="button" id="accept">Accept invitation</button>
    <a id="signin" href="/sign-in">Sign in first</a></div>`,
      "Accept only if you expected this invitation.",
    ),
    script: `
showWho();
const id = new URLSearchParams(query).get("id") || "";
$("signin").href = "/sign-in?invite=" + encodeURIComponent(id);
api("/get-session").catch(() => null).then((s) => { $("signin").hidden = !!s?.user; $("accept").hidden = !s?.user; });
$("accept").addEventListener("click", () => run($("accept"), async () => {
  await api("/organization/accept-invitation", { invitationId: id });
  message.className = "ok";
  message.textContent = "You've joined. Connect the server again in your AI app and pick the company.";
  $("accept").hidden = true;
  return false;
}));`,
  },

  // Where Stripe Checkout sends people back. The plan changes when Stripe's
  // webhook arrives, never because someone opened this page.
  "/billing/done": {
    title: "Payment received | Stockroom",
    body: card(
      `<h1>Thank you</h1><p class="lead">Stripe has your payment. Your company's new plan starts as soon as Stripe confirms it, usually within a minute.</p>`,
      `<p>Go back to your chat and ask "What plan are we on?" to check.</p>`,
      "Stockroom runs Stripe in test mode in this bootcamp: no real money moves.",
    ),
    script: "",
  },
  "/billing/cancelled": {
    title: "No change made | Stockroom",
    body: card(
      `<h1>Nothing was charged</h1><p class="lead">You left Checkout before paying, so your plan hasn't changed.</p>`,
      `<p>Go back to your chat to carry on. You can upgrade any time.</p>`,
      "",
    ),
    script: "",
  },
  "/billing/returned": {
    title: "Back to your chat | Stockroom",
    body: card(
      `<h1>All set</h1><p class="lead">Any change you made, such as a new plan or a cancellation, takes effect as soon as Stripe confirms it. A cancelled plan stays until the end of the month you paid for.</p>`,
      `<p>Go back to your chat and ask "What plan are we on?" to check.</p>`,
      "Stockroom runs Stripe in test mode in this bootcamp: no real money moves.",
    ),
    script: "",
  },
  "/plans": {
    title: "Plans | Stockroom",
    body: card(
      `<h1>Stockroom plans</h1><p class="lead">Every limit is per company, per calendar month (UTC).</p>`,
      `<table class="plans"><thead><tr><th></th>${Object.values(PLANS)
        .map((plan) => `<th>${plan.name}<br><small>${plan.price ? `$${plan.price} a month` : "Free"}</small></th>`)
        .join("")}</tr></thead><tbody>${METERS.map(
        (meter) =>
          `<tr><th>${METER_NAMES[meter]}</th>${Object.values(PLANS)
            .map((plan) => `<td>${plan.limits[meter].toLocaleString("en-US")}</td>`)
            .join("")}</tr>`,
      ).join("")}</tbody></table>
    <p>A company admin can upgrade from the chat: ask Stockroom to "upgrade our plan".</p>`,
      "Payment happens on Stripe's own page. Stockroom never sees card details.",
    ),
    script: "",
  },
  // Both directories ask for these addresses. Drafts for a bootcamp project:
  // a real company has its own lawyer review them before listing.
  "/privacy": {
    title: "Privacy policy | Stockroom",
    body: card(
      `<h1>Privacy policy</h1><p class="lead">Draft, December 2026. Stockroom is a fictional company in the CCDV-F bootcamp.</p>`,
      `<div class="prose">
    <h2>What we collect</h2>
    <p>Your name and email when you sign in; your company's sales records (customers, products, orders) and the policy documents your company adds; how many tool calls, searches, report years and imported rows your company uses each month; and, if your company pays, Stripe's customer and subscription ids. Card details go to Stripe and never reach us.</p>
    <h2>Why</h2>
    <p>Only to answer your requests in Claude or ChatGPT, keep each company's data apart, enforce your plan's limits, and bill your company. We never sell your data or use it to train AI models.</p>
    <h2>Who processes it</h2>
    <p>Cloudflare (hosting, sign-in data, and search by meaning on Workers AI), Neon (the sales database), and Stripe (payments). The chat app you connect from sees what Stockroom returns to it, under that app's own policy.</p>
    <h2>How long we keep it</h2>
    <p>For as long as your company has an account. Logs hold ids, not your records, and are kept for up to 30 days. A company admin can ask us to delete the company's data, and we do so within 30 days.</p>
    <h2>Your choices</h2>
    <p>Disconnect Stockroom in your chat app at any time. An admin can remove members, and removal takes effect on the next request. To see, correct or delete your data, contact support.</p>
  </div>`,
      `Questions: the support contact listed with Stockroom's directory entry. See also the <a href="/terms">terms of service</a>.`,
    ),
    script: "",
  },
  "/terms": {
    title: "Terms of service | Stockroom",
    body: card(
      `<h1>Terms of service</h1><p class="lead">Draft, December 2026. Stockroom is a fictional company in the CCDV-F bootcamp.</p>`,
      `<div class="prose">
    <h2>The service</h2>
    <p>Stockroom answers questions about your company's sales and helps record orders, from Claude or ChatGPT. Answers come from your company's own records; check important figures before you act on them.</p>
    <h2>Accounts</h2>
    <p>Each person signs in for themselves. A company admin decides who belongs to the company and what they may do, and is responsible for that choice.</p>
    <h2>Plans and payment</h2>
    <p>Free, Pro and Team plans have monthly limits per company, shown on the <a href="/plans">plans page</a>. Paid plans renew monthly through Stripe until cancelled; a cancelled plan stays until the end of the month already paid for. In this bootcamp Stripe runs in test mode and no real money moves.</p>
    <h2>Fair use</h2>
    <p>Don't try to reach another company's data, get round the limits, or put instructions for the assistant inside your records. We may suspend an account that does.</p>
    <h2>Your data</h2>
    <p>Your company's records stay yours. We handle them as the <a href="/privacy">privacy policy</a> says.</p>
  </div>`,
      "",
    ),
    script: "",
  },
  "/sign-in": {
    title: "Sign in | Stockroom",
    body: card(
      `<h1 id="heading">Sign in</h1><p class="lead" id="lead">Use your email to open your company's sales.</p>`,
      `<form class="stack" id="form">
    <div class="group" id="name-field" hidden>
      <label for="name">Full name</label>
      <input id="name" autocomplete="name" maxlength="100">
    </div>
    <div class="group">
      <label for="email">Email address</label>
      <input id="email" type="email" autocomplete="email" required>
    </div>
    <div class="group">
      <label for="password">Password</label>
      <div class="field">
        <input id="password" type="password" autocomplete="current-password" aria-describedby="password-hint" required>
        <button type="button" class="reveal" id="reveal" aria-controls="password" aria-pressed="false">Show</button>
      </div>
      <p class="hint" id="password-hint" hidden>Use 10 characters or more.</p>
    </div>
    <button id="submit">Sign in</button>
    <button type="button" class="quiet" id="company">Sign in with your company</button>
  </form>`,
      `<span id="switch-text">No account yet?</span>
     <button type="button" class="text" id="switch">Create one</button>`,
    ),
    script: `
let creating = false;
$("reveal").addEventListener("click", () => {
  const show = $("password").type === "password";
  $("password").type = show ? "text" : "password";
  $("reveal").textContent = show ? "Hide" : "Show";
  $("reveal").setAttribute("aria-pressed", String(show));
});
$("switch").addEventListener("click", () => {
  creating = !creating;
  $("heading").textContent = creating ? "Create an account" : "Sign in";
  $("lead").textContent = creating
    ? "You get a private space for your own company."
    : "Use your email to open your company's sales.";
  $("name-field").hidden = !creating;
  $("password-hint").hidden = !creating;
  $("company").hidden = creating;
  $("password").autocomplete = creating ? "new-password" : "current-password";
  if (creating) $("password").minLength = 10; else $("password").removeAttribute("minlength");
  $("submit").textContent = creating ? "Create account" : "Sign in";
  $("switch-text").textContent = creating ? "Have an account?" : "No account yet?";
  $("switch").textContent = creating ? "Sign in" : "Create one";
  message.textContent = "";
});
if (new URLSearchParams(location.search).has("error")) {
  message.textContent = "Company sign-in didn't finish. Start the connection again from your AI app.";
}
// Company sign-in needs only the email address: its domain picks the provider.
$("company").addEventListener("click", () => {
  if (!$("email").reportValidity() || !$("email").value) {
    message.textContent = "Enter your work email first.";
    return;
  }
  run($("company"), async () => follow(await api("/sign-in/sso", {
    email: $("email").value,
    callbackURL: "/sign-in",
    errorCallbackURL: "/sign-in",
    oauth_query: query || undefined,
  })));
});
$("form").addEventListener("submit", (event) => {
  event.preventDefault();
  const body = { email: $("email").value, password: $("password").value, oauth_query: query || undefined };
  if (creating) body.name = $("name").value.trim() || body.email.split("@")[0];
  run($("submit"), async () => follow(await api(creating ? "/sign-up/email" : "/sign-in/email", body)));
});`,
  },

  "/select-account": {
    title: "Choose an account | Stockroom",
    body: card(
      `<h1>Choose an account</h1><p class="lead">Which account should this connection use?</p>`,
      `<div class="stack"><div class="stack" id="list"></div>
    <button type="button" id="add">Use another account</button></div>`,
    ),
    script: `
// The same signed query, so the connection carries on after signing in.
$("add").addEventListener("click", () => location.assign("/sign-in?" + query));
async function accounts() {
  const current = await api("/get-session").catch(() => null);
  const list = (await api("/multi-session/list-device-sessions").catch(() => null)) || [];
  // A sign-in from before accounts could be switched isn't in the list yet.
  if (current?.user && !list.some((a) => a.user.id === current.user.id)) {
    list.unshift({ ...current, unlisted: true });
  }
  return { list, current };
}
function row({ user, session, unlisted }, current) {
  const box = document.createElement("div");
  box.className = "account";
  const choose = document.createElement("button");
  choose.type = "button";
  choose.className = "quiet choice";
  const who = document.createElement("span");
  // textContent never runs HTML, whatever the person typed as their name.
  who.textContent = (user.name || user.email) + " (" + user.email + ")";
  choose.append(who, "\\u2192");
  choose.addEventListener("click", () => run(choose, async () => {
    if (current?.user?.id !== user.id) {
      await api("/multi-session/set-active", { sessionToken: session.token });
    }
    return follow(await api("/oauth2/continue", { selected: true, oauth_query: query }));
  }));
  const out = document.createElement("button");
  out.type = "button";
  out.className = "text";
  out.textContent = "Sign out";
  out.setAttribute("aria-label", "Sign out " + user.email);
  out.addEventListener("click", () => run(out, async () => {
    if (unlisted) await api("/sign-out", {});
    else await api("/multi-session/revoke", { sessionToken: session.token });
    await show();
    return false;
  }));
  box.append(choose, out);
  return box;
}
async function show() {
  const { list, current } = await accounts();
  $("list").replaceChildren(...list.map((account) => row(account, current)));
}
run(null, show);`,
  },

  "/select-company": {
    title: "Choose a company | Stockroom",
    body: card(
      `<h1>Which company?</h1><p class="lead">The connection will use that company's data.</p>`,
      `<div class="stack">${WHO}<div class="stack" id="list"></div></div>`,
    ),
    script: `
showWho();
run(null, async () => {
  for (const company of await api("/organization/list")) {
    const button = document.createElement("button");
    button.className = "quiet choice";
    const name = document.createElement("span");
    name.textContent = company.name;
    button.append(name, "\\u2192");
    button.addEventListener("click", () => run(button, async () => {
      await api("/organization/set-active", { organizationId: company.id });
      return follow(await api("/oauth2/continue", { postLogin: true, oauth_query: query }));
    }));
    $("list").append(button);
  }
});`,
  },

  "/consent": {
    title: "Allow access | Stockroom",
    body: card(
      `<h1>Connect <span id="client">this app</span>?</h1>
   <p class="lead">You will return to <strong id="target">the app</strong>.</p>`,
      `<div class="stack">
    ${WHO}
    <ul class="points">
      <li>${ICONS.note}<span>It can read your company's sales and add orders.</span></li>
      <li>${ICONS.team}<span>If you are an admin, it can change settings and invite or remove people.</span></li>
      <li>${ICONS.off}<span>You can switch it off in your AI app at any time.</span></li>
    </ul>
    <div class="pair">
      <button type="button" class="quiet" id="deny">Don't allow</button>
      <button type="button" id="allow">Allow</button>
    </div>
  </div>`,
      "Allow this only if you started the connection.",
    ),
    script: `
showWho();
const params = new URLSearchParams(query);
// The app chooses its own name, so also show where the result is sent.
try { $("target").textContent = new URL(params.get("redirect_uri")).host; } catch {}
api("/oauth2/public-client?client_id=" + encodeURIComponent(params.get("client_id")))
  .then((client) => { if (client?.client_name) $("client").textContent = client.client_name; })
  .catch(() => {});
for (const [id, accept] of [["allow", true], ["deny", false]]) {
  $(id).addEventListener("click", () =>
    run($(id), async () => follow(await api("/oauth2/consent", { accept, oauth_query: query }))));
}`,
  },
};

export function renderPage(pathname: string): Response | null {
  const page = PAGES[pathname];
  if (!page) return null;

  // Only the style and script carrying this one-time value may run.
  const nonce = crypto.randomUUID();
  const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${page.title}</title>
<link rel="icon" href="/icon.svg">
<style nonce="${nonce}">${STYLES}</style>
<body>${page.body}
<script nonce="${nonce}">${COMMON}${page.script}</script>
</body>
</html>`;

  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; img-src 'self'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
      // The address holds sign-in details, so don't pass it to other sites.
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
}
