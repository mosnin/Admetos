// Run Files inside a disposable Admetos browser with no cloud credentials.
// The same command with --check is an unattended headless integration test.
import { execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const options = new Set(process.argv.slice(2));
for (const opt of options) {
  if (!["--built", "--check", "--pair", "--empty"].includes(opt)) throw Error("Usage: files:local [--built] [--check] [--pair] [--empty]");
}
if (!options.has("--built")) {
  const cwd = fileURLToPath(new URL("../../", import.meta.url));
  const pnpm = process.env.npm_execpath && process.env.npm_config_user_agent?.startsWith("pnpm/") ? process.env.npm_execpath : undefined;
  for (const app of ["contracts", "sdk", "web"]) {
    const args = ["--filter", "@admetos/" + app, "build"];
    execFileSync(pnpm ? process.execPath : "pnpm", pnpm ? [pnpm, ...args] : args, { cwd, stdio: "inherit" });
  }
}

// Miniflare handles terminal signals with process.exit(). Give it a separate
// process group so Ctrl+C first closes the windows and disposes the Workers.
// Even if a child exits early, only this process owns the temporary directory.
const home = await mkdtemp(join(tmpdir(), "admetos-files-local-"));
const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
let child;
function interrupt() {
  if (child?.connected) child.send("stop", () => {});
}
try {
  for (const signal of signals) process.on(signal, interrupt);
  child = fork(new URL("./review-session.mjs", import.meta.url), [...options], {
    detached: process.platform !== "win32",
    env: { ...process.env, TMP: home, TEMP: home, TMPDIR: home },
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  const [code] = await once(child, "exit");
  process.exitCode = code ?? 1;
} finally {
  await rm(home, { force: true, recursive: true, maxRetries: 5, retryDelay: 150 });
  for (const signal of signals) process.off(signal, interrupt);
}
