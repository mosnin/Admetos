import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The SPA builds to dist/, which the Worker serves as static assets (wrangler.toml [assets]).
// In dev, /api and /auth go to `wrangler dev` on :8788 so the browser only ever talks to one origin.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: 5180, proxy: { "/api": "http://localhost:8788", "/auth": "http://localhost:8788" } },
  // React and the router, and the icon, number, motion and corner libraries, are their own chunks: they change least,
  // so a release that touches only the app leaves them cached. Screens are split in src/app.tsx.
  build: {
    outDir: "dist",
    sourcemap: false,
    target: "es2022",
    rollupOptions: {
      output: {
        manualChunks: (id) =>
          /node_modules\/(\.pnpm\/[^/]+\/node_modules\/)?(react|react-dom|react-router|scheduler)\//.test(id)
            ? "react"
            : /node_modules\/(\.pnpm\/[^/]+\/node_modules\/)?(jiggicons|jiggicons-react|number-flow|@number-flow\/react|figma-squircle|motion|motion-dom|motion-utils|framer-motion)\//.test(id)
              ? "kit"
              : undefined,
      },
    },
  },
});
