// Exercise the shared SQLite admission object in local workerd without
// Docker, test tenants, a network service or any Cloudflare credentials.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { script } from "./session-runtime.mjs";

const workers = await Promise.all(
  ["vision", "scanner"].map((name) => script(name, "apps/drive/" + name + "/worker.ts", {}, undefined, { CAPACITY: "Capacity" })),
);
const storage = await mkdtemp(join(tmpdir(), "files-admission-"));
const opts = {
  resourcePersistencePath: storage,
  cf: false,
  host: "127.0.0.1",
  telemetry: { enabled: false },
  enableDevRegistry: false,
  logRequests: false,
  workers,
};
let runtime;
async function start() {
  runtime = new Miniflare(opts);
  await runtime.ready;
}
async function slots(name) {
  const env = await runtime.getDurableObjectNamespace("CAPACITY", name);
  return env.getByName("jobs-v1");
}
async function burst() {
  const group = await slots("vision");
  const claims = await Promise.all(Array.from({ length: 20 }, () => group.acquire()));
  const active = claims.filter(Boolean);
  assert.equal(active.length, 5);
  assert.equal(new Set(active).size, 5);
  assert.equal(claims.filter((id) => id === null).length, 15);
  return active;
}
try {
  await start();
  const ids = await burst();
  const scanner = await slots("scanner");
  const separate = await scanner.acquire();
  assert.ok(separate && !ids.includes(separate));
  await scanner.finish(ids[0]);
  await runtime.dispose();
  runtime = undefined;
  await start();
  const group = await slots("vision");
  assert.equal(await group.acquire(), null);
  await group.finish(separate);
  assert.equal(await group.acquire(), null);
  await Promise.all(ids.flatMap((id) => [group.finish(id), group.finish(id)]));
  const next = await burst();
  assert(next.every((id) => !ids.includes(id)));
  console.log("SQLite capacity: 20 requests, five jobs, isolated services, restart, duplicate releases and fresh jobs passed.");
} finally {
  await runtime?.dispose();
  await rm(storage, { recursive: true, force: true });
}
