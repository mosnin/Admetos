import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: 5180, proxy: { "/api": "http://localhost:8788", "/auth": "http://localhost:8788" } },
  build: { outDir: "dist", sourcemap: false, target: "es2022" },
});
