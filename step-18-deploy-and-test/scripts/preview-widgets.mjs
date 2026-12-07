// Shows the built screens in your browser with made-up data: no sign-in, no
// database, nothing deployed. Stop it with Ctrl+C.
//
//   npm run preview:widgets
import { cpSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const out = path("../widgets/dist/preview");

await build({
  configFile: false,
  root: path("../widgets/preview"),
  logLevel: "warn",
  build: { outDir: out, emptyOutDir: true, modulePreload: false, chunkSizeWarningLimit: 1000 },
});
cpSync(path("../widgets/dist/orders.html"), `${out}/widgets/orders.html`);
cpSync(path("../widgets/dist/sales-chart.html"), `${out}/widgets/sales-chart.html`);
cpSync(path("../widgets/dist/order-form.html"), `${out}/widgets/order-form.html`);
cpSync(path("../widgets/dist/report-status.html"), `${out}/widgets/report-status.html`);

const PORT = 4599;
createServer((request, response) => {
  const asked = new URL(request.url, "http://localhost").pathname;
  try {
    if (asked.includes("..")) throw new Error("outside the folder");
    const body = readFileSync(out + (asked === "/" ? "/index.html" : asked));
    const type = asked.endsWith(".js") ? "text/javascript" : "text/html; charset=utf-8";
    response.writeHead(200, { "content-type": type }).end(body);
  } catch {
    response.writeHead(404).end("Not found");
  }
  // Only this computer can reach it.
}).listen(PORT, "127.0.0.1", () => console.log(`Open http://127.0.0.1:${PORT}`));
