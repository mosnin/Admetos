#!/usr/bin/env bash
# Installs packed @admetos tarballs into an empty project, the way a product
# would, then type-checks an import of every public entry point and runs the
# conformance CLI against a valid and an invalid manifest.
# usage: consumer-smoke.sh <dir with .tgz files> <conformance fixtures dir>
set -euo pipefail
tarballs="$(cd "$1" && pwd)"
fixtures="$(cd "$2" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cd "$work"
npm init -y >/dev/null
npm pkg set type=module
npm install --no-audit --no-fund --ignore-scripts \
  "$tarballs"/admetos-contracts-*.tgz "$tarballs"/admetos-sdk-*.tgz "$tarballs"/admetos-conformance-*.tgz \
  typescript@5 >/dev/null

cat > index.ts <<'TS'
import { AppManifest, DRIVE_PART_BYTES } from "@admetos/contracts";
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
npx --no-install tsc -p .
node --experimental-strip-types index.ts

npx --no-install admetos-conformance "$fixtures/admetos-app.json"
if npx --no-install admetos-conformance "$fixtures/invalid-app.json"; then
  echo "an invalid manifest passed the CLI" >&2
  exit 1
fi
echo "consumer smoke passed"
