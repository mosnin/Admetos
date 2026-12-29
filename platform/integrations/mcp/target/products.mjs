// Called by compile.py over pipes. Never load the untrusted target as
// code, read .env files or forward any diagnostics from the adapters.
import { fileURLToPath } from "node:url";
import { readPayload } from "./payload.mjs";
import { createViteServer } from "vitest/node";

const root = fileURLToPath(new URL("../../../", import.meta.url));
try {
  const payload = await readPayload(28 * 1024 * 1024);
  const vite = await createViteServer({
    root, configFile: false, envFile: false, logLevel: "silent",
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] }, ssr: { noExternal: [/^@admetos\//] },
  });
  try {
    const { targetData } = await vite.ssrLoadModule("/e2e/test/mcp-target-data.ts");
    const result = await targetData(payload);
    process.stdout.write(JSON.stringify(result));
  } finally {
    await vite.close();
  }
} catch {
  process.exitCode = 1;
}
