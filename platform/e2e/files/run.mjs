// One-command acceptance run. No remote configuration, browser account,
// Cloudflare credentials, shared local state or persistent services required.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
import { restoreDrill } from "./restore.mjs";
import { stageLargeTransfer } from "./large.mjs";

const panelOnly = process.argv.includes("--panel");
if (panelOnly && process.env.FILES_TEST_RESTORE === "only") throw new Error("Choose one Files test profile.");
const platform = fileURLToPath(new URL("../../", import.meta.url));
const chrome = [process.env.CHROMIUM_PATH, chromium.executablePath(), "/usr/bin/chromium", "/usr/bin/google-chrome"].find(
  (p) => p && existsSync(p),
);
if (!chrome) throw new Error("Set CHROMIUM_PATH or run pnpm --filter @admetos/e2e exec playwright-core install chromium");
const port = Number(new URL(origin).port);
// Keep large R2 objects on a dedicated volume without moving Chromium's
// temporary profile. Only delete the directory created by this invocation.
const state = await mkdtemp(join(resolve(process.env.FILES_TEST_STATE_DIR || tmpdir()), "admetos-files-"));
const env = { ...process.env, FILES_APP_BROWSER:"1", WRANGLER_SEND_METRICS: "false", CHROMIUM_PATH: chrome };
const children = new Set();

function start(command, args, quiet = false) {
  const child = spawn(command, args, {
    cwd: platform,
    env,
    stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit",
    detached: process.platform !== "win32",
  });
  children.add(child);
  child.once("exit", () => children.delete(child));
  if (quiet) {
    const print = (chunk) => process.stderr.write(chunk.toString().replace(/(uploads|requests|\/r)\/[^/\s?]+/g, "$1/[redacted]"));
    child.stdout.on("data", print);
    child.stderr.on("data", print);
  }
  return child;
}
function signal(child, code) {
  if (!child.pid || !children.has(child)) return;
  try {
    if (process.platform === "win32") child.kill(code);
    else process.kill(-child.pid, code);
  } catch (e) {
    if (e.code !== "ESRCH") throw e;
  }
}
async function stop(child) {
  if (!child || !children.has(child)) return;
  const done = once(child, "exit");
  const timer = setTimeout(() => signal(child, "SIGKILL"), 5000);
  try {
    signal(child, "SIGTERM");
    await done;
  } finally {
    clearTimeout(timer);
  }
}
async function run(command, ...args) {
  const [code] = await once(start(command, args), "exit");
  if (code !== 0) throw new Error(command + " " + args.join(" ") + " exited with " + code);
}
async function available() {
  const check = createServer();
  check.listen(port, "127.0.0.1");
  try {
    await once(check, "listening");
  } catch {
    throw new Error("Files testing requires a free loopback port " + port + ". No existing service was contacted.");
  } finally {
    if (check.listening) await new Promise((r) => check.close(r));
  }
}
const wrangler = ["--filter", "@admetos/drive", "exec", "wrangler"];
const web = "../../e2e/files/web.toml",
  collab = "../../e2e/files/collab.toml",
  store = "../../e2e/files/store.toml";
let worker, active = state;
async function serve(directory=active) {
  await available();
  worker = start(
    "pnpm",
    [
      ...wrangler,
      "dev",
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--config",
      web,
      "--config",
      store,
      "--config",
      collab,
      "--persist-to",
      directory,
      "--log-level",
      "error",
      "--show-interactive-dev-session=false",
    ],
    true,
  );
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline && children.has(worker)) {
    // On a cold restart the first probe can time out between receiving
    // the headers and reading the sentinel. Retry both under one deadline.
    const ready = await fetch(origin + "/api/test-only/ready", { signal: AbortSignal.timeout(3000), redirect: "manual" })
      .then(async response => response.ok && (await response.text()) === "files-loopback")
      .catch(() => false);
    if (ready) return;
    await delay(200);
  }
  throw new Error("The loopback Files fixture failed to start");
}

for (const event of ["SIGINT", "SIGTERM"]) {
  process.once(event, () => {
    process.exitCode = event === "SIGINT" ? 130 : 143;
    for (const child of children) signal(child, "SIGTERM");
  });
}
try {
  await available();
  if (env.FILES_TEST_RESTORE !== "only") {
    if (!panelOnly) {
      await run(process.execPath, "e2e/files/health.mjs");
      await run(process.execPath, "e2e/files/processor-capacity.mjs");
      await run("python3", "e2e/files/check-psd.py");
    }
    await run("pnpm", "--filter", "@admetos/contracts", "build");
    await run("pnpm", "--filter", "@admetos/sdk", "build");
    await run("pnpm", "--filter", "@admetos/web", "build");
    // ADR 0050 includes lazy editors and the calculation worker.
    const assets = join(platform, "apps/web/dist/assets");
    const chunks = (await readdir(assets)).filter((name) => name.endsWith(".js"));
    assert(chunks.some((name) => name.startsWith("calculate.worker-")));
    for (const name of chunks) {
      assert.doesNotMatch(await readFile(join(assets, name), "utf8"), /ZodError|ZodObject|ZodString|zod\/v4/, name);
    }
    console.log("Browser schema boundary passed for", chunks.length, "chunks.");
    if (!panelOnly) {
      await run(process.execPath, "e2e/files/signed-session.mjs");
      await run(process.execPath, "e2e/files/session-editor.mjs");
      await run(process.execPath, "e2e/files/local-review.mjs", "--built", "--check");
      await run("pnpm", "--filter", "@admetos/accounts", "exec", "vitest", "run", "test/files-authority.test.ts", "--testTimeout=30000");
      await run("pnpm", "--filter", "@admetos/e2e", "exec", "vitest", "run", "test/files.test.ts", "test/files-settlement.test.ts", "--testTimeout=30000");
    }
  }
  await run("pnpm", ...wrangler, "d1", "migrations", "apply", "DB", "--local", "--config", store, "--persist-to", state);
  await run("pnpm", ...wrangler, "d1", "migrations", "apply", "COLLAB_DB", "--local", "--config", collab, "--persist-to", state);
  await serve();
  if (panelOnly) {
    await panelScenarios();
  } else {
    await run(process.execPath, "e2e/files/smoke.mjs");
    active = await restoreDrill(state, () => stop(worker), serve);
    if (env.FILES_TEST_RESTORE !== "only") await afterRecovery();
  }
} finally {
  await Promise.all([...children].map(stop));
  await rm(state, { recursive: true, force: true });
}

// The focused profile exercises the same built Web bundle, local Workers,
// D1 migrations and browser scenarios as the complete release run.
async function panelScenarios() {
  await run(process.execPath, "e2e/files/selection.mjs");
  if (env.FILES_TEST_SELECTION === "large") await run(process.execPath, "e2e/files/selection-scale.mjs");
  await run(process.execPath, "e2e/files/navigation.mjs");
  await run(process.execPath, "e2e/files/box-select.mjs");
  await run(process.execPath, "e2e/files/drag-folders.mjs");
  await run(process.execPath, "e2e/files/accessibility.mjs");
}

async function afterRecovery() {
  const large = env.FILES_TEST_LARGE;
  const verifyLargeTransfer = large === "1" || large === "max" ? await stageLargeTransfer(chrome, large === "max") : undefined;

  // Prove the actual R2 body, D1 metadata, in-flight reservation and part
  // acknowledgements survive replacing both Workers and the local runtime.
  const owner = as("owner");
  const data = new TextEncoder().encode("Across a restart");
  const saved = await upload("Saved.txt", data, { space: "private" });
  const queued = await owner.post("/uploads", { name: "Pending.txt", bytes: data.length, space: "private" });
  await owner.part(queued.handle, 1, data);
  await stop(worker);
  await serve();
  if (verifyLargeTransfer) await verifyLargeTransfer();
  const path = "/files/" + saved.id + "/content?v=" + saved.versionId;
  assert.deepEqual(new Uint8Array(await (await owner.request(path)).arrayBuffer()), data);
  await as("member").request(path, undefined, 404);
  const current = await owner.get("/uploads/" + queued.handle);
  assert.deepEqual(current.received, [1]);
  const next = await owner.post("/uploads/" + queued.handle + "/complete");
  assert.notEqual(next.id, saved.id);
  assert.equal((await owner.get("/usage")).reservedBytes, 0);
  console.log("Persisted object, access controls and in-progress upload recovery after a workerd restart passed");

  await run(process.execPath, "e2e/files/browser.mjs");
  await run(process.execPath, "e2e/files/picker.mjs");
  await run(process.execPath, "e2e/files/product-actions.mjs");
  await run(process.execPath, "e2e/files/linked.mjs");
  await run(process.execPath, "e2e/files/viewer-actions.mjs");
  await run(process.execPath, "e2e/files/templates.mjs");
  await run(process.execPath, "e2e/files/readers.mjs");
  await run(process.execPath, "e2e/files/side-reader.mjs");
  await run(process.execPath, "e2e/files/drop.mjs");
  await run(process.execPath, "e2e/files/paste.mjs");
  await run(process.execPath, "e2e/files/depth.mjs");
  await run(process.execPath, "e2e/files/trash.mjs");
  await run(process.execPath, "e2e/files/format-guide.mjs");
  await run(process.execPath, "e2e/files/vector.mjs");
  await run(process.execPath, "e2e/files/notebook.mjs");
  await run(process.execPath, "e2e/files/offline.mjs");
  await run(process.execPath, "e2e/files/offline-members.mjs");
  await run(process.execPath, "e2e/files/offline-media.mjs");
  await run(process.execPath, "e2e/files/offline-batch.mjs");
  await run(process.execPath, "e2e/files/offline-office.mjs");
  await run(process.execPath, "e2e/files/capture.mjs");
  await run(process.execPath, "e2e/files/approvals.mjs");
  await run(process.execPath, "e2e/files/local-edit.mjs");
  await run(process.execPath, "e2e/files/changes.mjs");
  await run(process.execPath, "e2e/files/sources.mjs");
  await run(process.execPath, "e2e/files/compare-sources.mjs");
  await run(process.execPath, "e2e/files/save-excerpts.mjs");
  await run(process.execPath, "e2e/files/picker-upload.mjs");
  await run(process.execPath, "e2e/files/access-review.mjs");
  await run(process.execPath, "e2e/files/expiry.mjs");
  await run(process.execPath, "e2e/files/share-people.mjs");
  await run(process.execPath, "e2e/files/invitation.mjs");
  await run(process.execPath, "e2e/files/visitor.mjs");
  await run(process.execPath, "e2e/files/handoff.mjs");
  await run(process.execPath, "e2e/files/delivery.mjs");
  await run(process.execPath, "e2e/files/export-sessions.mjs");
  await run(process.execPath, "e2e/files/folder-sync.mjs");
  await run(process.execPath, "e2e/files/encryption.mjs");
  await run(process.execPath, "e2e/files/workspaces.mjs");
  await run(process.execPath, "e2e/files/account-copies.mjs");
  await run(process.execPath, "e2e/files/preservation.mjs");
  await run(process.execPath, "e2e/files/live.mjs");
  await run(process.execPath, "e2e/files/coedit.mjs");
  await run(process.execPath, "e2e/files/live-comments.mjs");
  await run(process.execPath, "e2e/files/source-comments.mjs");
  await run(process.execPath, "e2e/files/workbook.mjs");
  await run(process.execPath, "e2e/files/writer.mjs");
  await run(process.execPath, "e2e/files/deck.mjs");
  await run(process.execPath, "e2e/files/search.mjs");
  await run(process.execPath, "e2e/files/text-sections.mjs");
  await run(process.execPath, "e2e/files/find-long.mjs");
  await run(process.execPath, "e2e/files/search-locations.mjs");
  await run(process.execPath, "e2e/files/dense-cells.mjs");
  await run(process.execPath, "e2e/files/share-search.mjs");
  await run(process.execPath, "e2e/files/trash-search.mjs");
  await run(process.execPath, "e2e/files/meeting.mjs");
  await run(process.execPath, "e2e/files/linked-meeting.mjs");
  await run(process.execPath, "e2e/files/project.mjs");
  await run(process.execPath, "e2e/files/work.mjs");
  await run(process.execPath, "e2e/files/digest.mjs");
  await run(process.execPath, "e2e/files/activity.mjs");
  await run(process.execPath, "e2e/files/device.mjs");
  await run(process.execPath, "e2e/files/records.mjs");
  await run(process.execPath, "e2e/files/assist.mjs");
  await run(process.execPath, "e2e/files/label-checks.mjs");
  await run(process.execPath, "e2e/files/library-roles.mjs");
  await run(process.execPath, "e2e/files/budgets.mjs");
  await run(process.execPath, "e2e/files/team-move.mjs");
  await run(process.execPath, "e2e/files/imports.mjs");
  if (verifyLargeTransfer) await run(process.execPath, "e2e/files/import-stream.mjs");
  await run(process.execPath, "e2e/files/time-recovery.mjs");
  await run(process.execPath, "e2e/files/recovery-clock.mjs");
  await run(process.execPath, "e2e/files/archive-parts.mjs");
  await run(process.execPath, "e2e/files/rooms.mjs");
  await run(process.execPath, "e2e/files/comment-links.mjs");
  await run(process.execPath, "e2e/files/annotations.mjs");
  await run(process.execPath, "e2e/files/position-links.mjs");
  await run(process.execPath, "e2e/files/media-review.mjs");
  await run(process.execPath, "e2e/files/stream-recovery.mjs");
  await run(process.execPath, "e2e/files/caption-stamp.mjs");
  if (env.FILES_FFMPEG) await run(process.execPath, "e2e/files/video-comments.mjs");
  await run(process.execPath, "e2e/files/structured.mjs");
  await run(process.execPath, "e2e/files/pdf-markup.mjs");
  await run(process.execPath, "e2e/files/pdf-parts.mjs");
  await run(process.execPath, "e2e/files/zip-browsing.mjs");
  await run(process.execPath, "e2e/files/messages.mjs");
  await run(process.execPath, "e2e/files/iwork.mjs");
  await run(process.execPath, "e2e/files/epub.mjs");
  await run(process.execPath, "e2e/files/tar.mjs");
  await run(process.execPath, "e2e/files/packed.mjs");
  await run(process.execPath, "e2e/files/zip-parts.mjs");
  if (verifyLargeTransfer) await run(process.execPath, "e2e/files/zip-member.mjs");
  await run(process.execPath, "e2e/files/photos.mjs");
  await run(process.execPath, "e2e/files/storage-meter.mjs");
  await run(process.execPath, "e2e/files/costs.mjs");
  await run(process.execPath, "e2e/files/integrity.mjs");
  await run(process.execPath, "e2e/files/checked-download.mjs");
  await run(process.execPath, "e2e/files/device-download.mjs");
  await run(process.execPath, "e2e/files/capacity.mjs");
  await run(process.execPath, "e2e/files/links.mjs");
  await run(process.execPath, "e2e/files/upload-links.mjs");
  await run(process.execPath, "e2e/files/recovery.mjs");
  await run(process.execPath, "e2e/files/recovery-batch.mjs");
  await run(process.execPath, "e2e/files/folder-recovery.mjs");
  await run(process.execPath, "e2e/files/upload-network.mjs");
  await run(process.execPath, "e2e/files/transfer-meter.mjs");
  await run(process.execPath, "e2e/files/drafts.mjs");
  await run(process.execPath, "e2e/files/code.mjs");
  await run(process.execPath, "e2e/files/sheet-view.mjs");
  await run(process.execPath, "e2e/files/sheet-edit.mjs");
  await run(process.execPath, "e2e/files/draft-space.mjs");
  await panelScenarios();
  await run(process.execPath, "e2e/files/desktop.mjs");
  await run(process.execPath, "e2e/files/desktop-ui.mjs");
  await run(process.execPath, "e2e/files/filing.mjs");
  await run(process.execPath, "e2e/files/tab-clipboard.mjs");
  await run(process.execPath, "e2e/files/appearance.mjs");
  await run(process.execPath, "e2e/files/home.mjs");
  await run(process.execPath, "e2e/files/version-review.mjs");
  if (env.FILES_TEST_LOAD === "1") await run(process.execPath, "e2e/files/load.mjs");
  if (env.FILES_TEST_SCREEN_READER === "1") await run(process.execPath, "e2e/files/screen-reader.mjs");
  env.FILES_HOST_BUILD = join(state, "files-host");
  await run("pnpm", "--filter", "@admetos/web", "build", "--mode", "files-test", "--outDir", env.FILES_HOST_BUILD);
  await run(process.execPath, "e2e/files/composer.mjs");
}
