#!/usr/bin/env bash
# Installs packed @admetos tarballs into an empty project, the way a product
# would, then type-checks an import of every public entry point and runs the
# conformance CLI against a valid and an invalid manifest.
# usage: consumer-smoke.sh <dir with .tgz files> <conformance fixtures dir>
set -euo pipefail
tarballs="$(cd "$1" && pwd)"
fixtures="$(cd "$2" && pwd)"
guide="$(cd "$(dirname "$0")/../../platform/docs/sdk/v1" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir "$work/consumer"
cd "$work/consumer"
npm init -y >/dev/null
npm pkg set type=module
npm install --no-audit --no-fund --ignore-scripts \
  "$tarballs"/admetos-contracts-*.tgz "$tarballs"/admetos-sdk-*.tgz "$tarballs"/admetos-conformance-*.tgz \
  typescript@5 @types/node@22.20.8 @types/better-sqlite3@7.6.13 >/dev/null

cat > index.ts <<'TS'
import type { DatabaseSync } from "node:sqlite";
import type BetterSQLite from "better-sqlite3";
import { openOwner, type OwnerBinding } from "@admetos/sdk/owners";
import { sqliteStore } from "@admetos/sdk/storage";
import { AppManifest, DRIVE_PART_BYTES } from "@admetos/contracts";
// Both published overload sets must fit without a cast, even outside the workspace.
function verifyDrivers(builtin: DatabaseSync, native: BetterSQLite.Database, binding: OwnerBinding) {
  sqliteStore(builtin);
  sqliteStore(native);
  openOwner(builtin, binding);
  openOwner(native, binding);
}
import { checkManifest } from "@admetos/sdk";
import { admetosVerifier } from "@admetos/sdk/auth";
import { readBodyBytes, readBodyJson } from "@admetos/sdk/body";
import { filesUrl } from "@admetos/sdk/files";
import { createEvent } from "@admetos/sdk/events";
import { verifyWebhook } from "@admetos/sdk/webhooks";
import { mockIssuer, runConformance } from "@admetos/conformance";
const iss = await mockIssuer();
const v = admetosVerifier({ audience: "demo", jwks: iss.jwks });
// Check the installed Files subpaths through the published exports and
// declarations. This process cannot resolve workspace source aliases.
const item = "urn:admetos:drive:file:fil_0123456789abcdef";
const link = new URL(filesUrl(item));
if (link.pathname !== "/files" || link.searchParams.get("item") !== item) throw new Error("Invalid Files deep link");
const part = await readBodyBytes(new Request(link, { method: "PUT", body: "é" }), DRIVE_PART_BYTES);
if (!part.ok || part.value.byteLength !== 2) throw new Error("Invalid Files part");
const metadata = await readBodyJson(new Request(link, { method: "POST", body: '"é"' }), 3);
if (metadata.ok || metadata.error !== "too_large") throw new Error("Files JSON budget was not enforced");
console.log(typeof AppManifest.parse, typeof checkManifest, typeof v.verifyAccessToken, typeof createEvent, typeof verifyWebhook, typeof runConformance);
TS
cat > tsconfig.json <<'JSON'
{ "compilerOptions": { "target": "ES2022", "module": "NodeNext", "moduleResolution": "NodeNext", "strict": true, "noEmit": true, "lib": ["ES2022", "DOM"] }, "include": ["index.ts"] }
JSON
# Check the complete published export map in both the Node resolver and the TypeScript compiler.
node --input-type=module <<'JS'
import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { SDK_VERSION } from "@admetos/sdk/app";
let index = 0;
for (const part of ["contracts", "sdk", "conformance"]) {
  const pkg = JSON.parse(readFileSync("./node_modules/@admetos/" + part + "/package.json", "utf8"));
  assert.equal(pkg.version, SDK_VERSION);
  for (const entry of Object.keys(pkg.exports)) {
    const name = pkg.name + entry.slice(1);
    await import(name);
    appendFileSync("index.ts", "import * as entry" + index++ + " from " + JSON.stringify(name) + ";\n");
  }
}
console.log("Resolved", index, "published entry points");
JS
node "$guide/../../../e2e/scripts/sdk-size.mjs" "$work/consumer"
node "$guide/../../../scripts/sdk-filter-keys.mjs" "$work/consumer" > "$work/filters.json"
cmp "$guide/evidence/webhooks-keys.json" "$work/filters.json"
# Real MCP gateway bundled against the installed client. All directory and product transports are local.
node "$guide/../../../e2e/scripts/sdk-discovery.mjs" "$work/consumer" > "$work/discovery.json"
cmp "$guide/evidence/discovery.json" "$work/discovery.json"
npx --no-install tsc -p .
node --experimental-strip-types index.ts

npx --no-install admetos-conformance "$fixtures/admetos-app.json"
if npx --no-install admetos-conformance "$fixtures/invalid-app.json"; then
  echo "an invalid manifest passed the CLI" >&2
  exit 1
fi
# The generated app has no access to this consumer's node_modules.
create="$work/consumer/node_modules/.bin/admetos-create"
node "$guide/../../../e2e/scripts/sdk-project-cases.mjs" "$create" "$tarballs"
"$create" "$work/field-notes" --origin https://notes.example.org --packs "$tarballs"
printf 'keep\n' > "$work/field-notes/untouched"
if "$create" "$work/field-notes" || "$create" "$work/field-notes" --template read ||
    "$create" "$work/bad" --template unknown || "$create" "$work/bad" --template read --id accounts ||
    "$create" "$work/bad" --id accounts || "$create" "$work/bad" --origin http://example.org; then
  echo "invalid or existing project accepted" >&2
  exit 1
fi
test "$(cat "$work/field-notes/untouched")" = keep
test ! -e "$work/bad"
cd "$work/field-notes"
npm install --no-audit --no-fund --ignore-scripts >/dev/null
npm test
# The optional Python wheel has its own dependency set. Run it in platform CI.
if [[ "${ADMETOS_REVIEW_PYTHON:-0}" == 1 ]]; then
  bash "$guide/../../../scripts/sdk-python-review.sh" "$work/field-notes"
fi
# Test real SDK clients and the terminal on two isolated generated projects.
node "$guide/../../../e2e/scripts/sdk-result-matrix.mjs" --check
node "$guide/../../../e2e/scripts/sdk-stdio.mjs" "$work/field-notes" --check
node "$guide/../../../e2e/scripts/sdk-stdio.mjs" "$work/field-notes" --modern --check
node "$guide/../../../scripts/sdk-mcp-wire.mjs" "$work/field-notes" --check "$guide/mcp-wire.json"
node "$guide/../../../scripts/sdk-negotiation.mjs" "$work/field-notes" --check "$guide/evidence/negotiation.json"
node "$guide/../../../scripts/sdk-local.mjs" "$work/field-notes"
node "$guide/../../../e2e/scripts/sdk-bundle-audit.mjs" "$work/field-notes" --check
# A caller view must leave invisible tools unresolved. The installed CLI and library must agree.
node "$guide/../../../scripts/sdk-adoption.mjs" "$work/field-notes"
# Compare the installed CLI with all retained finite reader outcomes.
node "$guide/../../../scripts/sdk-contract-review.mjs" "$work/field-notes" --check "$guide/contract-review.json"
# Check fleet envelopes and the capacity timeline independently of timing and memory.
node "$guide/../../../scripts/sdk-demand.mjs" "$work/field-notes" --small > "$work/demand.json"
python3 -IBS "$guide/../../../scripts/sdk-demand.py" --check "$work/demand.json"
node "$guide/../../../scripts/sdk-gate-pair.mjs" "$work/field-notes" --small > "$work/gate-pair.json"
python3 -IBS "$guide/../../../scripts/sdk-gate-pair.py" --check "$work/gate-pair.json"
node "$guide/../../../scripts/sdk-fleet.mjs" "$work/field-notes" > "$work/fleet.json"
node "$guide/../../../scripts/sdk-history.mjs" "$work/field-notes" > "$work/history.json"
node --input-type=module - "$guide/evidence/fleet-node22.json" "$work/fleet.json" \
  "$guide/evidence/history-light22.json" "$work/history.json" <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SDK_VERSION } from "@admetos/sdk/app";
// Keep the recorded release intact. Check both version labels against their
// own artifacts, then compare all portable results across releases.
const current = JSON.parse(readFileSync("./node_modules/@admetos/sdk/package.json", "utf8"));
assert.equal(current.version, SDK_VERSION);
function compare(load, saved, installed) {
  const { sdk: before, ...reference } = load(saved);
  const { sdk: after, ...actual } = load(installed);
  assert.equal(before, "0.9.0");
  assert.equal(after, current.version);
  assert.deepEqual(reference, actual);
}
const fleet = file => JSON.parse(readFileSync(file, "utf8"), (key, value) =>
  ["node", "elapsedMs", "processMaxRssKiB"].includes(key) ? undefined : value);
compare(fleet, process.argv[2], process.argv[3]);
const history = file => JSON.parse(readFileSync(file, "utf8"), (key, value) =>
  ["node", "ms"].includes(key) ? undefined : value);
compare(history, process.argv[4], process.argv[5]);
JS
# Compile the examples readers copy from the guide using only the packed declarations.
node --input-type=module - "$guide" <<'JS'
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
for (const [name, count] of [["quickstart", 7], ["adoption", 1], ["web", 3], ["metrics", 3], ["mcp", 1], ["discovery", 3], ["shared", 6], ["portability", 3], ["approvals", 5], ["geometry", 5], ["directory", 3], ["history", 2], ["demand", 3], ["gate-pair", 2], ["fleet", 3], ["operations", 2], ["owners", 3], ["contraction", 3], ["ranges", 6], ["webhooks", 1]]) {
  const doc = readFileSync(process.argv[2] + "/" + name + ".md", "utf8");
  const examples = [...doc.matchAll(/^```ts\n([\s\S]*?)^```$/gm)];
  assert(examples.length >= count, "Missing examples in " + name);
  const destination = name === "web" ? "web-guide" : name;
  writeFileSync("src/" + destination + ".ts", examples.map(m => m[1]).join("\n"), { flag: "wx" });
}
JS
npx --no-install tsc -p .
node dist/web-guide.js
node dist/metrics.js
node "$guide/../../../scripts/sdk-metrics.mjs" "$work/field-notes" > "$work/metrics.json"
python3 -IBS "$guide/../../../scripts/sdk-metrics.py" "$work/metrics.json"
node "$guide/../../../scripts/sdk-pressure.mjs" "$work/field-notes" --small > "$work/pressure.json"
python3 -IBS "$guide/../../../scripts/sdk-pressure.py" --check "$work/pressure.json"
node "$guide/../../../scripts/sdk-web-flow.mjs" "$work/field-notes" > "$work/web-flow.json"
cmp "$work/web-flow.json" "$guide/evidence/web-flow.json"
node dist/geometry.js
node dist/directory.js
node "$guide/../../../scripts/sdk-directory-batches.mjs" "$work/field-notes" --small > "$work/directory-batches.json"
python3 -IBS "$guide/../../../scripts/sdk-directory-evidence.py" --check "$work/directory-batches.json"
node dist/history.js
node dist/fleet.js
node dist/demand.js
node dist/gate-pair.js
node dist/adoption.js
node dist/ranges.js
node dist/shared.js
test "$(node dist/portability.js)" = 336
node dist/approvals.js
node --input-type=module <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const m = JSON.parse(readFileSync("dist/admetos-app.json", "utf8"));
assert.equal(m.id, "field-notes");
assert.equal(m.publisher.firstParty, false);
assert.equal(m.mcp.url, "https://notes.example.org/mcp");
assert.deepEqual(m.mcp.tools.map(t => t.name), ["get", "receipt", "save"]);
JS
# Check a relocatable, cold install without giving the starter an npm registry.
# Build the kit's vendor directory separately so release artifacts stay untouched.
mkdir "$work/packs"
cp "$tarballs"/admetos-*.tgz "$work/packs/"
node "$guide/../../../scripts/sdk-vendor.mjs" "$work/packs/vendor"
"$create" "$work/job-desk" --origin https://jobs.example.org --packs "$work/packs" --template read
(
  cd "$work/job-desk"
  npm install --offline --cache "$work/job-cache" --ignore-scripts --no-fund --no-audit
  npm test
  node "$guide/../../../scripts/sdk-first-read.mjs" "$work/job-desk" > "$work/first-read.json"
  cmp "$work/first-read.json" "$guide/evidence/first-read.json"
  node "$guide/../../../scripts/sdk-agent-read.mjs" "$work/job-desk" > "$work/agent-read.json"
  cmp "$work/agent-read.json" "$guide/evidence/agent-read.json"
  node "$guide/../../../scripts/sdk-agent-read.mjs" "$work/job-desk" --grouped > "$work/agent-group.json"
  cmp "$work/agent-group.json" "$guide/evidence/agent-read.json"
  node "$guide/../../../scripts/sdk-group-guide.mjs" "$work/job-desk"
  node "$guide/../../../scripts/sdk-group-read.mjs" "$work/job-desk" > "$work/group.json"
  python3 -IBS "$guide/../../../scripts/sdk-group-evidence.py" "$work/group.json"
)
"$create" "$work/offline-notes" --packs "$work/packs" --template notes
cd "$work/offline-notes"
npm install --offline --cache "$work/empty-cache" --ignore-scripts --no-fund --no-audit
npm test
npm run test:owners
npm run test:ranges
npm run demo:agent
npm run demo:graph
npm run demo:worker
npm run demo:inbox
npm run demo:webhook
npm run demo:web
node "$guide/../../../scripts/sdk-local.mjs" "$work/offline-notes"
node "$guide/../../../scripts/sdk-attachment-guide.mjs" "$work/offline-notes"
node "$guide/../../../scripts/sdk-census.mjs" "$work/offline-notes" > "$work/placement.json"
node "$guide/../../../scripts/sdk-assurance-guide.mjs" "$work/offline-notes"
node "$guide/../../../scripts/sdk-vocabulary.mjs" "$work/offline-notes"
node "$guide/../../../scripts/sdk-counter-guide.mjs" "$work/offline-notes"
node "$guide/../../../scripts/sdk-counter.mjs" "$work/offline-notes" > "$work/counter.json"
python3 -IBS "$guide/../../../scripts/sdk-counter-evidence.py" "$work/counter.json"
node "$guide/../../../scripts/sdk-meter-guide.mjs" "$work/offline-notes"
node "$guide/../../../scripts/sdk-meter-load.mjs" "$work/offline-notes" > "$work/meter-admission.json"
python3 -IBS "$guide/../../../scripts/sdk-meter-evidence.py" --admission "$work/meter-admission.json"
python3 -IBS "$guide/../../../scripts/sdk-meter-evidence.py"
node "$guide/../../../scripts/sdk-attachment-check.mjs" "$work/offline-notes" > "$work/attachments.json"
python3 -IBS "$guide/../../../scripts/sdk-attachment-evidence.py" "$work/attachments.json"
node "$guide/../../../e2e/scripts/sdk-starters.mjs" "$work/offline-notes" "$work/job-desk"
# Assemble the creator from the packed release. Its first project must install
# after a move, without the original kit at the relative dependency path.
mkdir "$work/checks" "$work/new checkout"
cp "$guide/../../../scripts/sdk-creator-check.mjs" "$work/checks/"
node "$guide/../../../scripts/sdk-creator-setup.mjs" "$work/consumer" "$work" offline-notes
node "$work/checks/sdk-creator-check.mjs"
node "$work/create.mjs" "$work/team-reports" --template read
mv "$work/team-reports" "$work/new checkout/"
(
  cd "$work/new checkout/team-reports"
  npm ci --offline --cache "$work/moved-cache" --ignore-scripts --no-fund --no-audit
  npm test
)
cd "$work/job-desk"
node --input-type=module - "$guide" <<'JS'
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
const doc = readFileSync(process.argv[2] + "/first-read.md", "utf8");
const examples = [...doc.matchAll(/^```ts\n([\s\S]*?)^```$/gm)];
assert(examples.length >= 2, "Missing first read examples");
writeFileSync("src/guide.ts", examples.map(m => m[1]).join("\n"), { flag: "wx" });
const agent = readFileSync(process.argv[2] + "/residents.md", "utf8");
const caller = [...agent.matchAll(/^```ts\n([\s\S]*?)^```$/gm)];
assert.equal(caller.length, 1, "Missing installed agent example");
writeFileSync("src/agent-guide.ts", caller[0][1], { flag: "wx" });
JS
npx --no-install tsc -p .
echo "consumer smoke passed"
