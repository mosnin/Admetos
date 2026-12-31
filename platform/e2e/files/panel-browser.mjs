import { existsSync } from "node:fs";
import { chromium, firefox, webkit } from "playwright-core";

const browsers = { chromium, firefox, webkit };
export const engine = process.env.FILES_ENGINE ?? "chromium";
if (!Object.hasOwn(browsers, engine)) throw new Error("Choose chromium, firefox or webkit for FILES_ENGINE");

// The focused panel profile needs just its selected engine. Other profiles
// still exercise Chromium-specific APIs such as native file handles.
export function browserPath(name = engine) {
  const bundled = browsers[name].executablePath();
  const paths = name === "chromium" ? [process.env.CHROMIUM_PATH, bundled, "/usr/bin/chromium", "/usr/bin/google-chrome"] : [bundled];
  const binary = paths.find((path) => path && existsSync(path));
  if (binary) return binary;
  const hint = name === "chromium" ? "Set CHROMIUM_PATH or run " : "Run ";
  throw new Error(hint + "pnpm --filter @admetos/e2e exec playwright-core install " + name);
}

export function launchPanelBrowser() {
  return browsers[engine].launch({ executablePath: browserPath() });
}
