// Stockroom's look: calm warm-grey surfaces, with brown kept for the logo, the
// main button, links and focus. Everything is inline, because the pages'
// security policy loads nothing from other sites.

export const STYLES = `
:root {
  --page: #f8f7f5; --card: #ffffff; --ink: #1c1917; --soft: #5f5953;
  --line: #e7e3df; --field: #d9d3cd; --hover: #f4f2ef;
  --accent: #7a4b2f; --accent-hover: #633b24; --on-accent: #ffffff;
  --ring: rgb(122 75 47 / .18); --error: #b42318; --error-bg: #fef3f2;
  --shadow: 0 1px 2px rgb(28 25 23 / .05), 0 8px 24px rgb(28 25 23 / .06);
}
@media (prefers-color-scheme: dark) {
  :root {
    --page: #11100f; --card: #1a1817; --ink: #f5f3f1; --soft: #aaa29b;
    --line: #2d2a27; --field: #3d3834; --hover: #24211f;
    --accent: #cc9e7c; --accent-hover: #dbb396; --on-accent: #1c1410;
    --ring: rgb(204 158 124 / .25); --error: #fca59b; --error-bg: #2c1a18;
    --shadow: 0 8px 24px rgb(0 0 0 / .35);
  }
}
* { box-sizing: border-box; margin: 0; padding: 0; }
[hidden] { display: none !important; }
body {
  min-height: 100vh; min-height: 100dvh; display: grid; place-items: center; padding: 32px 16px;
  background: var(--page); color: var(--ink);
  font: 15px/1.55 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  -webkit-font-smoothing: antialiased;
}
main { width: 100%; max-width: 400px; }
svg { width: 18px; height: 18px; flex: none; }

.brand { display: flex; align-items: center; justify-content: center; gap: 10px; margin-bottom: 24px; }
.logo {
  display: inline-flex; align-items: center; justify-content: center; width: 34px; height: 34px;
  border-radius: 9px; background: var(--accent); color: var(--on-accent);
}
.logo svg { width: 20px; height: 20px; }
.name { font-size: 18px; font-weight: 650; letter-spacing: -.015em; }

.card {
  padding: 32px; background: var(--card); border: 1px solid var(--line);
  border-radius: 14px; box-shadow: var(--shadow);
}
@media (max-width: 420px) { .card { padding: 24px 20px; } }
.plans { width: 100%; border-collapse: collapse; margin: 8px 0 16px; font-variant-numeric: tabular-nums; }
.plans th, .plans td { padding: 8px 6px; border-bottom: 1px solid var(--line); text-align: right; }
.plans th:first-child { text-align: left; font-weight: 500; color: var(--soft); }
.prose { text-align: left; }
.prose h2 { margin: 18px 0 4px; font-size: 15px; }
.prose p { margin: 0 0 8px; line-height: 1.55; }
.plans small { color: var(--soft); font-weight: 400; }
header { margin-bottom: 24px; }
h1 { font-size: 20px; line-height: 1.35; font-weight: 650; letter-spacing: -.015em; }
.lead { margin-top: 4px; color: var(--soft); font-size: 14px; }
.lead strong { color: var(--ink); font-weight: 600; }

.stack { display: grid; gap: 16px; }
.group { display: grid; gap: 6px; }
label { font-size: 13.5px; font-weight: 550; }
.hint { font-size: 12.5px; color: var(--soft); }
input {
  width: 100%; height: 44px; padding: 0 12px; border: 1px solid var(--field); border-radius: 8px;
  background: var(--card); color: var(--ink); font: inherit;
  transition: border-color .15s, box-shadow .15s;
}
input:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px var(--ring); }
.field { position: relative; }
.field input { padding-right: 64px; }

button {
  display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 44px;
  padding: 0 18px; border: 1px solid var(--accent); border-radius: 8px; background: var(--accent);
  color: var(--on-accent); font: inherit; font-size: 14.5px; font-weight: 550; cursor: pointer;
  transition: background-color .15s, border-color .15s, color .15s;
}
button:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
button:disabled { opacity: .6; cursor: default; }
button.quiet { background: var(--card); border-color: var(--field); color: var(--ink); }
button.quiet:hover { background: var(--hover); border-color: var(--field); }
button.text {
  min-height: 0; padding: 2px; border: 0; background: none; color: var(--accent); font-size: inherit;
}
button.text:hover { background: none; color: var(--accent-hover); text-decoration: underline; }
button.reveal {
  position: absolute; top: 0; right: 0; min-height: 44px; padding: 0 12px; border: 0;
  background: none; color: var(--soft); font-size: 12.5px;
}
button.reveal:hover { background: none; color: var(--ink); }
#submit { margin-top: 4px; }
.pair { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }

.after { margin-top: 20px; text-align: center; font-size: 13.5px; color: var(--soft); }
.who {
  padding: 10px 14px; border: 1px solid var(--line); border-radius: 8px; font-size: 14px;
  overflow-wrap: anywhere;
}
.points { display: grid; gap: 12px; list-style: none; font-size: 14px; margin: 4px 0; }
.points li { display: flex; gap: 12px; align-items: flex-start; }
.points svg { margin-top: 2px; color: var(--accent); }
.account { display: grid; gap: 2px; justify-items: end; }
.account button.choice { width: 100%; text-align: left; overflow-wrap: anywhere; }
button.choice {
  justify-content: space-between; width: 100%; min-height: 52px; text-align: left;
  overflow-wrap: anywhere;
}
button.choice:hover { border-color: var(--accent); }

#message {
  margin-top: 16px; padding: 10px 12px; border-radius: 8px; font-size: 13.5px;
  background: var(--error-bg); color: var(--error);
}
#message.ok { background: var(--hover); color: var(--ink); }
#message:empty { display: none; }
.spinner {
  width: 14px; height: 14px; border-radius: 50%; border: 2px solid currentColor;
  border-right-color: transparent; animation: spin .7s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) {
  * { transition: none !important; }
  .spinner { animation: none; }
}
`;

const icon = (paths: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

export const ICONS = {
  // A stock box, seen from the front.
  box: icon('<path d="M3 9h18v11H3zM5 4h14l2 5H3zM10 13h4"/>'),
  note: icon('<path d="M5 3h14v18H5zM9 8h6M9 12h6M9 16h3"/>'),
  team: icon('<circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.5 2.7-5.5 6-5.5s6 2 6 5.5M16 5.5a3 3 0 0 1 0 5.5M17.5 15c2.2.6 3.5 2.4 3.5 5"/>'),
  off: icon('<path d="M12 3v8M7 6.5a8 8 0 1 0 10 0"/>'),
};

export const BRAND = `<div class="brand"><span class="logo">${ICONS.box}</span><p class="name">Stockroom</p></div>`;
