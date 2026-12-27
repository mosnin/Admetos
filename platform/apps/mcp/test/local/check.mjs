import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { unstable_dev } from "wrangler";

process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const worker = await unstable_dev("admission.ts", {
  config: "wrangler.toml", ip: "127.0.0.1", port: 0, inspectorPort: 0,
  persist: false, local: true, logLevel: "error",
  experimental: { disableExperimentalWarning: true, disableDevRegistry: true },
});
try {
  const result = await worker.fetch();
  const body = await result.text();
  assert.equal(result.status, 200, body);
  assert.deepEqual(JSON.parse(body), { before: "absent", owners: 1, waiting: 31, pending: "submitted", conflict: "conflict", after: "complete" });
  console.log("Local workerd · 32 reservations, one owner. Conflict and completion verified.");
} finally {
  await worker.stop();
}
