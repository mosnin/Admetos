import { describe, expect, it } from "vitest";
import { DRIVE_PART_BYTES, DRIVE_UPLOAD_TTL_SECONDS, type DriveCaller } from "@admetos/contracts";
import { objectKey } from "../src/blob.js";
import { pendingTransfers, readContent, share, sweep, unshare, uploadStatus } from "../src/drive.js";
import { migrate, migrationFiles } from "./d1.js";
import { ADA, BOB, CAROL, ORG, OTHER_ORG, person, world } from "./harness.js";

const caller: DriveCaller = { orgId: ORG, userId: ADA, personal: false, role: "member", filesSession: "a".repeat(43) };
const hash = async (bytes: string | Uint8Array) => {
  const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : new Uint8Array(bytes);
  return Buffer.from(await crypto.subtle.digest("SHA-256", data)).toString("hex");
};
const folder = "fld_aaaaaaaaaaaaaaaa";
const file = "fil_bbbbbbbbbbbbbbbb";
const version = "ver_cccccccccccccccc";
const grant = "shr_dddddddddddddddd";
const id = "upl_eeeeeeeeeeeeeeee";
const key = objectKey(ORG, file, version);
const first = Buffer.alloc(DRIVE_PART_BYTES, 23);
const end = Buffer.alloc(137, 41);
const bytes = first.length + end.length;
const name = "Archive — 杉.bin";

// Seed the actual old columns and a partial multipart object. Starting an
// upload against the latest schema would miss migration defaults and data
// loss during a table rebuild.
async function upgrade(earlier: "0008" | "0014") {
  const stopBefore = earlier === "0008" ? "0009" : "0015";
  const w = world({ stopBefore });
  const { raw, blobs, clock } = w;
  const token = crypto.randomUUID();
  const upload = await blobs.createMultipart(key, "application/octet-stream");
  const etag = await blobs.uploadPart(key, upload, 1, first);
  raw.prepare("INSERT INTO org_usage(org_id,quota_bytes,reserved_bytes) VALUES(?,?,?)").run(ORG, 2 ** 30, bytes);
  raw
    .prepare(
      `INSERT INTO folder(id,org_id,space_kind,space_ref,name,created_by_type,created_by,created_at)
    VALUES(?,?,'private',?,'Plans','user',?,?)`,
    )
    .run(folder, ORG, ADA, ADA, clock.t - 2);
  raw
    .prepare(
      `INSERT INTO share(id,org_id,target_kind,target_id,grantee_kind,grantee_id,role,created_by_type,created_by,created_at)
    VALUES(?,?,'folder',?,'person',?,'viewer','user',?,?)`,
    )
    .run(grant, ORG, folder, BOB, ADA, clock.t - 1);
  raw
    .prepare(
      `INSERT INTO upload(id,org_id,token_hash,space_kind,space_ref,folder_id,name,bytes,parts,file_id,version_id,
    object_key,store_upload_id,head_hex,status,by_type,by_id,by_role,created_at,expires_at)
    VALUES(?,?,?,'private',?,?,?,?,2,?,?,?,?,?,'open','user',?,'member',?,?)`,
    )
    .run(
      id,
      ORG,
      await hash(token),
      ADA,
      folder,
      name,
      bytes,
      file,
      version,
      key,
      upload,
      first.subarray(0, 512).toString("hex"),
      ADA,
      clock.t,
      clock.t + DRIVE_UPLOAD_TTL_SECONDS * 1000,
    );
  raw.prepare("INSERT INTO upload_part(upload_id,n,bytes,etag,sha256) VALUES(?,1,?,?,?)").run(id, first.length, etag, await hash(first));
  if (earlier === "0014") raw.prepare("UPDATE upload SET web_resume=1,parts_revision=1 WHERE id=?").run(id);
  clock.t += 1000;
  migrate(
    raw,
    migrationFiles().filter((f) => f >= stopBefore),
  );
  expect(raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  return { ...w, token };
}

describe.each(["0008", "0014"] as const)("Transfers begun on schema %s", (earlier) => {
  it("preserves an existing folder grant, multipart bytes, file identity and exact byte accounting", async () => {
    const { drive, service, raw, token, usageRow } = await upgrade(earlier);
    expect(await uploadStatus(drive, id, token)).toMatchObject({ status: "open", parts: 2, received: [1] });
    expect(usageRow()).toMatchObject({ used_bytes: 0, reserved_bytes: bytes });
    expect((await pendingTransfers(drive, person(ADA))).items).toHaveLength(earlier === "0008" ? 0 : 1);
    expect(await service.confirmLegacyUpload!(caller, id, token)).toEqual({ ok: true, value: earlier === "0008" });
    for (const other of [
      { ...caller, userId: BOB },
      { ...caller, orgId: OTHER_ORG },
    ]) {
      expect(await service.confirmLegacyUpload!(other, id, token)).toEqual({ ok: true, value: false });
    }
    expect(await service.putPart(id, token, 2, end)).toMatchObject({ ok: true, value: { n: 2, bytes: end.length } });
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await service.completeUpload(id, token)).toMatchObject({
        ok: true,
        value: { id: file, versionId: version, name, bytes, folderId: folder },
      });
      expect(usageRow()).toMatchObject({ used_bytes: bytes, reserved_bytes: 0 });
    }
    const opened = await readContent(drive, person(BOB), file);
    expect(await hash(Buffer.from(await new Response(opened.object.body).arrayBuffer()))).toBe(await hash(Buffer.concat([first, end])));
    expect(raw.prepare("SELECT digests FROM files_download_parts WHERE object_key=?").get(key)).toEqual({
      digests: (await hash(first)) + (await hash(end)),
    });
    await unshare(drive, person(ADA), grant);
    await expect(readContent(drive, person(BOB), file)).rejects.toMatchObject({ code: "not_found" });
  });

  it("does not publish to a newly shared folder after an interrupted completion", async () => {
    const { drive, service, raw, token, blobs, clock, usageRow } = await upgrade(earlier);
    expect((await service.putPart(id, token, 2, end)).ok).toBe(true);
    raw.prepare("UPDATE upload SET status='completing',completing_at=? WHERE id=?").run(clock.t, id);
    clock.t += 6 * 60_000;
    await share(drive, person(ADA), folder, { grantee: { kind: "person", userId: CAROL }, role: "viewer" });
    await sweep(drive);
    expect(raw.prepare("SELECT status FROM upload WHERE id=?").get(id)).toEqual({ status: "aborted" });
    expect(raw.prepare("SELECT id FROM file").all()).toEqual([]);
    expect(usageRow()).toMatchObject({ used_bytes: 0, reserved_bytes: 0 });
    expect(await blobs.get(key)).toBeNull();
  });
});
