import { describe, expect, it } from "vitest";
import { DRIVE_MAX_FILE_BYTES, DRIVE_PART_BYTES } from "@admetos/contracts";
import { abortUpload, share, startUpload, unshare, writeFile } from "../src/drive.js";
import { sniff } from "../src/sniff.js";
import { ADA, BOB, ORG, OTHER_ORG, person, text, world } from "./harness.js";

const ada = { userId: ADA, orgId: ORG, role: "member", personal: false } as const;

describe("Signed-in Files reader", () => {
  it("streams single ranges of a specific version and rechecks a grant on each seek", async () => {
    const { drive, service, clock } = world();
    const file = await writeFile(drive, person(ADA), {
      name: "Proof.mp4",
      bytes: text("0000ftypisomabcdefghij"),
      space: { kind: "private", userId: ADA },
    });
    const bob = { ...ada, userId: BOB };
    const read = (range: string) => service.content(bob, file.id, { range, versionId: file.versionId });
    expect(await read("bytes=0-")).toMatchObject({ ok: false, code: "not_found" });
    const grant = await share(drive, person(ADA), file.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
    await writeFile(drive, person(ADA), { name: file.name, bytes: text("new"), replaceFileId: file.id });
    clock.t += 600_000;
    for (const [range, wanted, span] of [
      ["bytes=12-14", "abc", "12-14"],
      ["bytes=-3", "hij", "19-21"],
      ["bytes=20-", "ij", "20-21"],
    ] as const) {
      const r = await read(range);
      if (!r.ok) throw new Error(r.message);
      expect(r.value.status).toBe(206);
      expect(r.value.headers.get("content-range")).toBe("bytes " + span + "/22");
      expect(r.value.headers.get("content-type")).toBe("video/mp4");
      expect(r.value.headers.get("content-disposition")).toContain("inline");
      expect(r.value.headers.get("cross-origin-resource-policy")).toBe("same-origin");
      expect(r.value.headers.get("access-control-allow-origin")).toBeNull();
      expect(await r.value.text()).toBe(wanted);
    }
    for (const bad of ["bytes=22-", "bytes=4-2", "bytes=1-2,4-6", "bytes=-0"]) {
      const r = await read(bad);
      if (!r.ok) throw new Error(r.message);
      expect(r.value.status).toBe(416);
      expect(r.value.headers.get("content-range")).toBe("bytes */22");
    }
    expect(await service.content({ ...ada, orgId: OTHER_ORG }, file.id, {})).toMatchObject({ ok: false, code: "not_found" });
    await unshare(drive, person(ADA), grant.shareId);
    expect(await read("bytes=3-")).toMatchObject({ ok: false, code: "not_found" });
  });

  it("delivers only inert bytes for active content and refuses blocked versions", async () => {
    const { drive, service } = world();
    for (const source of ["<svg></svg>", "<!doctype html>", "<script></script>", "%PDF-1.7", "text"]) {
      const f = await writeFile(drive, person(ADA), { name: "a.png", bytes: text(source), mediaType: "image/png" });
      const r = await service.content(ada, f.id, {});
      if (!r.ok) throw new Error(r.message);
      expect(r.value.headers.get("content-type")).toBe("application/octet-stream");
      expect(r.value.headers.get("content-disposition")).toContain("attachment");
      expect(r.value.headers.get("content-security-policy")).toContain("sandbox");
      expect(await r.value.text()).toBe(source);
    }
    const f = await writeFile(drive, person(ADA), { name: "app", bytes: text("MZ") });
    expect(await service.content(ada, f.id, {})).toMatchObject({ ok: false, code: "blocked" });
  });

  it("reports held bytes separately and releases them on cancel", async () => {
    const { drive, service } = world();
    await writeFile(drive, person(ADA), { name: "Note", bytes: text("hello") });
    const t = await startUpload(drive, person(ADA), { name: "Movie", bytes: DRIVE_PART_BYTES + 1 });
    expect(await service.usage(ada)).toMatchObject({ bytes: 5, reservedBytes: DRIVE_PART_BYTES + 1, maxFileBytes: DRIVE_MAX_FILE_BYTES });
    await abortUpload(drive, t.uploadId, t.token);
    expect(await service.usage(ada)).toMatchObject({ bytes: 5, reservedBytes: 0 });
  });

  it("distinguishes common media containers and accepts UTF-8 cut at the sniff boundary", () => {
    expect(sniff(text("0000ftypavif"))).toBe("image/avif");
    expect(sniff(text("0000ftypM4A "))).toBe("audio/mp4");
    expect(sniff(text("OggSOpus"))).toBe("audio/ogg");
    expect(sniff(text("RIFF....AVI LIST"), "text/plain")).toBe("video/x-msvideo");
    expect(sniff(text("RIFF....WAVEdata"), "video/x-msvideo")).toBe("audio/wav");
    expect(sniff(text("RIFF....WEBP"), "video/x-msvideo")).toBe("image/webp");
    expect(sniff(text("fake AVI "), "video/x-msvideo")).not.toBe("video/x-msvideo");
    const ebml = [0x1a, 0x45, 0xdf, 0xa3, 0x8b, 0x42, 0x82];
    expect(sniff(Uint8Array.of(...ebml, 0x88, ...text("matroska")))).toBe("video/x-matroska");
    expect(sniff(Uint8Array.of(...ebml, 0x84, ...text("webm matroska")))).toBe("video/webm");
    expect(sniff(text("fLaC"))).toBe("audio/flac");
    expect(sniff(text("é".repeat(256)))).toBe("text/plain");
    expect(sniff(text("x" + "é".repeat(256)).slice(0, 512))).toBe("text/plain");
    expect(sniff(new Uint8Array([0xfe]))).toBe("application/octet-stream");
  });
});
