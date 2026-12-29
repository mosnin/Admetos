import { createHash } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { mcpDigest } from "@admetos/contracts";
import { runCli } from "../src/run.js";
import app from "./fixtures/mcp-app.json";
import wire from "./fixtures/mcp-listing.json";

const pin = (bytes: string | Buffer) => "sha256:" + createHash("sha256").update(bytes).digest("hex");
const put = (name: string, value: unknown) => writeFile(name, JSON.stringify(value, null, 2) + "\n");
const controls = ["privateService", "access", "redemption", "recovery"] as const;
const synthetic = "00000000-0000-4000-8000-";
const appId = "notes";
const secret = "private-source-marker";

async function local(tier: "rehearsal" | "staging" | "production" = "rehearsal", firstParty = false) {
  const root = await mkdtemp(join(tmpdir(), "owner-kit-"));
  const clean = () => rm(root, { recursive: true, force: true });
  const request = join(root, "request.json"), materials = join(root, "build");
  const reviews = join(root, "decisions"), snapshot = join(root, "snapshot");
  const path = (file: string) => join(materials, file);
  const proof = (name: string) => join(reviews, name + ".json");
  try {
    await mkdir(materials);
    await mkdir(reviews);
    const demo = tier === "rehearsal";
    const domain = demo ? "admetos.invalid" : "apps.example.tools";
    const origin = "https://notes." + domain;
    const url = origin + "/api/mcp/mcp";
    const identity = {
      app: appId, accountId: (demo ? "0" : "a").repeat(32), issuer: "https://accounts." + domain, url,
      name: "admetos-" + tier + "-mcp-" + appId,
    };
    const spec = { format: "admetos.mcp-owner-request/v1", ...identity, tier, firstParty };
    const worker = "throw Error('" + secret + "')";
    const workerId = pin(worker);
    const version = demo ? synthetic : "00010000-0000-4000-8000-";
    const database = version + "000000001234";
    const build = {
      format: "admetos.mcp-owner-build/v1", ...identity, versionId: version + "000000005678", workerId,
      workersDev: false, previewUrls: false, routes: [], storage: {
        authority: { d1: database }, redemptions: { commitment: pin("store") },
      },
    };
    const manifest = {
      ...app, homepage: origin, publisher: { ...app.publisher, firstParty },
      auth: { redirectUris: [origin + "/callback"], backchannelLogoutUri: origin + "/logout", scopes: app.auth.scopes },
      mcp: { ...app.mcp, url, tools: [{ ...app.mcp.tools[0]!, readTicket: "fixed-single-use",
        access: { principals: ["person"], scopes: ["context:read"] } }] },
    };
    const component = {
      type: "file", name: "worker.mjs", "bom-ref": "worker:notes", "mime-type": "text/javascript",
      hashes: [{ alg: "SHA-256", content: workerId.slice(7) }],
    };
    const bom = { bomFormat: "CycloneDX", specVersion: "1.6", version: 1, components: [component] };
    await put(request, spec);
    await put(path("admetos.app.json"), manifest);
    await put(path("tools-list.json"), wire);
    await put(path("inventory.cdx.json"), bom);
    await writeFile(path("worker.mjs"), worker);
    await put(path("build.json"), build);
    const requestId = pin(await readFile(request));
    const args = ["--package-mcp-worker", request, "--expect", requestId, "--materials", materials];
    const send = vi.fn<typeof fetch>();
    const issue = async (argv: string[]) => {
      const output: string[] = [], errors: string[] = [];
      const code = await runCli(argv, { out: value => output.push(value), err: text => errors.push(text), fetch: send });
      expect(send).not.toHaveBeenCalled();
      const text = [...output, ...errors].join("\n");
      for (const hidden of [secret, database, origin, root]) expect(text).not.toContain(hidden);
      return { code, text, report: output.length ? JSON.parse(output[0]!) : undefined };
    };
    const cli = (...more: string[]) => issue([...args, ...more]);
    const measured = await cli();
    expect(measured.code, measured.text).toBe(0);
    const { subjectId } = measured.report;
    const decision = (control: string) => ({
      format: "admetos.mcp-owner-control/v1", control, decision: "pass", subjectId, recordId: pin("review " + control),
    });
    for (const name of controls) await put(proof(name), decision(name));
    const publish = (dir = snapshot) => cli("--controls", reviews, "--out", dir);
    const check = (id: string) => cli("--controls", reviews, "--check", snapshot, "--artifact", id);
    return { root, request, requestId, path, proof, build, bom, manifest, spec, worker, reviews, materials, snapshot,
      clean, issue, cli, args, publish, check, measured, decision, workerId };
  } catch (err) {
    await clean();
    throw err;
  }
}

it.each(["rehearsal", "staging", "production"] as const)("reproduces a private %s release with no executable intake", async tier => {
  const r = await local(tier, tier === "staging");
  try {
    const red = { approved: false, applied: false, deployed: false, verifiedLive: false, signaturesChecked: false };
    expect(r.measured.report).toMatchObject({
      ...red, ok: true, app: "notes", tier, firstParty: tier === "staging", toolCount: 1, workerId: r.workerId,
      subjectId: expect.stringMatching(/^sha256:[0-9a-f]{64}$/), requestId: r.requestId,
    });
    expect(r.measured.report).not.toHaveProperty("artifactId");
    expect(await readdir(r.root)).not.toContain("snapshot");
    const written = await r.publish();
    expect(written.code, written.text).toBe(0);
    const { artifactId } = written.report;
    expect(written.report).toMatchObject({ ...r.measured.report, written: true, controls: 4, reproduced: false });
    const copy = await r.publish(join(r.root, "second"));
    expect(copy.report).toEqual(written.report);
    const names = (await readdir(r.snapshot)).sort();
    expect(names).toEqual(["admetos.app.json", "inventory.cdx.json", "service.json", "tools-list.json", "worker.mjs"]);
    expect((await stat(r.snapshot)).mode & 0o077).toBe(0);
    const files: Record<string, unknown> = {};
    for (const name of names) {
      const file = join(r.snapshot, name);
      const raw = await readFile(file);
      expect((await stat(file)).mode & 0o077).toBe(0);
      expect(raw).toEqual(await readFile(join(r.root, "second", name)));
      if (name !== "service.json") expect(raw).toEqual(await readFile(r.path(name)));
      files[name] = { bytes: raw.length, id: pin(raw) };
    }
    const deployment = JSON.parse(await readFile(join(r.snapshot, "service.json"), "utf8"));
    expect(deployment).toMatchObject({
      format: "admetos.mcp-owner-deployment/v1", versionId: r.build.versionId, url: r.spec.url,
      storage: { authority: pin("d1:" + r.build.storage.authority.d1), redemptions: pin("store") },
    });
    expect(deployment).not.toHaveProperty("workerId");
    for (const control of controls) expect(deployment.evidence[control]).toBe(pin(await readFile(r.proof(control))));
    expect(artifactId).toBe(await mcpDigest({ format: "admetos.mcp-owner-artifact/v1", deployment, files }));
    expect((await r.publish()).code).toBe(2);
    expect((await r.check(pin("other"))).code).toBe(1);
    const checked = await r.check(artifactId);
    expect(checked.report).toEqual({ ...written.report, written: false, reproduced: true });
    await writeFile(join(r.snapshot, "worker.mjs"), r.worker + " ");
    expect((await r.check(artifactId)).code).toBe(1);
    expect(await readFile(join(r.snapshot, "worker.mjs"), "utf8")).toBe(r.worker + " ");
  } finally { await r.clean(); }
});

it("invalidates every stale or substituted reviewer record before publishing", async () => {
  const r = await local();
  try {
    for (const control of controls) {
      const current = r.decision(control);
      const path = r.proof(control);
      for (const change of [
        { format: "alternate" }, { decision: "hold" }, { decision: "withdraw" }, { control: "anything" },
        { subjectId: pin("earlier") }, { recordId: r.workerId }, { recordId: "sha256:" + "0".repeat(64) },
        { recordId: pin("store") }, { approved: true }, { privateNote: secret },
      ]) {
        await put(path, { ...current, ...change });
        expect((await r.publish()).code).toBe(1);
      }
      await rm(path);
      expect((await r.publish()).code).toBe(2);
      await put(path, current);
    }
    await put(r.proof("access"), { ...r.decision("access"), recordId: r.decision("recovery").recordId });
    expect((await r.publish()).code).toBe(1);
    await put(r.proof("access"), r.decision("access"));
    await put(r.path("build.json"), { ...r.build, versionId: synthetic + "000000000876" });
    expect((await r.cli()).report.subjectId).not.toBe(r.measured.report.subjectId);
    expect((await r.publish()).code).toBe(1);
    await put(r.path("build.json"), r.build);
    const source = await readFile(r.path("admetos.app.json"));
    await writeFile(r.path("admetos.app.json"), Buffer.concat([source, Buffer.from("\n")]));
    const sameRelease = (await r.cli()).report;
    expect(sameRelease.releaseId).toBe(r.measured.report.releaseId);
    expect(sameRelease.subjectId).not.toBe(r.measured.report.subjectId);
    expect((await r.publish()).code).toBe(1);
    expect(await readdir(r.root)).not.toContain("snapshot");
  } finally { await r.clean(); }
});

it("binds the request, deployed destination, authority, issuer, publisher and private route settings", async () => {
  const r = await local();
  try {
    for (const delta of [
      { name: "alternate-mcp-notes" }, { accountId: "f".repeat(32) }, { issuer: "https://other.invalid" },
      { url: "https://other.invalid/path" }, { workerId: pin("other") }, { versionId: "00000000-0000-0000-0000-000000000000" },
      { app: "other" }, { versionId: "11111111-0000-0000-0000-000000000002" }, { routes: ["*"] },
      { previewUrls: true }, { workersDev: true }, { workersDev: 0 }, { labels: {} }, { storage: {} },
      { storage: { ...r.build.storage, redemptions: { commitment: r.workerId } } },
      { storage: { ...r.build.storage, redemptions: { d1: "10000000-0000-4000-8000-000000000001" } } },
    ]) {
      await put(r.path("build.json"), { ...r.build, ...delta });
      expect((await r.publish()).code).toBe(1);
    }
    await put(r.path("build.json"), r.build);
    for (const delta of [
      { tier: "production" }, { firstParty: true }, { firstParty: "false" }, { url: r.spec.url + "/unreviewed" },
      { app: "different" }, { extra: secret }, { issuer: "https://accounts.admetos.invalid/" },
    ]) {
      await put(r.request, { ...r.spec, ...delta });
      expect((await r.cli()).code).toBe(1);
      const current = [...r.args];
      current[3] = pin(await readFile(r.request));
      expect((await r.issue(current)).code).toBe(1);
    }
    expect(await readdir(r.root)).not.toContain("snapshot");
  } finally { await r.clean(); }
});

it("rejects drift in the fixed-read profile and the measured inventory", async () => {
  const r = await local();
  try {
    const manifest = r.manifest, tool = manifest.mcp.tools[0]!;
    for (const delta of [
      { output: "trusted" }, { output: undefined }, { access: { ...tool.access, principals: ["agent"] } },
      { effect: "write" }, { readTicket: "single-use" }, { readTicket: undefined },
      { access: { ...tool.access, scopes: ["drive:app"] } }, { access: undefined },
    ]) {
      await put(r.path("admetos.app.json"), { ...manifest, mcp: { ...manifest.mcp, tools: [{ ...tool, ...delta }] } });
      expect((await r.cli()).code).toBe(1);
    }
    await put(r.path("admetos.app.json"), manifest);
    for (const bad of [{ ...wire, nextCursor: "next" }, { tools: [] }, [], { tools: [...wire.tools, ...wire.tools] }]) {
      await put(r.path("tools-list.json"), bad);
      expect((await r.cli()).code).toBe(1);
    }
    await put(r.path("tools-list.json"), wire.tools);
    expect((await r.cli()).report.releaseId).toBe(r.measured.report.releaseId);
    const c = r.bom.components[0]!;
    for (const delta of [
      { specVersion: "1.5" }, { version: true }, { components: [c, c] }, { components: [] },
      { components: [c, { type: "library", "bom-ref": c["bom-ref"] }] }, { components: [{ ...c, name: "code" }] },
      { components: [{ ...c, hashes: [...c.hashes, ...c.hashes] }] }, { components: [{ ...c, "mime-type": "image/png" }] },
      { components: [{ ...c, hashes: [{ alg: "SHA-256", content: "1".repeat(64) }] }] },
    ]) {
      await put(r.path("inventory.cdx.json"), { ...r.bom, ...delta });
      expect((await r.cli()).code).toBe(1);
    }
  } finally { await r.clean(); }
});

it("requires exact isolated files, rejects duplicate fields and never executes the worker", async () => {
  const r = await local();
  try {
    for (const path of [r.materials, r.reviews]) {
      await writeFile(join(path, ".private"), secret);
      expect((await r.publish()).code).toBe(2);
      await rm(join(path, ".private"));
      const target = join(r.root, "link");
      await symlink(path, target);
      const issue = path === r.materials ? r.issue([...r.args.slice(0, -1), target]) :
        r.cli("--controls", target, "--out", r.snapshot);
      expect((await issue).code).toBe(2);
      await rm(target);
      expect((await r.publish(join(path, "within"))).code).toBe(2);
    }
    for (const path of [r.request, r.path("worker.mjs"), r.path("build.json"), r.proof("access")]) {
      const copy = join(r.root, "copy");
      const raw = await readFile(path);
      await link(path, copy);
      expect((await r.publish()).code).toBe(2);
      await rm(path);
      await symlink(copy, path);
      expect((await r.publish()).code).toBe(2);
      await rm(path);
      await rm(copy);
      await writeFile(path, raw);
    }
    const file = r.path("build.json");
    const valid = await readFile(file, "utf8");
    for (const bad of [Buffer.from([0x7b,0x80,0x7d]), valid.replace("{", '{"\\u006eame":"drift",'),
      valid + "{}", valid + " ".repeat(16384)]) {
      await writeFile(file, bad);
      expect((await r.publish()).code).toBe(2);
    }
    await writeFile(file, valid);
    expect((await r.issue([...r.args, "--out", r.snapshot])).code).toBe(2);
    expect((await r.cli("--controls", r.reviews, "--check", r.snapshot)).code).toBe(2);
    expect((await r.cli("--controls", r.reviews, "--out", r.snapshot, "--expect", r.requestId)).code).toBe(2);
    expect(await readdir(r.root)).not.toContain("snapshot");
  } finally { await r.clean(); }
});
