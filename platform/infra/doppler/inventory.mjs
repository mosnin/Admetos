#!/usr/bin/env node
// Lists every environment variable each app reads, by grepping its code, and
// writes the table the Doppler runbook embeds. Names only: values are never
// read. Usage: node inventory.mjs <apps.json> [--markdown]
//
// apps.json: [{ "project": "admetos-accounts", "repo": "/path/to/repo", "paths": ["platform/apps/accounts"], "target": "workers" }]
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const SKIP = new Set(["node_modules", ".git", ".next", "dist", "build", ".turbo", ".vercel", ".wrangler", "coverage", "_generated", ".expo", "ios", "android", "out", ".output", "vendor", "public"]);
const EXT = /\.(ts|tsx|js|mjs|cjs|jsx|py|toml|jsonc|astro|svelte|vue)$/;
const EXAMPLE = /^\.env(\.[a-z.]+)?\.example$|^\.env\.example$|^\.env\.local\.example$|^\.dev\.vars\.example$/;
const PATTERNS = [
  /process\.env\.([A-Z][A-Z0-9_]{1,63})\b/g,
  /process\.env\[\s*["'`]([A-Z][A-Z0-9_]{1,63})["'`]\s*\]/g,
  /import\.meta\.env\.([A-Z][A-Z0-9_]{1,63})\b/g,
  /\benv\.([A-Z][A-Z0-9_]{1,63})\b/g,
  /os\.environ(?:\.get)?[\[(]\s*["']([A-Z][A-Z0-9_]{1,63})["']/g,
  /os\.getenv\(\s*["']([A-Z][A-Z0-9_]{1,63})["']/g,
];
// Runtime-provided or build-system names that are not configuration someone sets.
const IGNORE = new Set(["NODE_ENV", "CI", "VERCEL", "VERCEL_ENV", "VERCEL_URL", "VERCEL_GIT_COMMIT_SHA", "VERCEL_REGION", "PORT", "HOME", "PATH", "PWD", "TZ", "DEV", "PROD", "MODE", "SSR", "BASE_URL", "NEXT_RUNTIME", "HOSTNAME", "TMPDIR", "USER", "SHELL", "LANG", "TERM", "DEBUG", "FORCE_COLOR", "NO_COLOR", "INIT_CWD", "npm_package_version", "GITHUB_ACTIONS", "GITHUB_SHA", "GITHUB_REF", "RUNNER_OS", "VITEST", "JEST_WORKER_ID", "PLAYWRIGHT", "TEST"]);

function* walk(dir) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (SKIP.has(name)) continue;
    const full = join(dir, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) yield* walk(full);
    else if (st.size < 1_000_000 && (EXT.test(name) || EXAMPLE.test(name))) yield full;
  }
}

function isTest(path) {
  return /(^|\/)(test|tests|__tests__|e2e|fixtures)\//.test(path) || /\.(test|spec)\.[a-z]+$/.test(path);
}

/** Names a wrangler file binds to a resource (D1, KV, R2, a Durable Object, a service): not variables. */
function bindings(text) {
  const out = new Set();
  for (const m of text.matchAll(/\b(?:binding|name)\s*=\s*"([A-Z][A-Z0-9_]{1,63})"/g)) out.add(m[1]);
  for (const m of text.matchAll(/"(?:binding|name)"\s*:\s*"([A-Z][A-Z0-9_]{1,63})"/g)) out.add(m[1]);
  return out;
}

export function inventory(app) {
  const found = new Map();
  const bound = new Set();
  for (const base of app.paths) for (const file of walk(join(app.repo, base))) if (/wrangler\.(toml|jsonc)$/.test(file)) for (const b of bindings(readFileSync(file, "utf8"))) bound.add(b);
  for (const base of app.paths) {
    for (const file of walk(join(app.repo, base))) {
      const rel = relative(app.repo, file);
      if (isTest(rel)) continue;
      const text = readFileSync(file, "utf8");
      const names = new Set();
      if (EXAMPLE.test(file.split("/").pop())) {
        for (const line of text.split("\n")) {
          const m = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]{1,63})\s*=/.exec(line);
          if (m) names.add(m[1]);
        }
      } else if (/wrangler\.(toml|jsonc)$/.test(file)) {
        // [vars] keys and the secrets named in comments
        for (const m of text.matchAll(/^\s*([A-Z][A-Z0-9_]{1,63})\s*=/gm)) names.add(m[1]);
        for (const m of text.matchAll(/^#\s+([A-Z][A-Z0-9_]{3,63})\b/gm)) names.add(m[1]);
        for (const m of text.matchAll(/^\s*"([A-Z][A-Z0-9_]{1,63})"\s*:/gm)) names.add(m[1]);
      } else {
        for (const re of PATTERNS) for (const m of text.matchAll(re)) names.add(m[1]);
      }
      for (const n of names) {
        if (IGNORE.has(n) || bound.has(n)) continue;
        const where = found.get(n) ?? new Set();
        where.add(rel.startsWith("convex/") || rel.includes("/convex/") ? "convex" : "app");
        found.set(n, where);
      }
    }
  }
  return [...found.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, where]) => ({ name, where: [...where] }));
}

/** Where a variable is synced: Convex reads its own env; NEXT_PUBLIC_ is a build var; the rest follows the host. */
export function targets(app, v) {
  const out = new Set();
  if (v.where.includes("convex")) out.add("Convex");
  if (v.where.includes("app")) out.add(app.target === "workers" ? "Cloudflare Workers" : app.target === "vercel" ? "Vercel" : app.target === "fly" ? "Fly" : app.target);
  return [...out];
}

export function looksSecret(name) {
  if (/^(NEXT_PUBLIC_|VITE_|PUBLIC_|EXPO_PUBLIC_)/.test(name)) return false;
  if (/(DATABASE|POSTGRES|PG|REDIS|MONGO|DB)_URL$|CONNECTION_STRING|_HEADERS$/.test(name)) return true;
  if (/_SITE_KEY$/.test(name)) return false; // a widget's public key, drawn into the page
  return /(SECRET|TOKEN|KEY|PASSWORD|PRIVATE|CREDENTIAL|DSN|SIGNING|SALT|PEPPER|AUTH)/.test(name) && !/(_ID|_URL|_ISSUER|_AUDIENCE|_REGION|_NAME)$/.test(name);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  const apps = JSON.parse(readFileSync(process.argv[2], "utf8"));
  const lines = [];
  for (const app of apps) {
    const vars = inventory(app);
    lines.push(`### ${app.project}`, "", `Repo \`${app.repoName ?? app.repo.split("/").pop()}\`, ${app.paths.map((p) => `\`${p}\``).join(", ")}. Runs on ${app.host}. Doppler configs: \`dev\`, \`stg\`, \`prd\`.`, "");
    if (!vars.length) {
      lines.push("No environment variables read.", "");
      continue;
    }
    lines.push("| Variable | Secret | Synced to |", "|---|---|---|");
    for (const v of vars) lines.push(`| \`${v.name}\` | ${looksSecret(v.name) ? "yes" : "no"} | ${targets(app, v).join(", ")} |`);
    lines.push("");
  }
  process.stdout.write(lines.join("\n"));
}
