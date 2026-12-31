import { defineConfig } from "vite";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";

const routes: string[] = JSON.parse(readFileSync(new URL("./content/routes.json", import.meta.url), "utf8"));
export default defineConfig({
  appType: "mpa",
  resolve: { dedupe: ["react", "react-dom", "motion", "lucide-react", "jszip", "zod"] },
  oxc: { jsx: { runtime: "automatic" } },
  server: { host: "127.0.0.1" },
  build: {
    outDir: "dist",
    target: "es2022",
    rolldownOptions: { input: routes.map(route => resolve(import.meta.dirname, route)) },
  },
});
