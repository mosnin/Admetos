import { it, expect, describe, vi } from "vitest";
import { command } from "../src/commands.js";
import { privateRenderer } from "../src/renditions.js";
import { streamContent, writeFile, share, unshare, sweep } from "../src/drive.js";
import { ADA, BOB, person, text, world } from "./harness.js";

const rendered = text("%PDF-1.6\npages\n%%EOF");
async function setup() {
  const w = world(),
    d = w.drive;
  const owner = person(ADA, "owner"),
    member = person(BOB);
  const original = text("PK\u0003\u0004 sample archive");
  const input = { space: { kind: "private" as const, userId: ADA }, name: "Report.docx", bytes: original };
  const file = await writeFile(d, owner, input);
  const ask = { op: "rendition" as const, id: file.id, version: file.versionId, format: "paper" as const };
  const prepare = { ...ask, prepare: true };
  const view = { versionId: file.versionId, rendition: "paper" as const };
  const make = vi.fn(async (body: ReadableStream<Uint8Array>) => {
    expect(new Uint8Array(await new Response(body).arrayBuffer())).toEqual(original);
    return rendered;
  });
  const grantee = { kind: "person" as const, userId: BOB };
  const grant = async () => (await share(d, owner, file.id, { grantee, role: "viewer" })).shareId;
  d.renderer = { convert: make };
  return { ...w, d, make, input, ask, prepare, view, grant, owner, member, file };
}
describe("temporary reader renditions", () => {
  it("checks an older AVI header on its exact authorized revision before preparing an MP4", async () => {
    const { drive: d, raw } = world();
    const owner = person(ADA, "owner"),
      viewer = person(BOB);
    const make = vi.fn(async (_body: ReadableStream<Uint8Array>) => text("0000ftypisom preview"));
    d.renderer = { convert: make };
    for (const valid of [false, true]) {
      const bytes = text(valid ? "RIFF....AVI LIST value" : "RIFF....DATA false extension");
      const file = await writeFile(d, owner, {
        space: { kind: "private", userId: ADA },
        name: valid ? "Original.avi" : "Other.avi",
        bytes,
      });
      raw.prepare("UPDATE file_version SET media_type='application/octet-stream' WHERE id=?").run(file.versionId);
      const ask = { op: "rendition" as const, id: file.id, version: file.versionId, format: "mobile" as const };
      const get = vi.spyOn(d.blobs, "get");
      try {
        await expect(command(d, viewer, ask)).rejects.toMatchObject({ code: "not_found" });
        expect(get).not.toHaveBeenCalled();
        expect(await command(d, owner, ask)).toEqual({ state: valid ? "available" : "unavailable" });
        expect(get).toHaveBeenCalledExactlyOnceWith(expect.any(String), { offset: 0, length: 12 });
        expect(make).not.toHaveBeenCalled();
        expect(await command(d, owner, { ...ask, prepare: true })).toMatchObject({ state: valid ? "ready" : "unavailable" });
        expect(make).toHaveBeenCalledTimes(valid ? 1 : 0);
        if (valid) expect(await new Response(make.mock.calls[0]![0]).text()).toBe("RIFF....AVI LIST value");
      } finally {
        get.mockRestore();
      }
    }
  });
  it("separates each video quality, protects its ranges and leaves quota and the original unchanged", async () => {
    const { drive: d, raw, clock, usageRow } = world();
    const owner = person(ADA, "owner"),
      member = person(BOB);
    const bytes = text("0000ftypisom Source video content");
    const file = await writeFile(d, owner, { space: { kind: "private", userId: ADA }, name: "Study.mp4", bytes });
    const grant = await share(d, owner, file.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
    const make = vi.fn(async (body: ReadableStream<Uint8Array>, length: number, format: string) => {
      expect(length).toBe(bytes.length);
      expect(new Uint8Array(await new Response(body).arrayBuffer())).toEqual(bytes);
      return text("0000ftypisom " + format);
    });
    d.renderer = { convert: make };
    const query = { op: "rendition" as const, id: file.id, version: file.versionId, prepare: true };
    const formats = ["compact", "mobile"] as const;
    for (const format of formats) {
      const result = await command(d, member, { ...query, format });
      expect(result).toEqual({ state: "ready", bytes: 13 + format.length });
      expect(await command(d, owner, { ...query, format })).toEqual(result);
    }
    expect(make).toHaveBeenCalledTimes(2);
    expect(raw.prepare("SELECT count(DISTINCT object_key) AS n FROM files_rendition WHERE version_id=?").get(file.versionId)).toEqual({
      n: 2,
    });
    for (const rendition of formats) {
      const read = { versionId: file.versionId, rendition, range: "bytes=13-" };
      const response = await streamContent(d, member, file.id, read);
      expect(response.status).toBe(206);
      expect(response.headers.get("content-type")).toBe("video/mp4");
      expect(await response.text()).toBe(rendition);
      await expect(streamContent(d, member, file.id, { ...read, download: true })).rejects.toMatchObject({ code: "not_found" });
    }
    await unshare(d, owner, grant.shareId);
    for (const rendition of formats) {
      await expect(streamContent(d, member, file.id, { versionId: file.versionId, rendition })).rejects.toMatchObject({
        code: "not_found",
      });
      await expect(command(d, member, { ...query, format: rendition })).rejects.toMatchObject({ code: "not_found" });
    }
    clock.t += 6 * 3600000 + 1;
    for (const rendition of formats)
      await expect(streamContent(d, owner, file.id, { versionId: file.versionId, rendition })).rejects.toMatchObject({ code: "not_found" });
    await command(d, owner, { ...query, format: "compact" });
    expect(make).toHaveBeenCalledTimes(3);
    expect(usageRow()?.used_bytes).toBe(bytes.length);
    const download = await streamContent(d, owner, file.id, { download: true });
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(bytes);
  });
  it("can be disabled, never overwrites a source, and rechecks all range reads", async () => {
    const { d, make, input, ask, prepare, view, grant, owner, member, file, usageRow } = await setup();
    const adapter = d.renderer;
    d.renderer = undefined;
    expect(await command(d, owner, prepare)).toEqual({ state: "unavailable" });
    d.renderer = adapter;
    expect(await command(d, owner, ask)).toEqual({ state: "available" });
    await expect(command(d, member, ask)).rejects.toMatchObject({ code: "not_found" });
    await expect(streamContent(d, owner, file.id, view)).rejects.toMatchObject({ code: "not_found" });
    const permission = await grant();
    expect(await command(d, member, prepare)).toEqual({ state: "ready", bytes: rendered.byteLength });
    expect(await command(d, owner, prepare)).toMatchObject({ state: "ready" });
    expect(make).toHaveBeenCalledOnce();
    const r = await streamContent(d, member, file.id, { ...view, range: "bytes=0-4" });
    expect(r.status).toBe(206);
    expect(await r.text()).toBe("%PDF-");
    await unshare(d, owner, permission);
    await expect(streamContent(d, member, file.id, view)).rejects.toThrow();
    await expect(streamContent(d, owner, file.id, { ...view, download: true })).rejects.toThrow();
    const original = await streamContent(d, owner, file.id, { download: true });
    expect(new Uint8Array(await original.arrayBuffer())).toEqual(input.bytes);
    expect(usageRow()?.used_bytes).toBe(input.bytes.length);
  });
  it("requires a current permission for layout export and suppresses processing when downloads are restricted", async () => {
    const { d, owner, member, grant, view, file, prepare, make, clock } = await setup();
    await grant();
    const check = { op: "exportPreview" as const, id: file.id, version: file.versionId, target: { kind: "layout" as const } };
    await expect(command(d, member, check)).rejects.toMatchObject({ code: "not_found" });
    await command(d, owner, { op: "delivery", id: file.id, set: { actions: ["download"], scope: "readers", revision: 0 } });
    await expect(command(d, member, prepare)).rejects.toMatchObject({ code: "forbidden" });
    expect(make).not.toHaveBeenCalled();
    await command(d, owner, { op: "delivery", id: file.id, set: { actions: ["copy"], scope: "readers", revision: 1 } });
    await command(d, member, prepare);
    expect((await streamContent(d, member, file.id, view)).status).toBe(200);
    await expect(command(d, member, check)).rejects.toMatchObject({ code: "forbidden" });
    expect(await command(d, owner, check)).toEqual({ ok: true });
    await command(d, owner, { op: "delivery", id: file.id, set: { actions: [], scope: "readers", revision: 2 } });
    expect(await command(d, member, check)).toEqual({ ok: true });
    clock.t += 6 * 3600000 + 1;
    await expect(command(d, member, check)).rejects.toMatchObject({ code: "not_found" });
  });
  it("discards a layout when a new restriction takes effect during processing", async () => {
    const { d, owner, member, prepare, ask, grant, file } = await setup();
    await grant();
    d.renderer = {
      convert: async () => {
        await command(d, owner, { op: "delivery", id: file.id, set: { actions: ["download"], scope: "readers", revision: 0 } });
        return rendered;
      },
    };
    await expect(command(d, member, prepare)).rejects.toMatchObject({ code: "forbidden" });
    expect(await command(d, owner, ask)).toEqual({ state: "available" });
  });
  it("expires its derivative without removing the original", async () => {
    const { d, owner, clock, raw, prepare, ask, file, view } = await setup();
    await command(d, owner, prepare);
    const { object_key } = raw.prepare("SELECT object_key FROM files_rendition").get() as { object_key: string };
    clock.t += 6 * 3600000 + 1;
    expect(await command(d, owner, ask)).toEqual({ state: "available" });
    await expect(streamContent(d, owner, file.id, view)).rejects.toMatchObject({ code: "not_found" });
    await sweep(d);
    expect(await d.blobs.get(object_key)).toBeNull();
    expect((await streamContent(d, owner, file.id, {})).status).toBe(200);
  });
  it("rejects stale access mid-conversion and shares a single lease", async () => {
    const { d, owner, member, prepare, ask, grant } = await setup();
    const permission = await grant();
    d.renderer = {
      convert: async () => {
        expect(await command(d, owner, prepare)).toEqual({ state: "working" });
        await unshare(d, owner, permission);
        return rendered;
      },
    };
    await expect(command(d, member, prepare)).rejects.toMatchObject({ code: "not_found" });
    expect(await command(d, owner, ask)).toEqual({ state: "available" });
  });
  it("never publishes bad output, exceeds no byte limits and isolates versions", async () => {
    const { d, owner, prepare, ask, view, input, file } = await setup();
    d.renderer = { convert: async () => text("<html>wrong content</html>") };
    expect(await command(d, owner, prepare)).toEqual({ state: "unavailable" });
    d.renderer = { convert: async () => rendered };
    await command(d, owner, prepare);
    const next = await writeFile(d, owner, { ...input, replaceFileId: file.id, bytes: text("PK\u0003\u0004 revision two") });
    expect(await command(d, owner, { ...ask, version: next.versionId })).toEqual({ state: "available" });
    await expect(streamContent(d, owner, file.id, { ...view, versionId: next.versionId })).rejects.toMatchObject({ code: "not_found" });
    expect((await streamContent(d, owner, file.id, view)).status).toBe(200);
    const engine = privateRenderer({
      fetch: async () =>
        new Response(rendered.slice(), { headers: { "content-type": "application/pdf", "x-files-length": String(rendered.length - 1) } }),
    } as Pick<Fetcher, "fetch">);
    await expect(engine.convert(new Response("workbook").body!, 8, "paper", "xlsx")).rejects.toThrow();
  });
});
