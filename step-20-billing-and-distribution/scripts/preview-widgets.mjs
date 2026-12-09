// Shows the built screens in your browser with made-up data: no sign-in, no
// database, nothing deployed. Stop it with Ctrl+C.
//
//   npm run preview:widgets
import { cpSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
// Outside widgets/dist, which every build (and npm test) empties first.
const out = path("../node_modules/.cache/widget-preview");

await build({
  configFile: false,
  root: path("../widgets/preview"),
  logLevel: "warn",
  build: { outDir: out, emptyOutDir: true, modulePreload: false, chunkSizeWarningLimit: 1000 },
});
for (const name of ["orders", "sales-chart", "order-form", "report-status", "dashboard", "forecast", "draft", "import-status", "plan"]) {
  cpSync(path(`../widgets/dist/${name}.html`), `${out}/widgets/${name}.html`);
}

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
