import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { dialkit } from "dialkit/vite";
import { type Plugin, defineConfig } from "vite";
import { filesViewImports } from "./files-view-imports";

// lib/tuning's development half is DialKit; a build gets the stand-in, which returns each config's defaults and
// renders nothing, so no DialKit code or CSS ships (test/tuning-bundle.test.ts). Vitest uses the same swap.
export const TUNING_STAND_IN = new URL("./src/lib/tuning/stand-in.ts", import.meta.url).pathname;
export function tuningStandIn(): Plugin {
  return {
    name: "admetos:tuning-stand-in",
    enforce: "pre",
    resolveId: (source, importer) => (source === "./dev" && importer?.replace(/\\/g, "/").endsWith("/src/lib/tuning/index.ts") ? TUNING_STAND_IN : null),
  };
}

// The SPA builds to dist/, which the Worker serves as static assets (wrangler.toml [assets]).
// In dev, /api and /auth go to `wrangler dev` on :8788 so the browser only ever talks to one origin.
export default defineConfig(({ command }) => ({
  // dialkit() is DialKit's dev-server helper (Save in the tuning panel writes a tuned value back to its config);
  // it applies to `vite` (serve) only and is absent from every build.
  plugins: [react(), tailwindcss(), filesViewImports(), command === "build" ? tuningStandIn() : dialkit()],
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
}));
