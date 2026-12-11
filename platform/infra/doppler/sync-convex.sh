#!/usr/bin/env bash
# Copies one Doppler config into a Convex deployment's environment.
# Doppler has no native Convex sync, so this is the sync target for the
# Convex-backed products (operate, companyos, glove, pipes).
#
# Usage, from the product repository root (where convex/ lives):
#   DOPPLER_TOKEN=<service token for the config> CONVEX_DEPLOY_KEY=<key> \
#     path/to/sync-convex.sh [prefix-to-skip]
# The prefix defaults to NEXT_PUBLIC_ (those belong to Vercel, not Convex).
# Values go from doppler to convex over a pipe; nothing is written to disk or printed.
set -euo pipefail

: "${DOPPLER_TOKEN:?set DOPPLER_TOKEN to a service token for the config to sync}"
: "${CONVEX_DEPLOY_KEY:?set CONVEX_DEPLOY_KEY for the target deployment}"

doppler secrets download --no-file --format json | node -e '
  const { execFileSync } = require("node:child_process");
  const skip = process.argv[1] || "";
  let raw = "";
  process.stdin.on("data", (c) => (raw += c)).on("end", () => {
    for (const [name, value] of Object.entries(JSON.parse(raw))) {
      if (name.startsWith("DOPPLER_") || (skip && name.startsWith(skip))) continue;
      execFileSync("npx", ["--yes", "convex", "env", "set", name, String(value)], { stdio: ["ignore", "ignore", "inherit"] });
      console.log("synced " + name);
    }
  });' "${1:-NEXT_PUBLIC_}"
