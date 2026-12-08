import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The SPA builds to dist/, which the Worker serves as static assets (wrangler.toml [assets]).
// In dev, /api and /auth go to `wrangler dev` on :8788 so the browser only ever talks to one origin.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: 5180, proxy: { "/api": "http://localhost:8788", "/auth": "http://localhost:8788" } },
  build: { outDir: "dist", sourcemap: false, target: "es2022" },
});
