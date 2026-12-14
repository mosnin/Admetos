// Playwright is not a dependency of this package: CI images and developer machines carry it preinstalled, and a
// browser download has no place in `pnpm install`. It is found here, or the browser half of the harness is skipped.
import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

// Typed loosely on purpose: the harness uses a small, stable part of the API.
/* eslint-disable @typescript-eslint/no-explicit-any */
export type PW = any;

let cached: PW | null | undefined;

export function loadPlaywright(): PW | null {
  if (cached !== undefined) return cached;
  const req = createRequire(import.meta.url);
  const roots = [process.env.PLAYWRIGHT_MODULE, ...(process.env.NODE_PATH ?? "").split(":").filter(Boolean).map((p) => join(p, "playwright"))];
  try {
    roots.push(join(execSync("npm root -g", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(), "playwright"));
  } catch {
    // no global npm root
  }
  for (const r of ["playwright", ...roots]) {
    if (!r) continue;
    try {
      cached = req(r);
      return cached;
    } catch {
      // try the next place
    }
  }
  cached = null;
  return null;
}

/** Chromium, or the preinstalled builds when the pinned one is missing. Null when there is no browser at all. */
export async function launch(): Promise<PW | null> {
  const pw = loadPlaywright();
  if (!pw) return null;
  const args = ["--disable-dev-shm-usage"];
  try {
    return await pw.chromium.launch({ args });
  } catch (first) {
    for (const executablePath of [process.env.CHROMIUM_PATH, "/opt/pw-browsers/chromium_headless_shell", "/opt/pw-browsers/chromium"]) {
      if (!executablePath || !existsSync(executablePath)) continue;
      try {
        return await pw.chromium.launch({ executablePath, args });
      } catch {
        // next
      }
    }
    if (process.env.BENCHMARK_REQUIRE_BROWSER) throw first;
    return null;
  }
}

/** Whether the browser half can run here: Playwright and a Chromium both present. */
export async function browserAvailable(): Promise<boolean> {
  const b = await launch().catch(() => null);
  if (!b) return false;
  await b.close();
  return true;
}
