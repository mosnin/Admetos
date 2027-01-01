// Deliver the existing user-facing Connect screen as one portable document.
// The HTTP site and this copy consume the same approved package builder.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "vite";

const root = resolve(import.meta.dirname, "..");
const result = await build({
  configFile: false, root, publicDir: false, logLevel: "error",
  resolve: { dedupe: ["react", "react-dom", "motion", "lucide-react", "jszip", "zod"] },
  oxc: { jsx: { runtime: "automatic" } },
  build: {
    target: "es2022", write: false, cssCodeSplit: false, modulePreload: false,
    assetsInlineLimit: () => true,
    rolldownOptions: {
      input: resolve(root, "src/site/offline.tsx"),
      output: { format: "iife", codeSplitting: false },
    },
  },
});
const files = result.output;
const js = files.find(f => f.type === "chunk")?.code.replace(/\r\n?/g, "\n");
const css = files.find(f => f.fileName.endsWith(".css"))?.source;
if (files.length !== 2 || !js || !css || /<\/script/i.test(js) || /<\/style/i.test(css))
  throw Error("Connect needs a self-contained script and stylesheet");
const hash = createHash("sha256").update(js).digest("base64");
const text = file => readFileSync(resolve(root, file), "utf8");
const licenses = new Map([
  ["Apollo Design · Orbit (adapted for Admetos)", text("platform/apps/web/src/apollo/LICENSE")],
  ["Bencho · Orbit adaptations", text("platform/apps/web/src/apollo/bencho/LICENSE.txt")],
  ["Inter", text("platform/apps/accounts/public/assets/fonts/Inter-LICENSE.txt")],
  ["Client marks", text("platform/packages/site-kit/marks/LICENSE.txt")],
]);
for (const name of [
  "react", "react-dom", "scheduler", "motion", "framer-motion", "motion-dom", "motion-utils",
  "lucide-react", "tailwind-merge", "zod", "tslib", "jszip", "pako", "lie", "immediate",
  "setimmediate", "readable-stream",
]) {
  const dir = resolve(root, "node_modules", name);
  const license = readdirSync(dir).find(v => /^license(?:\.|$)/i.test(v));
  if (!license) throw Error("Missing license for " + name);
  const body = text(resolve(dir, license));
  licenses.set(name, name === "jszip" ? body.split("GPL version 3")[0] : body);
}
const notices = [...licenses].map(([name, value]) => name + "\n" + value.trim()).join("\n\n")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const file = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; script-src 'sha256-${hash}'">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Admetos Connect · Offline</title>
<style>${css}</style>
</head>
<body>
<div id="setup"><p>Open this file in a current browser with JavaScript enabled to prepare a client.</p></div>
<footer>
  <p>This copy runs locally. It does not check your workspace or grant access. Account links open Admetos online.</p>
  <details><summary>Software licenses</summary><pre>${notices}</pre></details>
</footer>
<script>${js}</script>
</body>
</html>`;
mkdirSync(resolve(root, "dist/connect"), { recursive: true });
writeFileSync(resolve(root, "dist/connect/admetos-connect.html"), file);
console.log("Wrote Connect for offline use to dist/connect/admetos-connect.html");
