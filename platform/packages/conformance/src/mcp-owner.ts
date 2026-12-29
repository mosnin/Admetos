// Private service packaging. No code loading, deployment or grants.
// Only the target controller can admit the resulting five files.
import { createHash } from "node:crypto";
import { isReservedAppId, McpDestination, mcpDigest, Slug } from "@admetos/contracts";
import { checkWebhookEndpoint } from "@admetos/sdk/ssrf";
import { checkManifest } from "@admetos/sdk/manifest";
import { record } from "@admetos/sdk/mcp-wire";
import { z } from "zod";
import { distinctJson } from "./mcp-files.js";
import { privateServiceReads } from "./mcp-services.js";
import { prepareMcpStage } from "./mcp-stage.js";

const MiB = 1024 * 1024;
const common = {
  "admetos.app.json": MiB, "tools-list.json": MiB, "worker.mjs": 16 * MiB, "inventory.cdx.json": 16 * MiB,
};
export const ownerInputs = { ...common, "build.json": 16384 };
export const snapshotFiles = { ...common, "service.json": 16384 };
const controls = ["privateService", "access", "redemption", "recovery"] as const;
export const controlFiles = Object.fromEntries(controls.map(k => [k + ".json", 4096]));
export type FileSet = Readonly<Record<string, Buffer>>;
export const pin = (raw: string | Buffer) => "sha256:" + createHash("sha256").update(raw).digest("hex");
export const invalid = (problem: string): never => { throw new OwnerIssue(problem); };
export class OwnerIssue extends Error {}

function requireValue(ok: unknown, label: string): asserts ok {
  if (!ok) invalid(label);
}

const fingerprint = z.string().regex(/^sha256:[0-9a-f]{64}$/).refine(s => new Set(s.slice(7)).size > 1);
const uuid = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)
  .refine(s => s !== "00000000-0000-0000-0000-000000000000");
const identity = {
  app: Slug.refine(name => !isReservedAppId(name, false)),
  name: z.string().max(63), accountId: z.string().regex(/^[0-9a-f]{32}$/),
  issuer: z.string().max(2048), url: McpDestination,
};
const Request = z.strictObject({
  format: z.literal("admetos.mcp-owner-request/v1"), ...identity,
  tier: z.enum(["rehearsal", "staging", "production"]), firstParty: z.boolean(),
});
type Request = z.infer<typeof Request>;
const resource = z.union([z.strictObject({ d1: uuid }), z.strictObject({ commitment: fingerprint })]);
const Build = z.strictObject({
  format: z.literal("admetos.mcp-owner-build/v1"), ...identity, versionId: uuid, workerId: fingerprint,
  workersDev: z.literal(false), previewUrls: z.literal(false), routes: z.tuple([]),
  storage: z.strictObject({ authority: resource, redemptions: resource }),
});
const Review = z.strictObject({
  format: z.literal("admetos.mcp-owner-control/v1"),
  control: z.enum(controls), decision: z.literal("pass"), subjectId: fingerprint, recordId: fingerprint,
});
const flags = { approved: false, applied: false, deployed: false, verifiedLive: false, signaturesChecked: false } as const;

function destination(value: string, issuer: boolean, rehearsal: boolean) {
  try {
    const u = new URL(value);
    const target = issuer ? value + "/mcp" : value;
    const h = u.hostname;
    return (issuer ? u.origin === value : u.href === value && /^\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*(?:\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*$/.test(u.pathname)) &&
      !u.search && !u.hash && !u.port && !h.endsWith(".") && !h.split(".").some(s => s.startsWith("xn--")) &&
      McpDestination.safeParse(target).success && checkWebhookEndpoint(target).ok &&
      (rehearsal ? h.endsWith(".invalid") : !/\.(invalid|test|example|onion|alt|arpa)$/.test(h) &&
        !/(^|\.)example\.(org|net|com)$/.test(h));
  } catch {
    return false;
  }
}

function requestOf(bytes: Buffer, expected: string): Request {
  const label = "Check the target request, publisher and independently supplied request pin.";
  requireValue(pin(bytes) === expected, label);
  const parsed = Request.safeParse(distinctJson(bytes));
  requireValue(parsed.success, label);
  const r = parsed.data;
  const suffix = "-mcp-" + r.app;
  const namespace = r.name.slice(0, -suffix.length);
  const rehearsal = r.tier === "rehearsal";
  requireValue(r.name.endsWith(suffix) && namespace.length <= 32 &&
    /^[a-z][a-z0-9]{1,15}(?:-[a-z0-9]{1,15})*$/.test(namespace) &&
    (namespace === "admetos-rehearsal") === rehearsal && (r.accountId === "0".repeat(32)) === rehearsal &&
    destination(r.url, false, rehearsal) && destination(r.issuer, true, rehearsal) &&
    new URL(r.url).origin !== r.issuer, label);
  return r;
}

function inventory(bytes: Buffer, app: string, worker: string) {
  const label = "Check the CycloneDX inventory and exact Worker bytes.";
  const bom = distinctJson(bytes);
  requireValue(record(bom) && bom.bomFormat === "CycloneDX" && bom.specVersion === "1.6" &&
    typeof bom.version === "number" && Number.isSafeInteger(bom.version) && bom.version > 0 &&
    Array.isArray(bom.components) && bom.components.length > 0 && bom.components.length <= 8192 &&
    bom.components.every(record), label);
  const ref = "worker:" + app;
  const modules = bom.components.filter(row => row.type === "file" || row["bom-ref"] === ref);
  const [row] = modules;
  requireValue(modules.length === 1 && row && row.type === "file" && row.name === "worker.mjs" &&
    row["bom-ref"] === ref && row["mime-type"] === "text/javascript" && Array.isArray(row.hashes) &&
    row.hashes.length <= 16 && row.hashes.every(record), label);
  const digest = row.hashes.filter(h => h.alg === "SHA-256");
  requireValue(digest.length === 1 && digest[0]!.content === worker.slice(7), label);
}

const measurements = (files: FileSet) => Object.fromEntries(Object.entries(files)
  .map(([name, bytes]) => [name, { bytes: bytes.length, id: pin(bytes) }]));
const unique = (values: string[]) => new Set(values).size === values.length;

export async function measureOwner(request: Buffer, requestId: string, materials: FileSet) {
  const r = requestOf(request, requestId);
  const files = measurements(materials);
  const worker = files["worker.mjs"]!.id;
  const parsed = Build.safeParse(distinctJson(materials["build.json"]!));
  const label = "Check the owner build, private routes, module, storage and assigned deployment identity.";
  requireValue(parsed.success, label);
  const actual = parsed.data;
  const scoped = (id: string) => id.startsWith("00000000-0000-4000-8000-") === (r.tier === "rehearsal");
  requireValue(actual.app === r.app && actual.accountId === r.accountId && actual.issuer === r.issuer &&
    actual.name === r.name && actual.url === r.url && actual.workerId === worker && scoped(actual.versionId), label);
  const storageId = (item: z.infer<typeof resource>) => {
    if ("commitment" in item) return item.commitment;
    requireValue(scoped(item.d1), label);
    return pin("d1:" + item.d1);
  };
  const storage = { authority: storageId(actual.storage.authority), redemptions: storageId(actual.storage.redemptions) };
  const { format: _, workerId: _worker, ...rest } = actual;
  const deployment = { ...rest, format: "admetos.mcp-owner-deployment/v1", storage };
  const ids = Object.values(files).map(f => f.id);
  requireValue(unique(ids) && !Object.values(storage).some(s => ids.includes(s)), label);
  inventory(materials["inventory.cdx.json"]!, r.app, worker);
  const manifest = distinctJson(materials["admetos.app.json"]!);
  const listing = distinctJson(materials["tools-list.json"]!);
  const checked = checkManifest(manifest);
  const origin = new URL(r.url).origin;
  const product = "Check the exact publisher, registration, complete listing and fixed person reads.";
  requireValue(checked.ok && checked.manifest.id === r.app && checked.manifest.mcp?.url === r.url &&
    [origin, origin + "/"].includes(checked.manifest.homepage) && (checked.manifest.publisher.firstParty ?? false) === r.firstParty &&
    privateServiceReads(checked.manifest) &&
    (Array.isArray(listing) || (record(listing) && Array.isArray(listing.tools) && Object.keys(listing).length === 1)), product);
  const draft = await prepareMcpStage(manifest, listing, "service");
  requireValue(draft.ok, product);
  const { releaseId } = draft.release;
  const subjectId = await mcpDigest({ format: "admetos.mcp-owner-subject/v1", requestId, files, releaseId });
  const report = {
    format: "admetos.mcp-owner-measurement/v1", ok: true, app: r.app, tier: r.tier, firstParty: r.firstParty,
    toolCount: draft.entry.tools.length, requestId, subjectId, releaseId, workerId: worker, ...flags,
  };
  return { deployment, files, report };
}

export async function packageOwner(measured: Awaited<ReturnType<typeof measureOwner>>, reviews: FileSet) {
  const { report, deployment, files } = measured;
  const evidence: Record<string, string> = {};
  const ids = [report.subjectId, report.requestId, ...Object.values(files).map(f => f.id)];
  const label = "Require four distinct passing control records for the measured subject.";
  for (const name of controls) {
    const bytes = reviews[name + ".json"]!;
    const parsed = Review.safeParse(distinctJson(bytes));
    requireValue(parsed.success && parsed.data.control === name && parsed.data.subjectId === report.subjectId, label);
    evidence[name] = pin(bytes);
    ids.push(parsed.data.recordId, evidence[name]);
  }
  const service = { ...deployment, evidence };
  const bytes = Buffer.from(JSON.stringify(service, null, 2) + "\n");
  const { "build.json": _, ...exported } = files;
  const measuredService = { id: pin(bytes), bytes: bytes.length };
  ids.push(measuredService.id);
  requireValue(bytes.length <= snapshotFiles["service.json"] && unique(ids) &&
    !Object.values(deployment.storage).some(id => ids.includes(id)), label);
  const artifactId = await mcpDigest({
    format: "admetos.mcp-owner-artifact/v1", deployment: service, files: { ...exported, "service.json": measuredService },
  });
  return { bytes, report: { ...report, artifactId, controls: controls.length } };
}
