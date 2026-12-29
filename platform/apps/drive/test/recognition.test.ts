import { describe, expect, it, vi } from "vitest";
import { command } from "../src/commands.js";
import { indexStatus, search, writeFile, makePreviews, share, copyFile, purge, trash } from "../src/drive.js";
import { supportedScan } from "../src/recognition.js";
import { previewKey } from "../src/preview.js";
import { ADA, BOB, ORG, person, text, world } from "./harness.js";

const admin = person(ADA, "owner"),
  member = person(BOB),
  mine = { kind: "private" as const, userId: ADA };
function setup() {
  const w = world(),
    d = w.drive;
  const extract = vi.fn(async () => "\fNairobi sunrise\fHarbour records");
  d.ocr = { extract };
  const scan = (marker: string = "Scanned") => text("%PDF-1.7\n%" + marker + "\n%%EOF");
  const upload = (name = "Ledger.pdf", marker?: string, replaceFileId?: string) =>
    writeFile(d, admin, { name, bytes: scan(marker), space: mine, replaceFileId });
  const policy = (automatic: boolean, revision = 0, p = admin) => command(d, p, { op: "recognition", set: { automatic, revision } });
  const recognize = (f: { id: string; versionId: string }, p = admin) =>
    command(d, p, { op: "recognize", id: f.id, version: f.versionId, confirm: true });
  const ids = async (q: string, p = admin) => (await search(d, p, q)).map((f) => f.id);
  return { ...w, d, extract, upload, recognize, policy, ids };
}
describe("Workspace and on-demand recognition", () => {
  it("requires an explicit choice, a live writer and the same revision", async () => {
    const { d, extract, upload, recognize, ids, raw } = setup();
    const f = await upload();
    await makePreviews(d);
    expect(await command(d, admin, { op: "recognition" })).toEqual({ available: true, automatic: false, revision: 0 });
    expect(extract).not.toHaveBeenCalled();
    expect(await indexStatus(d, admin, f.id)).toMatchObject({ status: "name", canRecognize: true });
    await expect(command(d, admin, { op: "recognize", id: f.id, version: f.versionId, confirm: false } as never)).rejects.toMatchObject({
      code: "invalid",
    });
    await expect(recognize(f, member)).rejects.toMatchObject({ code: "not_found" });
    await share(d, admin, f.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
    expect((await indexStatus(d, member, f.id)).canRecognize).toBeUndefined();
    await expect(recognize(f, member)).rejects.toMatchObject({ code: "forbidden" });
    const saved = await upload("Ledger.pdf", "Replaced", f.id);
    await makePreviews(d);
    await expect(recognize(f)).rejects.toMatchObject({ code: "conflict" });
    expect(extract).not.toHaveBeenCalled();
    expect(await recognize(saved)).toMatchObject({ status: "text", recognizedPages: 2 });
    expect(await ids("Nairobi", member)).toEqual([saved.id]);
    const read = (version = saved.versionId, p = member) => command(d, p, { op: "recognizedText", id: saved.id, version });
    expect(await read()).toEqual([
      { number: 2, text: "Nairobi sunrise" },
      { number: 3, text: "Harbour records" },
    ]);
    await expect(read(f.versionId)).rejects.toMatchObject({ code: "not_found" });
    await command(d, admin, { op: "delivery", id: saved.id, set: { actions: ["copy"], scope: "readers", revision: 0 } });
    await expect(read()).rejects.toMatchObject({ code: "forbidden" });
    expect(await read(saved.versionId, admin)).toHaveLength(2);
    await expect(recognize(saved)).rejects.toMatchObject({ code: "conflict" });
    expect(extract).toHaveBeenCalledOnce();
    expect(raw.prepare("SELECT count(*) n FROM audit_log WHERE action='recognition.requested'").get()).toEqual({ n: 1 });
  });
  it("keeps choices tenant-specific, refuses stale manager updates and rechecks queued automatic jobs", async () => {
    const { d, extract, upload, policy, ids } = setup();
    await expect(policy(true, 0, member)).rejects.toMatchObject({ code: "forbidden" });
    expect(await policy(true)).toMatchObject({ automatic: true, revision: 1 });
    await expect(policy(false, 0)).rejects.toMatchObject({ code: "conflict" });
    expect(await command(d, person(ADA, "owner", "org_elsewhere"), { op: "recognition" })).toMatchObject({ automatic: false });
    const first = await upload();
    await policy(false, 1);
    await makePreviews(d);
    expect(extract).not.toHaveBeenCalled();
    await policy(true, 2);
    const second = await upload("Another.pdf", "Second");
    await makePreviews(d);
    expect(extract).toHaveBeenCalledOnce();
    expect(await ids("Nairobi")).toEqual([second.id]);
    expect(await indexStatus(d, admin, first.id)).toMatchObject({ canRecognize: true });
    d.filePrincipal = async () => ({ kind: "person", role: "member", personal: false });
    await expect(policy(false, 3)).rejects.toMatchObject({ code: "forbidden" });
  });
  it("preserves embedded pages, fills only the missing text and removes private derivatives on final deletion", async () => {
    const { d, extract, ids, raw, recognize, blobs, clock } = setup();
    const stream = "BT /F1 12 Tf (Ferry receipt) Tj ET";
    const data = text(`%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>
endobj
4 0 obj
<< /Type /Page /Parent 2 0 R /Contents 7 0 R >>
endobj
5 0 obj
<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>
endobj
6 0 obj
<< /Length ${stream.length} >>
stream
${stream}
endstream
endobj
7 0 obj
<< /Length 0 >>
stream
endstream
endobj
trailer
<< /Root 1 0 R >>
%%EOF`);
    const f = await writeFile(d, admin, { name: "Crossing.pdf", space: mine, bytes: data });
    await makePreviews(d);
    expect(await ids("Ferry")).toEqual([f.id]);
    expect(extract).not.toHaveBeenCalled();
    extract
      .mockRejectedValueOnce(new Error("timeout"))
      .mockRejectedValueOnce(new Error("timeout"))
      .mockRejectedValueOnce(new Error("timeout"));
    expect(await recognize(f)).toMatchObject({ status: "pending" });
    for (let i = 0; i < 2; i++) {
      clock.t += 11 * 60_000;
      await makePreviews(d);
    }
    expect(await indexStatus(d, admin, f.id)).toMatchObject({ status: "text", recognitionFailed: true, canRecognize: true });
    expect(await ids("Ferry")).toEqual([f.id]);
    extract.mockResolvedValueOnce("Unreliable word\fConfirmed information");
    expect(await recognize(f)).toMatchObject({ recognizedPages: 1 });
    expect(await ids("Ferry")).toEqual([f.id]);
    expect(await ids("Unreliable")).toEqual([]);
    expect(await ids("Confirmed")).toEqual([f.id]);
    expect(await ids("Confirmed", member)).toEqual([]);
    const read = { op: "recognizedText" as const, id: f.id, version: f.versionId };
    expect(await command(d, admin, read)).toEqual([{ number: 2, text: "Confirmed information" }]);
    await expect(command(d, member, read)).rejects.toMatchObject({ code: "not_found" });
    const key = (raw.prepare("SELECT object_key FROM preview WHERE org_id=?").get(ORG) as { object_key: string }).object_key;
    const derivative = previewKey(key, "text");
    const copy = await copyFile(d, admin, f.id, { space: mine, folderId: null });
    await trash(d, admin, f.id);
    await purge(d, admin, f.id);
    expect(await blobs.get(derivative)).toBeTruthy();
    expect(await ids("Confirmed")).toEqual([copy.id]);
    await trash(d, admin, copy.id);
    await purge(d, admin, copy.id);
    expect(await blobs.get(derivative)).toBeNull();
    expect(raw.prepare("SELECT count(*) n FROM files_text_map").get()).toEqual({ n: 0 });
    expect(await ids("Confirmed")).toEqual([]);
  });
  it("leaves earlier revisions alone when backfilling covers or re-enabling automatic processing", async () => {
    const { d, extract, upload, policy, clock, raw } = setup();
    const old = await upload();
    raw.prepare("DELETE FROM preview").run();
    clock.t++;
    await policy(true);
    expect(await indexStatus(d, admin, old.id, true)).toMatchObject({ status: "pending" });
    await makePreviews(d);
    expect(extract).not.toHaveBeenCalled();
    const waiting = await upload("Waiting.pdf", "second");
    clock.t++;
    await policy(false, 1);
    clock.t++;
    await policy(true, 2);
    await makePreviews(d);
    expect(extract).not.toHaveBeenCalled();
    expect(await indexStatus(d, admin, waiting.id)).toMatchObject({ canRecognize: true });
    const item = await upload("Discarded.pdf", "third");
    await trash(d, admin, item.id);
    await makePreviews(d);
    expect(extract).not.toHaveBeenCalled();
  });
  it("handles an unreadable image, a retry, absent processors, unsupported bytes and size limits", async () => {
    const { d, extract, recognize, policy } = setup();
    expect(supportedScan("image/png", 20 * 1024 * 1024)).toBe(true);
    expect(supportedScan("image/png", 20 * 1024 * 1024 + 1)).toBe(false);
    expect(supportedScan("image/svg+xml", 1024)).toBe(false);
    expect(supportedScan("application/pdf", 0)).toBe(false);
    const bytes = new Uint8Array(100);
    bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
    const image = await writeFile(d, admin, { space: mine, bytes, name: "Receipt.png" });
    const note = await writeFile(d, admin, { space: mine, bytes: text("Non-image"), name: "Receipt.txt" });
    await makePreviews(d);
    await expect(recognize(note)).rejects.toMatchObject({ code: "unavailable" });
    extract.mockResolvedValueOnce(" ");
    expect(await recognize(image)).toMatchObject({ recognitionFailed: true, canRecognize: true });
    d.thumbnailer = {
      thumbnail: async () => {
        throw new Error("Cover unavailable");
      },
    };
    extract.mockResolvedValueOnce("Orchard");
    expect(await recognize(image)).toMatchObject({ recognizedPages: 1, status: "text" });
    expect(await command(d, admin, { op: "recognizedText", id: image.id, version: image.versionId })).toEqual([
      { number: 1, text: "Orchard" },
    ]);
    d.ocr = undefined;
    await expect(policy(true)).rejects.toMatchObject({ code: "unavailable" });
    await expect(recognize(image)).rejects.toMatchObject({ code: "unavailable" });
  });
});
