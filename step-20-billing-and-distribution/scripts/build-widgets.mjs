// Builds each screen into one self-contained HTML file in widgets/dist/, with its
// script and styles inline, so it loads nothing from anywhere.
//
//   npm run build:widgets
import react from "@vitejs/plugin-react";
import { statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const SCREENS = [
  "orders",
  "sales-chart",
  "order-form",
  "report-status",
  "dashboard",
  "forecast",
  "draft",
  "import-status",
  "plan",
];

for (const [index, name] of SCREENS.entries()) {
  await build({
    configFile: false,
    root: path("../widgets/src"),
    logLevel: "warn",
    plugins: [react(), viteSingleFile()],
    define: { "process.env.NODE_ENV": '"production"' },
    build: {
      outDir: path("../widgets/dist"),
      emptyOutDir: index === 0,
      rollupOptions: { input: path(`../widgets/src/${name}.html`) },
    },
  });
  console.log(`${name}.html ${Math.round(statSync(path(`../widgets/dist/${name}.html`)).size / 1024)} KB`);
}
