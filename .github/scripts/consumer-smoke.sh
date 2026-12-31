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
  typescript@5 zod@4 >/dev/null

cat > index.ts <<'TS'
import { AppManifest, MCP_STATELESS_VERSION, McpBoundary, mcpAccess, compareMcpBoundaries, nativeMcpName, resolveMcpName } from "@admetos/contracts";
import { checkManifest } from "@admetos/sdk";
import { admetosVerifier } from "@admetos/sdk/auth";
import { createEvent } from "@admetos/sdk/events";
import { createMcpProduct, defineMcpTool, defineMcpCatalog, defineMcpRead, bindMcpReadCatalog, MCP_COMMANDS_SQL } from "@admetos/sdk/mcp";
import { defineMcpLocalRead, createMcpReadAdapter, type McpLocalKey } from "@admetos/sdk/mcp-local";
import { d1McpCommands, postgresMcpCommands, prunePostgresMcpCommands, MCP_POSTGRES_COMMANDS_SQL } from "@admetos/sdk/mcp-commands";
import { scaffoldMcpStore } from "@admetos/conformance/mcp-store";
import { protocol } from "@admetos/sdk/mcp-wire";
import { createMcpPolicyHandler, type McpPolicyAuthority } from "@admetos/sdk/mcp-policy";
import {
  createGatewayClient, createGatewayProofs, planMcpReadChecks, mcpReadPlanBudget, type GatewayGuide,
} from "@admetos/sdk/mcp-client";
import { connectGatewayOAuth, GatewayOAuthError, registerGatewayOAuth } from "@admetos/sdk/mcp-oauth";
import { z } from "zod";
import { verifyWebhook } from "@admetos/sdk/webhooks";
import {
  mockIssuer, runConformance, planMcpAdoption, prepareMcpAdoption, prepareMcpPilot, buildMcpPilotListing, verifyMcpPilotReads, prepareMcpGuide, verifyMcpGuide, prepareMcpClientGuide,
  stageMcpProduct, recordMcpRelease, upgradeMcpProduct, compareMcpReceipts,
  TEST_MCP_OTHER_ORG_ID, TEST_ORG, verifyMcpPilotIsolation,
  verifyMcpProposal, verifyMcpCommands, verifyMcpCommandOrder, verifyMcpPolicyService,
  type McpPolicySandbox, MCP_POLICY_SERVICE_FORMAT,
  verifyMcpMandateHistory, MCP_MANDATE_HISTORY,
} from "@admetos/conformance";
if (!verifyMcpMandateHistory({
  format: MCP_MANDATE_HISTORY, budget: { calls: 1 },
  before: { calls: 0, records: 0, recipients: 0, credits: 0 },
  after: { calls: 1, records: 0, recipients: 0, credits: 0 },
  samples: [{ begin: 0, end: 1, result: "applied", records: 0, recipients: 0 }],
}).ok) throw Error("Missing conformance history support");
const unused = async (): Promise<never> => { throw Error("Unauthenticated policy dispatch"); };
const authority: McpPolicyAuthority = {
  policy: { decide: unused }, approvals: { open: unused, state: unused, report: unused },
};
const receive = createMcpPolicyHandler({
  ...authority, base: "https://policy.example.org", issuer: "https://accounts.example.org",
  clientId: "example", jwks: unused,
});
if ((await receive(new Request("https://policy.example.org/api/v2/enforce", { method: "POST" }))).status !== 401) {
  throw Error("Packed policy receiver accepted a request without a service credential");
}
let cleaned = false;
const policyStop: McpPolicySandbox = {
  mode: "disposable", async provision() { throw Error("No service configured"); },
  async dispose() { cleaned = true; },
};
const check = await verifyMcpPolicyService(policyStop);
if (check.ok || check.approved || check.format !== MCP_POLICY_SERVICE_FORMAT ||
    check.stage !== "provision" || !cleaned) throw Error("Packed policy conformance failed");
if (typeof verifyMcpProposal !== "function" || typeof scaffoldMcpStore !== "function" || typeof verifyMcpCommandOrder !== "function" ||
    typeof d1McpCommands !== "function" || typeof prunePostgresMcpCommands !== "function" ||
    !MCP_POSTGRES_COMMANDS_SQL.includes("admetos_mcp.commands") ||
    (await verifyMcpCommands({ open: () => postgresMcpCommands(async () => []) })).ok) {
  throw Error("Packed command store or proposal exports failed their offline check");
}
const sample = defineMcpCatalog("notes", "https://notes.example.org/mcp", [defineMcpTool({
  policy: { name: "read_note", effect: "read", output: "untrusted", access: { principals: ["person"], scopes: ["context:read"] } },
  description: "Get one workspace note.",
  input: z.strictObject({ id: z.string() }),
  output: z.strictObject({ id: z.string() }),
  execute: async (_, args) => ({ id: args.id }),
})]);
const server = createMcpProduct({ catalog: sample, version: "1", authorize: async () => false });
const consumer = createGatewayClient({ client: { name: "consumer", version: "1" }, url: "https://gateway.example.org/acme" });
const guide: GatewayGuide = { server: "https://gateway.example.org/other", skill: {
  uri: "admetos://products/admetos-app-drive/SKILL.md",
  frontmatter: { name: "admetos-app-drive", description: "Read a file." }, resources: [],
} };
const refusedGuide = await consumer.readGuide({ approved: guide, token: "local", signal: AbortSignal.abort() })
  .then(() => false, error => error instanceof TypeError && error.message === "Invalid Admetos guide approval");
if (!refusedGuide) throw Error("Unapproved guide was accepted");
if (typeof planMcpAdoption !== "function" || typeof prepareMcpAdoption !== "function" || typeof prepareMcpGuide !== "function" ||
    typeof verifyMcpGuide !== "function" || typeof prepareMcpClientGuide !== "function" ||
    resolveMcpName(nativeMcpName("notes", "get.note")!)?.tool !== "get.note") {
  throw Error("Packed MCP adoption exports failed their offline check");
}
// Compile and run the same public read implementation through the
// worksheet, listing and approved-subset binding across package boundaries.
const notes = {
  manifestVersion: 1, id: "notes", name: "Notes", description: "Workspace notes.",
  homepage: "https://notes.example.org", publisher: { name: "Example", url: "https://example.org" },
  auth: { redirectUris: ["https://notes.example.org/callback"], backchannelLogoutUri: "https://notes.example.org/logout",
    scopes: ["openid", "context:read"] },
  mcp: { url: sample.mcp.url, tools: [
    { name: "read_note", effect: "read", output: "untrusted" },
    { name: "find_notes", effect: "read", output: "untrusted" },
  ] },
};
const handlers = { read_note: defineMcpRead({
  description: "Read one note by id.",
  input: z.strictObject({ id: z.string().max(64) }),
  output: z.strictObject({ id: z.string().max(64) }),
  execute: async (_, args) => ({ id: args.id }),
}) };
const worksheet = await planMcpAdoption(notes);
if (!worksheet.ok) throw Error(worksheet.problems.join(", "));
worksheet.plan.tools[0]!.access = { principals: ["person"], scopes: ["context:read"] };
const pilot = await buildMcpPilotListing(notes, worksheet.plan, handlers);
if (!pilot.ok) throw Error(pilot.problems.join(", "));
const prepared = await prepareMcpPilot(notes, worksheet.plan, pilot.listing, ["read_note"]);
if (!prepared.ok) throw Error(prepared.problems.join(", "));
const bound = bindMcpReadCatalog(prepared.candidate, handlers);
if (bound.tools[0]?.wire.name !== "read_note" || typeof consumer.readMany !== "function" ||
    typeof stageMcpProduct !== "function" || typeof recordMcpRelease !== "function" || typeof upgradeMcpProduct !== "function") {
  throw Error("Packed read or release exports failed their offline check");
}
const typed = createMcpReadAdapter({
  appId: notes.id, url: notes.mcp.url,
  reads: [defineMcpLocalRead({
    name: "read_note", description: "Read one note by id.",
    input: z.strictObject({ id: z.string().max(64) }), output: z.strictObject({ id: z.string().max(64) }),
    authorize: (ctx, input) => ctx.kind === "person" && input.id === "visible",
    query: async () => null,
  })],
});
const local = typed.connect({ manifest: prepared.candidate, lookup: async (_key: McpLocalKey) => null });
if (local.catalog.tools[0]?.wire.name !== "read_note" || typeof local.loadAuthorization !== "function" ||
    typeof consumer.readGroup !== "function") throw Error("Packed local adapter did not load");
const proof = await verifyMcpPilotReads({
  manifest: prepared.candidate, listing: pilot.listing,
  cases: [{ tool: "read_note", principal: "person", role: "member",
    arguments: { id: "visible" }, expected: { id: "visible" }, deniedArguments: { id: "other" } }],
  create() {
    let allowed = true;
    return { catalog: bound, authorize: (p, action) => p.kind === "person" && allowed && action.args?.id === "visible",
      revoke() { allowed = false; } };
  },
});
if (!proof.ok || proof.executions !== 1 || proof.denials !== 2 || proof.listingDigest !== pilot.report.listingDigest) {
  throw Error("The packed read pilot did not enforce record and revocation checks");
}
const isolation = await verifyMcpPilotIsolation({
  manifest: prepared.candidate, listing: pilot.listing,
  cases: (["member", "admin", "owner"] as const).map(role => ({
    tool: "read_note", principal: "person", role,
    arguments: { id: "visible" }, expected: { id: "visible" }, other: { access: "deny" },
  })),
  create() {
    let live = true;
    return { catalog: bound, authorize: p => p.org.id === TEST_ORG.id && live, revoke() { live = false; } };
  },
});
if (!isolation.ok || isolation.executions !== 6 || isolation.denials !== 12 || isolation.rolePairs !== 3 ||
    TEST_MCP_OTHER_ORG_ID === TEST_ORG.id || isolation.listingDigest !== proof.listingDigest ||
    typeof consumer.prepareReadList !== "function" || mcpReadPlanBudget(64, 12).maxProductListings !== 20 ||
    planMcpReadChecks(["notes_read_note"]).groups[0]?.includeReadGuards !== true) {
  throw Error("Packed read isolation or planning check failed");
}
if (typeof compareMcpReceipts !== "function" ||
    compareMcpBoundaries("person", { version: 1, mode: "inherit" }, { version: 1, mode: "off" }).relation !== "narrower") {
  throw Error("Packed MCP comparison exports failed their offline check");
}
if (typeof consumer.pages !== "function" || sample.mcp.protocolVersion !== MCP_STATELESS_VERSION || typeof protocol !== "function" ||
    !MCP_COMMANDS_SQL.includes("org_id") || !mcpAccess([McpBoundary.parse({ version: 1, mode: "off" })]).restricted ||
    (await server.fetch(new Request(sample.mcp.url, { method: "POST" }))).status !== 401) {
  throw Error("Packed MCP adapter failed its offline check");
}
const issuer = "https://accounts.example.invalid";
const gatewayBase = "https://gateway.example.invalid";
const proofs = await createGatewayProofs({ issuer, url: gatewayBase + "/acme" });
const stopped = await registerGatewayOAuth({
  issuer, gatewayBase, redirectUri: "http://127.0.0.1:52123/callback", client: { name: "Demo", version: "1" },
  workspace: "acme", scopes: ["drive:read"], signal: AbortSignal.abort(), fetch: async () => { throw Error(); },
}).catch(error => error instanceof GatewayOAuthError && error.stage === "cancelled");
if (typeof connectGatewayOAuth !== "function" || stopped !== true || (await proofs.tokenProof()).split(".").length !== 3) {
  throw Error("Packed MCP authorization failed its offline check");
}
const iss = await mockIssuer();
const v = admetosVerifier({ audience: "demo", jwks: iss.jwks });
console.log(typeof AppManifest.parse, typeof checkManifest, typeof v.verifyAccessToken, typeof createEvent, typeof verifyWebhook, typeof runConformance);
TS
cat > tsconfig.json <<'JSON'
{ "compilerOptions": { "target": "ES2022", "module": "NodeNext", "moduleResolution": "NodeNext", "strict": true, "noEmit": true, "lib": ["ES2022", "DOM"] }, "include": ["index.ts"] }
JSON
npx --no-install tsc -p .
node --experimental-strip-types index.ts
capture=$(node --input-type=module <<'JS'
import { canonicalJson, NO_USE } from "@admetos/contracts";
import { MCP_MANDATE_HISTORY } from "@admetos/conformance";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
const text = canonicalJson({
  format: MCP_MANDATE_HISTORY, budget: { calls: 1 }, before: NO_USE, after: { ...NO_USE, calls: 1 },
  samples: [{ begin: 0, end: 1, result: "applied", records: 0, recipients: 0 }],
});
writeFileSync("spending.json", text);
console.log("sha256:" + createHash("sha256").update(text).digest("hex"));
JS
)
npx --no-install admetos-conformance --check-mcp-mandate-history spending.json --expect "$capture"

for engine in d1 postgres convex; do
  npx --no-install admetos-conformance --init-mcp-store "$engine" --out "$engine"
  test -s "$engine/README.md"
done
test -s postgres/commands.sql
test -s d1/commands.sql
for file in schema mcpAdapter mcpCommands; do test -s "convex/$file.ts"; done
npx --no-install admetos-conformance --init-mcp notebooks --origin https://notebooks.example.org --out starter
node --test starter/product.test.mjs
npx --no-install admetos-conformance --init-mcp-local notebooks --origin https://notebooks.example.org --out local-pilot
if node -e 'const [major,minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || major === 22 && minor >= 13 ? 0 : 1)'
then
  npx --no-install admetos-conformance --init-mcp-postgres notebooks --origin https://notebooks.example.org \
    --issuer https://accounts.example.org --out pg-pilot
  node --test pg-pilot/product.test.mjs
  node pg-pilot/export.mjs pg-review
  npx --no-install admetos-conformance --mcp pg-review/admetos.app.json --listing pg-review/tools-list.json
  test -s pg-review/postgres-review.json
  test -s pg-pilot/record_store.py
  node --test local-pilot/product.test.mjs
  node local-pilot/export.mjs local-review
  npx --no-install admetos-conformance --mcp local-review/admetos.app.json --listing local-review/tools-list.json
  npx --no-install admetos-conformance --init-mcp-worker notebooks --origin https://notebooks.example.org \
    --issuer https://accounts.example.org --out private-pilot
  node --test private-pilot/product.test.mjs
  node private-pilot/export.mjs private-review
  npx --no-install admetos-conformance --mcp private-review/admetos.app.json --listing private-review/tools-list.json
fi
node starter/export.mjs starter/review-1
npx --no-install admetos-conformance --mcp starter/review-1/admetos.app.json --listing starter/review-1/tools-list.json
# An empty synthetic registry is only for this isolated package test.
printf '%s\n' '{"format":"admetos.mcp-definitions/v2","products":[]}' > empty.json
if [[ -d private-review ]]; then
  mkdir reviews
  mv private-review reviews/notebooks
  npx --no-install admetos-conformance --init-mcp-worker projects --origin https://projects.admetos.invalid \
    --issuer https://accounts.admetos.invalid --out projects-pilot
  node projects-pilot/export.mjs reviews/projects
  # Synthetic release only. The submitted script must never execute.
  mkdir materials controls
  cp reviews/projects/{admetos.app,tools-list}.json materials/
  node --input-type=module <<'JS'
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
const write = (file, data) => writeFileSync(file, JSON.stringify(data), { flag: "wx" });
const identity = { app: "projects", issuer: "https://accounts.admetos.invalid", url: "https://projects.admetos.invalid/mcp",
  name: "admetos-rehearsal-mcp-projects", accountId: "0".repeat(32) };
write("request.json", { format: "admetos.mcp-owner-request/v1", ...identity, firstParty: false, tier: "rehearsal" });
const code = 'throw Error("Submitted code is inert");';
writeFileSync("materials/worker.mjs", code);
const hash = createHash("sha256").update(code).digest("hex");
const d1 = "00000000-0000-4000-8000-000000000750";
write("materials/build.json", { format:"admetos.mcp-owner-build/v1", ...identity, workerId:"sha256:" + hash,
  versionId:"00000000-0000-4000-8000-000000000751", workersDev:false, previewUrls:false, routes:[],
  storage:{ authority:{d1},redemptions:{d1} } });
write("materials/inventory.cdx.json", { bomFormat:"CycloneDX", specVersion:"1.6", version:1,
  components:[{ type:"file", name:"worker.mjs", "bom-ref":"worker:projects", "mime-type":"text/javascript",
    hashes:[{ alg:"SHA-256", content:hash }] }] });
JS
  requestId=$(node -p '"sha256:" + require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync("request.json")).digest("hex")')
  packageArgs=(--package-mcp-worker request.json --expect "$requestId" --materials materials)
  npx --no-install admetos-conformance "${packageArgs[@]}" > measurement.json
  node --input-type=module <<'JS'
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
const { subjectId } = JSON.parse(readFileSync("measurement.json"));
for (const control of ["privateService","access","redemption","recovery"]) {
  const recordId = "sha256:" + createHash("sha256").update("synthetic " + control).digest("hex");
  writeFileSync("controls/" + control + ".json", JSON.stringify({
    format:"admetos.mcp-owner-control/v1", control, subjectId, recordId, decision:"pass",
  }));
}
JS
  npx --no-install admetos-conformance "${packageArgs[@]}" --controls controls --out submitted > artifact.json
  artifact=$(node -p 'require("./artifact.json").artifactId')
  npx --no-install admetos-conformance "${packageArgs[@]}" --controls controls --check submitted --artifact "$artifact"
  if npx --no-install admetos-conformance "${packageArgs[@]}" --controls controls --check submitted --artifact "$requestId"; then
    echo "A request pin cannot substitute for an artifact pin" >&2
    exit 1
  fi
  for app in projects notebooks; do
    npx --no-install admetos-conformance --stage-mcp "reviews/$app/admetos.app.json" \
      --listing "reviews/$app/tools-list.json" --registry empty.json --transport service \
      --out "$app-candidate.json" > "$app-stage.json"
  done
  # Synthetic pins only. A real controller obtains these from separate approvals.
  node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
import { McpServicePins } from "@admetos/conformance";
const records = ["projects", "notebooks"].map(app => JSON.parse(readFileSync(app + "-stage.json")));
writeFileSync("pins.json", JSON.stringify(McpServicePins.parse({
  format: "admetos.mcp-service-pins/v1", baseDigest: records[0].baseDigest,
  services: records.map(({ app, proposalId }) => ({ app, proposalId, firstParty: false })),
})));
JS
  setArgs=(--compose-mcp pins.json --registry empty.json --reviews reviews)
  npx --no-install admetos-conformance "${setArgs[@]}" --out both.json > together.json
  combined=$(node -p 'require("./together.json").proposalId')
  npx --no-install admetos-conformance "${setArgs[@]}" --check both.json --expect "$combined"
  if npx --no-install admetos-conformance "${setArgs[@]}" --check projects-candidate.json --expect "$combined"; then
    echo "Unexpected acceptance of a partial registry" >&2
    exit 1
  fi
fi
first=starter/review-1
npx --no-install admetos-conformance --stage-mcp "$first/admetos.app.json" --listing "$first/tools-list.json" \
  --registry empty.json --transport service --out staged.json > addition.json
npx --no-install admetos-conformance --record-mcp "$first/admetos.app.json" --listing "$first/tools-list.json" \
  --registry staged.json > release.json
node --input-type=commonjs <<'JS'
const fs = require("node:fs");
const record = require("./release.json");
const addition = require("./addition.json");
if (!record.releaseId || record.releaseId !== addition.release.releaseId) throw Error("Mismatched release records");
const tools = require("./starter/review-1/tools-list.json");
tools.tools[0].description += " Read only.";
fs.writeFileSync("next-listing.json", JSON.stringify(tools));
JS
# Use real packed release outputs. All signing identities here are ephemeral,
# test-only keys. The target and build IDs refer to synthetic local fixtures.
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
import { mcpDigest } from "@admetos/contracts";
import { createMcpEvidencePlan, sealMcpEvidence, signMcpObservation, verifyMcpEvidence } from "@admetos/conformance";
const { app, releaseId } = JSON.parse(readFileSync("release.json"));
const subject = { targetId: await mcpDigest("fixture target"), buildId: await mcpDigest("fixture build"),
  tier: "rehearsal", products: [{ app, releaseId }] };
const secrets = new Map();
async function source(kid) {
  const pair = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
  secrets.set(kid, pair.privateKey);
  return { kid, x: (await crypto.subtle.exportKey("jwk", pair.publicKey)).x };
}
const group = async kid => ({ quorum: 1, reviewers: [await source(kid)] });
const policy = {
  maxAgeSeconds: 900, maxSilenceSeconds: 300, custodian: await source("keeper"),
  platform: await group("platform"), security: await group("security"), products: [{ app, ...await group("owner") }],
};
const plan = await createMcpEvidencePlan(subject, policy);
const { planId } = plan;
const observations = await Promise.all(["platform", "security", "owner"].map(async kid =>
  signMcpObservation(plan, { kid, planId, after: null, decision: "support", recordId: await mcpDigest([releaseId, kid]) },
    secrets.get(kid))));
const history = await sealMcpEvidence(plan, { planId, previous: null, observations }, secrets.get("keeper"));
const result = await verifyMcpEvidence(plan, { planId, ...history });
if (!result.ok || result.approved || result.observations !== 3) throw Error("Invalid evidence result");
const { journal, head } = history;
for (const [name, value] of Object.entries({ subject, policy, journal, head, planId })) {
  writeFileSync(name + ".json", JSON.stringify(value), { flag: "wx", mode: 0o600 });
}
JS
npx --no-install admetos-conformance --plan-mcp-evidence subject.json --policy policy.json > evidence.json
plan_id="$(node --input-type=commonjs -p "require('./planId.json')")"
head_id="$(node --input-type=commonjs -p "require('./head.json')")"
npx --no-install admetos-conformance --check-mcp-evidence evidence.json --expect "$plan_id" \
  --journal journal.json --head "$head_id"
prior="$(node --input-type=commonjs -p "require('./release.json').releaseId")"
npx --no-install admetos-conformance --upgrade-mcp "$first/admetos.app.json" --listing next-listing.json \
  --registry staged.json --previous "$first/admetos.app.json" --previous-listing "$first/tools-list.json" \
  --from "$prior" --out upgraded.json > upgrade.json
node --input-type=commonjs <<'JS'
const upgrade = require("./upgrade.json");
if (upgrade.from !== require("./release.json").releaseId || upgrade.from === upgrade.release.releaseId ||
    upgrade.registryChanged !== true || upgrade.applied !== false || upgrade.approved !== false) throw Error("Invalid upgrade report");
JS
# A real promotion controller reads the ids from its independent change record.
for mode in stage upgrade; do
  if [ "$mode" = stage ]; then
    args=(--stage-mcp "$first/admetos.app.json" --listing "$first/tools-list.json" --registry empty.json --transport service --check staged.json)
    reviewed="$(node --input-type=commonjs -p "require('./addition.json').proposalId")"
  else
    args=(--upgrade-mcp "$first/admetos.app.json" --listing next-listing.json --registry staged.json --previous "$first/admetos.app.json" --previous-listing "$first/tools-list.json" --from "$prior" --check upgraded.json)
    reviewed="$(node --input-type=commonjs -p "require('./upgrade.json').proposalId")"
  fi
  npx --no-install admetos-conformance "${args[@]}" --expect "$reviewed"
  if npx --no-install admetos-conformance "${args[@]}" --expect "$prior"; then
    echo "Accepted an unrelated id" >&2
    exit 1
  fi
done
npx --no-install admetos-conformance "$fixtures/admetos-app.json"
npx --no-install admetos-conformance --mcp "$fixtures/mcp-app.json" --listing "$fixtures/mcp-listing.json" --previous "$fixtures/mcp-app.json"
cat > workflow.md <<'GUIDE'
---
name: admetos-app-notes
description: Read a note by id.
---

# Read a note

Verify the active workspace and the exact note before reading.
GUIDE
guide=(--guide-mcp "$fixtures/mcp-app.json" --listing "$fixtures/mcp-listing.json" --instructions workflow.md)
npx --no-install admetos-conformance "${guide[@]}" --out SKILL.md > guide.json
guide_id="$(node --input-type=commonjs -p "require('./guide.json').reviewId")"
npx --no-install admetos-conformance "${guide[@]}" --check SKILL.md --expect "$guide_id" > verified.json
node --input-type=commonjs <<'JS'
const fs = require("node:fs");
const reviewed = require("./guide.json");
const verified = require("./verified.json");
const bytes = fs.readFileSync("SKILL.md");
const digest = "sha256:" + require("node:crypto").createHash("sha256").update(bytes).digest("hex");
if (!reviewed.ok || reviewed.approved !== false || reviewed.reproduced !== false || !verified.reproduced ||
    reviewed.reviewId !== verified.reviewId || verified.entry.digest !== digest || reviewed.entry.size !== bytes.length ||
    verified.entry.app !== "notes" || verified.entry.mode !== "table" || !bytes.includes("notes_get_note") ||
    "text" in reviewed || "text" in verified) throw Error("Packaged guide reproduction failed");
JS
npx --no-install admetos-conformance --plan-mcp "$fixtures/mcp-app.json" > plan.json
npx --no-install admetos-conformance --prepare-mcp "$fixtures/mcp-app.json" --plan plan.json \
  --listing "$fixtures/mcp-listing.json" --out candidate.json
npx --no-install admetos-conformance --mcp candidate.json --listing "$fixtures/mcp-listing.json"
# The pilot is a strict subset of a legacy manifest. The full versioned
# fixture above is deliberately ineligible for that command.
node --input-type=module - "$fixtures/mcp-app.json" <<'JS'
import { readFile, writeFile } from "node:fs/promises";
import { planMcpAdoption } from "@admetos/conformance";
const legacy = JSON.parse(await readFile(process.argv[2], "utf8"));
const { access, ...first } = legacy.mcp.tools[0];
legacy.mcp = { url: legacy.mcp.url, tools: [first, { ...first, name: "deferred_read" }] };
const worksheet = await planMcpAdoption(legacy);
if (!worksheet.ok) throw Error("Invalid legacy fixture");
worksheet.plan.tools[0].access = access;
await writeFile("legacy.json", JSON.stringify(legacy));
await writeFile("pilot-plan.json", JSON.stringify(worksheet.plan));
JS
npx --no-install admetos-conformance --pilot-mcp legacy.json --plan pilot-plan.json \
  --only get_note --listing "$fixtures/mcp-listing.json" --out pilot.json
npx --no-install admetos-conformance --mcp pilot.json --listing "$fixtures/mcp-listing.json"
if npx --no-install admetos-conformance "$fixtures/invalid-app.json"; then
  echo "an invalid manifest passed the CLI" >&2
  exit 1
fi
echo "consumer smoke passed"
