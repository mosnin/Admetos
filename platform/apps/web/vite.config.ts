import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { filesViewImports } from "./files-view-imports";

export default defineConfig({
  resolve: { alias: { "@orbit/core/icons": fileURLToPath(new URL("./.apollo/packages/orbit/src/icons/index.ts", import.meta.url)) } },
  plugins: [react(), tailwindcss(), filesViewImports()],
  server: { port: 5180, proxy: { "/api": "http://localhost:8788", "/auth": "http://localhost:8788" } },
  // React and the router, and the number and motion libraries, are their own chunks: they change least,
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
            : /node_modules\/(\.pnpm\/[^/]+\/node_modules\/)?(number-flow|@number-flow\/react|motion|motion-dom|motion-utils|framer-motion)\//.test(id)
              ? "kit"
              : undefined,
      },
    },
  },
});
