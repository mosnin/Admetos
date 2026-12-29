import { createEvidence } from "../../apps/candor/src/evidence.js";
import { createReviews } from "../../apps/candor/src/reviews.js";
import { CSV } from "../../apps/candor/test/review-kit.js";
import { pay } from "../../apps/cards/src/vault.js";
import { planBulk, writeFile } from "../../apps/drive/src/drive.js";
import { agent, person, text } from "../../apps/drive/test/harness.js";
import { AGENT, type Json, type world } from "./mcp-products-world.js";
import { completedTask } from "./mcp-rehearsal-reads.js";

type World = Awaited<ReturnType<typeof world>>;
export type ProbeRole = "owner" | "agent" | "member" | "admin";

/** All storage, card processors and service dependencies live inside the
 * test fixture. No seed token, payment link or user values enter the report. */
export async function invocationData(w: World, role: ProbeRole, subject: string) {
  const { acme, collab, database: { drive }, evidence: c, vault } = w;
  const who = { orgId: acme.id, agentId: AGENT.id };
  const grantId = await vault.grant(await vault.addCard(undefined, who), {}, who);
  const total = { grantId, merchantDomain: "shop.example", amount: 1200, currency: "USD", description: "Sample" };
  const { paymentId } = await pay(vault.vault, who, { ...total, idempotencyKey: "card-seed" }, null);
  const id = await completedTask(w.paid.d1, acme);
  const room = "engineering";
  const owner = { id: acme.owner.id, orgId: acme.id, role: "owner" as const, kind: "person" as const };
  await collab.rooms.createRoom(owner, { id: room, permissions: { defaultAccess: "read", agentCeiling: "read" } });
  const thread = (await collab.rooms.createThread(owner, room, { body: "Example" })).id;

  const actor = { ...owner, org: acme.id, app: null, scopes: ["drive:app"], issuedAt: Math.floor(c.now() / 1000), kid: null };
  const stores = { db: c.d1, drive: c.drive.port, now: c.now };
  const driveUrn = c.drive.urn(c.drive.add({ org: acme.id }));
  const source = c.drive.urn(c.drive.add({ org: acme.id, data: CSV, mediaType: "text/csv" }));
  const ev = await createEvidence(stores).add(actor, { driveUrn, title: "Example", tier: "public" });
  const rev = await createReviews({ ...stores, wallet: c.wallet.port }).import(actor, { sourceDriveUrn: source });
  if (!ev.ok || !rev.ok) throw Error("Unexpected Candor example");
  const evidence = ev.value.evidence.urn;
  const review = rev.value.review.urn;

  const by = role === "agent" ? agent(subject, acme.id) : person(subject, role, acme.id);
  const saved = await writeFile(drive, by, { name: "sample.txt", bytes: text("sample"), mediaType: "text/plain" });
  const { plan, digest, count } = await planBulk(drive, by, { op: "trash", files: [saved.id] });
  const file = "urn:admetos:drive:file:" + saved.id;
  const padding = "a".repeat(20);
  const pool: Json = {
    ...total, paymentId, id, room, thread, source, review, evidence, file, plan, digest, count, version: "ver_" + padding,
    query: "sample", tool: "treg.web.backlinks.summary", zone_id: "a".repeat(32), record_id: "b".repeat(32),
    account_id: "c".repeat(32), owner: "sample", repo: "demo", pull_number: 1, path: "README.md", channel: "C001",
    branch: "feature", base: "main", head: "feature", sha: "a".repeat(40), issue_number: 1,
    type: "A", content: "192.0.2.1", name: "sample", title: "sample", body: "sample", text: "sample",
    environment: "development", project: "demo", project_id: "prj_local", deployment_id: "dpl_local",
    key: "DEMO", value: "sample", person: owner.id, accessRequest: "urn:admetos:candor:access:ar_" + padding,
    citations: [evidence], tier: "approval", itemCount: 1, recipientDomain: "sample.example", baseVersion: 1,
    folder: "urn:admetos:drive:folder:fld_" + padding, files: [file], op: "trash", granteeKind: "workspace",
    role: "viewer", share: "shr_" + padding, maxCostMicros: 20_000, entityType: "companies",
    objective: "Sample query", urls: ["https://example.invalid"], queries: ["sample"], input: "Sample query",
  };
  return (name: string, required: string[] = []): Json => {
    const overrides: Record<string, Json> = {
      candor_trust_page_propose: { content: { company: "Sample" } }, candor_trust_page_rollback: { version: 1 },
    };
    return Object.fromEntries(required.filter(k => k !== "idempotencyKey").map(k => {
      const value = overrides[name]?.[k] ?? pool[k];
      if (value === undefined) throw Error("Missing example for " + name + "/" + k);
      return [k, value];
    }));
  };
}
