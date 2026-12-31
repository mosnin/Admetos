// Inspect the production build. A small route file can still pull in the
// whole application through static imports, including shared Rollup chunks.
import assert from "node:assert/strict";
import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

type Manifest = Record<string, { name?: string; file: string; imports?: string[]; dynamicImports?: string[] }>;

function entry(manifest: Manifest, id: string) {
  const chunk = manifest[id];
  assert.ok(chunk, "Unknown module in the Vite manifest: " + id);
  return chunk;
}

function required(manifest: Manifest, root: string) {
  const result = new Set([root]);
  for (const id of result) {
    for (const dependency of entry(manifest, id).imports ?? []) result.add(dependency);
  }
  return result;
}

function dynamic(manifest: Manifest, importer: string, name: string) {
  const id = entry(manifest, importer).dynamicImports?.find((key) => manifest[key]?.name === name);
  assert.ok(id, `${name} should load on demand from ${importer}`);
  return id;
}

export async function checkBrowserBundle(dist: string) {
  const path = join(dist, ".vite/manifest.json");
  const manifest: Manifest = JSON.parse(await readFile(path, "utf8"));
  // The test-only manifest must not become a served Web asset.
  await rm(path);
  const shell = required(manifest, "index.html");
  const route = dynamic(manifest, "index.html", "drive");
  const panel = required(manifest, route);
  assert.ok(!shell.has(route), "Files must remain an on-demand route in the shell");
  for (const name of ["viewer", "inspector", "storage", "inbox", "share-sheet", "pdf-editor", "structured-editor"]) {
    const view = dynamic(manifest, route, name);
    assert.ok(!panel.has(view) && !shell.has(view), name + " is already loaded by the shell or Files");
  }
  const files = new Set([...panel].filter((id) => !shell.has(id)).map((id) => entry(manifest, id).file));
  let bytes = 0;
  for (const file of files) {
    const code = await readFile(join(dist, file));
    bytes += gzipSync(code, { level: 9 }).byteLength;
  }
  console.log(`Files adds ${bytes} gzip bytes in ${files.size} static JavaScript chunks to the shell.`);
  assert.ok(bytes <= 180 * 1024, "The Files route exceeds its 180 KiB gzip budget. Inspect static imports before raising it.");

  // ADR 0050 includes lazy editors and the calculation worker.
  const assets = join(dist, "assets");
  const chunks = (await readdir(assets)).filter((name) => name.endsWith(".js"));
  assert(chunks.some((name) => name.startsWith("calculate.worker-")));
  const retryOwners = new Set<string>();
  for (const name of chunks) {
    const source = await readFile(join(assets, name), "utf8");
    assert.doesNotMatch(source, /ZodError|ZodObject|ZodString|zod\/v4/, name);
    if (source.includes("?files-retry=")) retryOwners.add("assets/" + name);
  }
  assert.ok(retryOwners.has(entry(manifest, route).file), "The Files viewer needs a fresh module URL after a failed import");
  for (const owner of retryOwners) assert.ok(files.has(owner), "View retries escaped the Files route into " + owner);
  console.log("Browser schema boundary passed for", chunks.length, "chunks.");
  return entry(manifest, dynamic(manifest, route, "viewer")).file;
}
