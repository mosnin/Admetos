import { describe, it, expect } from "vitest";
import { command } from "../src/commands.js";
import { writeFile, readContent, putPart, startUpload, completeUpload } from "../src/drive.js";
import { sniff } from "../src/sniff.js";
import type { Person } from "../src/guest.js";
import { world, person, text, ADA, BOB, ORG, PERSONAL_ORG } from "./harness.js";
const envelope = "application/x-age";
const bytes = text("age-encryption.org/v1\nSynthetic envelope for detection only");
const sample = { name: "Private.age", bytes, mediaType: envelope };
function setup(personal = false) {
  const { drive: d, raw } = world();
  const p = { ...person(ADA, "owner", personal ? PERSONAL_ORG : ORG, { personal }), filesSession: "r".repeat(43) } as Person;
  const actor = { person: ADA, workspace: p.orgId };
  const policy = (revision: number, encrypted?: boolean, deny = false) =>
    command(d, p, {
      op: "devicePolicy",
      actor,
      exports: "all",
      offline: deny ? "none" : "all",
      transfers: false,
      revision,
      ...(encrypted === undefined ? {} : { encrypted }),
    });
  return { p, actor, d, policy, raw };
}
describe("Client-encrypted originals", () => {
  it("recognizes the bytes of binary and armored age envelopes", () => {
    expect(sniff(bytes, "text/plain")).toBe(envelope);
    expect(sniff(text("-----BEGIN AGE ENCRYPTED FILE-----\n"))).toBe(envelope);
    expect(sniff(text("age-encryption.org/v1 is the header."), "text/plain")).toBe("text/plain");
  });
  it("restricts uploads by default in managed workspaces, even after a rename or a policy change", async () => {
    const { d, p, policy, raw } = setup();
    await expect(writeFile(d, p, sample)).rejects.toMatchObject({ code: "forbidden" });
    await expect(writeFile(d, p, { name: "Notes.txt", mediaType: "text/plain", bytes })).rejects.toMatchObject({ code: "forbidden" });
    await policy(0, true);
    const t = await startUpload(d, p, { ...sample, bytes: bytes.length, resumable: true });
    await putPart(d, t.uploadId, t.token, 1, bytes);
    await policy(1, false);
    await expect(completeUpload(d, t.uploadId, t.token)).rejects.toMatchObject({ code: "forbidden" });
    expect(raw.prepare("select used_bytes,reserved_bytes from org_usage").get()).toMatchObject({ used_bytes: 0, reserved_bytes: 0 });
    expect(raw.prepare("select * from file_version").all()).toEqual([]);
  });
  it("rechecks the policy in the commit even when inspection takes time", async () => {
    const { d, p, policy, raw } = setup();
    await policy(0, true);
    raw.exec("CREATE TRIGGER simulate_change AFTER INSERT ON file_version BEGIN UPDATE files_device_policy SET encrypted=0; END;");
    await expect(writeFile(d, p, sample)).rejects.toMatchObject({ code: "forbidden" });
    expect(raw.prepare("select * from file_version").all()).toEqual([]);
    expect(raw.prepare("select * from file").all()).toEqual([]);
  });
  it("supports personal keys, preserves older policy writes and never treats raw plaintext as an encrypted file", async () => {
    const { d, p, actor, policy } = setup(true);
    await expect(writeFile(d, p, { ...sample, bytes: text("clear text") })).rejects.toMatchObject({ code: "forbidden" });
    const f = await writeFile(d, p, sample);
    expect(f.mediaType).toBe(envelope);
    const guard = { op: "encryptionCheck", actor, source: { file: f.id, version: f.versionId } } as const;
    expect(await command(d, p, guard)).toEqual({ enabled: true, personal: true });
    await expect(command(d, p, { ...guard, actor: { ...actor, person: BOB } })).rejects.toThrow();
    await expect(command(d, p, { ...guard, source: { ...guard.source, version: "ver_" + "X".repeat(24) } })).rejects.toThrow();
    await policy(0, false);
    await policy(1);
    expect(await command(d, p, guard)).toMatchObject({ enabled: false });
    expect((await readContent(d, p, f.id)).mediaType).toBe(envelope);
    await policy(2, true, true);
    await expect(command(d, p, guard)).rejects.toMatchObject({ code: "forbidden" });
  });
});
