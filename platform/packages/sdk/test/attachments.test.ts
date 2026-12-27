import { describe, expect, it } from "vitest";
import { DRIVE_PART_BYTES, DRIVE_MAX_FILE_BYTES } from "@admetos/contracts";
import { attachmentSpace, prepareAttachment, type AttachmentOptions, type AttachmentReservation } from "../src/attachments.js";

const three = new Uint8Array([1, 2, 3]);
const uploadId = "upl_" + "a".repeat(24);
const token = "dut_" + "t".repeat(40);
const service = "https://drive.example.org";
const orgId = "org_00000001",
  appId = "invoices";
const file = "fil_" + "a".repeat(24);
const versionId = "ver_" + "b".repeat(24);
const urn = "urn:admetos:drive:file:" + file;
const clock = Date.parse("2026-12-27T00:00:00Z");
const expiresAt = new Date(clock + 300_000).toISOString();
const ticket = { uploadId, url: service + "/v1/uploads/" + uploadId, parts: 1, partBytes: DRIVE_PART_BYTES, token, expiresAt };
const open = { status: "open", received: [], parts: 1, expiresAt };
const done = { ...open, status: "completed", fileId: file, versionId };
const row = {
  id: file,
  urn,
  orgId,
  versionId,
  name: "x",
  space: { kind: "app", appId },
  folderId: null,
  scan: "clean",
  bytes: 3,
  mediaType: "text/plain",
  version: 1,
  trashedAt: null,
  createdBy: { type: "app", id: appId },
  createdAt: expiresAt,
  updatedAt: expiresAt,
  excerpt: null,
  sha256: "039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81",
};
const signed = {
  url: service + "/c/" + file + "/" + versionId + "?exp=" + Date.parse(expiresAt) / 1000 + "&d=i&sig=" + "a".repeat(64),
  expiresAt,
};
const json = (body: unknown, status = 200) => Response.json(body, { status });
type Output = Response | (() => Response | Promise<Response>);
function fixture(overrides: Partial<AttachmentOptions> = {}) {
  const calls: { url: string; method: string; headers: Headers; settings: RequestInit }[] = [];
  const replies: Output[] = [];
  const host: AttachmentOptions = {
    baseUrl: service,
    orgId,
    appId,
    now: () => clock,
    token: () => "private-backend",
    installation: { grant: { installationId: "install-1", revision: 1 }, current: () => true },
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), method: init!.method!, headers: new Headers(init?.headers), settings: init! });
      const next = replies.shift();
      if (!next) throw new Error("Unexpected request");
      return typeof next === "function" ? next() : next;
    }) as typeof fetch,
    ...overrides,
  };
  const client = attachmentSpace(host);
  async function reserved() {
    const source = await prepareAttachment(three);
    replies.push(json(ticket, 201));
    const grant = await client.reserve({ name: "x" }, source);
    return { grant, source };
  }
  return { client, host, reserved, replies, calls };
}

describe("attachment source and delivery", () => {
  it("binds a nonzero view, never a caller-owned buffer, and checks it again on dispatch", async () => {
    const data = new Uint8Array([0, 1, 2, 3, 0]);
    const source = await prepareAttachment(data.subarray(1, 4));
    expect(source.checksum).toBe(row.sha256);
    const copy = await source.part(1);
    copy.fill(9);
    expect(await source.part(1)).toEqual(three);
    data[1] = 7;
    await expect(source.part(1)).rejects.toMatchObject({ code: "precondition_failed" });
    for (const bad of [0, 1.1, 2, NaN]) await expect(source.part(bad)).rejects.toMatchObject({ code: "invalid_argument" });
  });

  it("reads no source beyond the defined span or part limit", async () => {
    let reads = 0;
    const read = () => {
      reads++;
      return new Uint8Array(2);
    };
    for (const bytes of [-1, NaN, 1.1, DRIVE_MAX_FILE_BYTES + 1]) {
      await expect(prepareAttachment({ bytes, read })).rejects.toMatchObject({ code: "invalid_argument" });
    }
    expect(reads).toBe(0);
    await expect(prepareAttachment({ bytes: 3, read })).rejects.toMatchObject({ code: "precondition_failed" });
    await expect(prepareAttachment({ bytes: 2, read }, AbortSignal.abort())).rejects.toMatchObject({ code: "aborted" });
    expect(reads).toBe(1);
  });

  it("carries only the correct credential on each service request and exports no raw file data", async () => {
    const { client, reserved, replies, calls } = fixture();
    const { grant, source } = await reserved();
    replies.push(json(open), json({ n: 1, bytes: 3 }), json(row), json(done), json({ file: row }));
    const result = await client.advance(grant, source);
    expect(result).toEqual({
      state: "completed",
      file: { urn, versionId, mediaType: "text/plain", bytes: 3, scan: "clean", trashed: false },
    });
    replies.push(json({ file: row }), json(signed), new Response(three, { headers: { "content-length": "3" } }));
    const download = await client.read(urn, versionId);
    expect(new Uint8Array(await new Response(download.body).arrayBuffer())).toEqual(three);
    expect(calls.map((c) => c.method)).toEqual(["POST", "GET", "PUT", "POST", "GET", "GET", "GET", "POST", "GET"]);
    const app = "Bearer private-backend",
      one = "Bearer " + token;
    expect(calls.map((c) => c.headers.get("authorization"))).toEqual([app, one, one, one, one, app, app, app, null]);
    for (const c of calls) {
      expect(c.settings).toMatchObject({ redirect: "manual", cache: "no-store", credentials: "omit" });
      expect(c.headers.get("traceparent")).toHaveLength(55);
    }
    expect(calls.at(-1)?.url).toBe(signed.url);
    expect(JSON.stringify([download, result])).not.toMatch(/drive\.example|signature|token|dut_|private-backend/);
  });

  it("requires the backing installation and exact source, including after a new process restores a ticket", async () => {
    const { client, host, reserved, replies, calls } = fixture();
    const { grant, source } = await reserved();
    const other = await prepareAttachment(new Uint8Array([1, 2, 4]));
    await expect(client.advance(grant, other)).rejects.toMatchObject({ sent: false, code: "precondition_failed" });
    for (const changed of [
      { orgId: "org_next" },
      { appId: "another" },
      { baseUrl: service + "/other" },
      { grant: { installationId: "install-2", revision: 1 } },
      { grant: { installationId: "install-1", revision: 2 } },
      { name: ".." },
      { format: 2 },
      { ticket: { ...ticket, parts: 2 } },
      { ticket: { ...ticket, url: ticket.url + "/complete" } },
    ])
      await expect(client.advance({ ...grant, ...changed } as AttachmentReservation, source)).rejects.toMatchObject({
        sent: false,
      });
    for (const maxParts of [0, 17, 1.1])
      await expect(client.advance(grant, source, { maxParts })).rejects.toMatchObject({ sent: false });
    expect(calls).toHaveLength(1);
    replies.push(json(open));
    const restored = attachmentSpace(host);
    expect(await restored.inspect(JSON.parse(JSON.stringify(grant)))).toEqual({ state: "open", missing: [1], expiresAt });
    const local = fixture({ installation: undefined });
    const ephemeral = await local.reserved();
    await expect(attachmentSpace(local.host).inspect(ephemeral.grant)).rejects.toMatchObject({
      code: "precondition_failed",
      sent: false,
    });
  });

  it("observes each withheld transition without a new part or completion", async () => {
    const { client, reserved, replies, calls } = fixture();
    const { grant, source } = await reserved();
    for (const status of ["completing", "aborted"]) {
      replies.push(json({ ...open, status }));
      expect(await client.advance(grant, source)).toEqual({ state: status });
    }
    replies.push(json(done), json({ file: { ...row, version: 2, versionId: "ver_" + "z".repeat(24) } }));
    expect(await client.advance(grant, source)).toEqual({ state: "superseded", urn, versionId });
    for (const reply of [
      { ...open, parts: 2 },
      { ...open, received: [1, 1] },
      { ...open, received: [2] },
      { ...open, fileId: file },
      { ...done, versionId: undefined },
      { ...done, fileId: undefined },
      { ...open, status: "unexpected" },
    ]) {
      replies.push(json(reply));
      await expect(client.advance(grant, source)).rejects.toMatchObject({ code: "invalid_response" });
    }
    expect(calls.slice(1).every((c) => c.method === "GET")).toBe(true);
  });

  it("does not trust an acknowledge, a fresh file or a matching version alone", async () => {
    const { client, reserved, replies, calls } = fixture();
    const { grant, source } = await reserved();
    replies.push(json(open), json({ n: 1, bytes: 2 }));
    await expect(client.advance(grant, source)).rejects.toMatchObject({ code: "invalid_response" });
    for (const changed of [
      { orgId: "other" },
      { space: { kind: "workspace" } },
      { space: { kind: "app", appId: "another" } },
      { urn: "urn:admetos:drive:file:fil_" + "z".repeat(24) },
      { id: "fil_" + "z".repeat(24) },
      { sha256: "d".repeat(64) },
      { createdBy: { type: "user", id: appId } },
      { name: "y" },
      { bytes: 4 },
      { version: 2 },
    ]) {
      replies.push(json(done), json({ file: { ...row, ...changed } }));
      await expect(client.inspect(grant)).rejects.toMatchObject({ code: "invalid_response" });
    }
    expect(calls.some((c) => c.url.endsWith("/complete"))).toBe(false);
    replies.push(new Response(null, { status: 204 }), json(done), json({ file: row }));
    expect(await client.cancel(grant)).toMatchObject({ state: "completed" });
  });
});

describe("private streaming and cancellation", () => {
  it("opens only a current clean file version and treats the viewing URL as private", async () => {
    const { client, calls, replies } = fixture();
    for (const file of [
      { ...row, scan: "pending" },
      { ...row, scan: "blocked" },
      { ...row, trashedAt: expiresAt },
    ]) {
      replies.push(json({ file }));
      await expect(client.read(urn, versionId)).rejects.toMatchObject({ code: "forbidden" });
    }
    expect(calls).toHaveLength(3);
    for (const url of [
      signed.url.replace(service, "https://alternate.example.org"),
      signed.url.replace(file, "fil_" + "y".repeat(24)),
      signed.url.replace(versionId, "ver_" + "z".repeat(24)),
      signed.url + "&d=a",
      signed.url.replace("/c/", "/d/"),
    ]) {
      replies.push(json({ file: row }), json({ ...signed, url }));
      await expect(client.read(urn, versionId)).rejects.toBeDefined();
    }
    expect(calls.some((c) => c.url.includes("/c/"))).toBe(false);
    await expect(client.file(urn + "/versions")).rejects.toMatchObject({ sent: false });
    await expect(client.remove(urn + "/versions")).rejects.toMatchObject({ sent: false });
  });
  it("enforces the byte count even when the source overstates or understates the length", async () => {
    const { client, replies } = fixture();
    for (const values of [
      [1, 2],
      [1, 2, 3, 4],
    ]) {
      replies.push(
        json({ file: row }),
        json(signed),
        new Response(new Uint8Array(values), { headers: { "content-length": "3" } })
      );
      const result = await client.read(urn, versionId);
      await expect(new Response(result.body).arrayBuffer()).rejects.toMatchObject({ code: "invalid_response" });
    }
    replies.push(json({ file: row }), json(signed), new Response(three, { headers: { "content-length": "2" } }));
    await expect(client.read(urn, versionId)).rejects.toMatchObject({ code: "invalid_response" });
  });
  it("bounds a stalled stream, empty chunk producer and caller cancellation", async () => {
    for (const mode of ["empty", "stalled", "abort", "cancel"]) {
      const { client, replies } = fixture();
      const abort = new AbortController();
      let stopped = 0,
        calls = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(c) {
          calls++;
          if (mode === "empty") c.enqueue(new Uint8Array());
        },
        cancel() {
          stopped++;
        },
      });
      replies.push(json({ file: row }), json(signed), new Response(body, { headers: { "content-length": "3" } }));
      const result = await client.read(urn, versionId, { signal: abort.signal, timeoutMs: mode === "stalled" ? 100 : 2000 });
      const reader = result.body.getReader();
      if (mode === "cancel") await reader.cancel();
      else {
        const attempt = reader.read();
        if (mode === "abort") abort.abort();
        const code = mode === "empty" ? "invalid_response" : mode === "abort" ? "aborted" : "deadline_exceeded";
        await expect(attempt).rejects.toMatchObject({ code });
      }
      expect(stopped).toBe(1);
      expect(calls).toBeLessThanOrEqual(67);
    }
  });
  it("does not expose the ticket, exception text or response to callers when transport fails", async () => {
    const { client, calls, replies, reserved } = fixture();
    const { grant, source } = await reserved();
    const first = () => {
      throw new Error("sensitive: " + token);
    };
    for (const response of [
      first,
      new Response(token, { status: 429 }),
      new Response(token, { status: 302 }),
      new Response(token),
      new Response("x".repeat(256 * 1024 + 1)),
    ]) {
      replies.push(response);
      const result = await client.advance(grant, source).catch((e) => e);
      expect(result).toMatchObject({ sent: true, name: "AdmetosError" });
      expect(String(result) + JSON.stringify(result)).not.toMatch(/dut_|sensitive|private-backend/);
    }
    expect(calls).toHaveLength(6);
  });
  it("does not dispatch after a late credential, caller cancellation or an installation change during input", async () => {
    let finish!: (v: string) => void;
    const delayed = fixture({
      token: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    await expect(delayed.client.file(urn, { timeoutMs: 20 })).rejects.toMatchObject({ code: "deadline_exceeded", sent: false });
    finish("current");
    await Promise.resolve();
    expect(delayed.calls).toHaveLength(0);
    let active = true;
    const { client, calls, replies, reserved } = fixture({
      installation: { grant: { installationId: "here", revision: 1 }, current: () => active },
    });
    const { grant, source } = await reserved();
    await expect(client.advance(grant, source, { signal: AbortSignal.abort() })).rejects.toMatchObject({
      code: "aborted",
      sent: false,
    });
    replies.push(json(open));
    const after = {
      ...source,
      part: async (n: number) => {
        active = false;
        return source.part(n);
      },
    };
    await expect(client.advance(grant, after)).rejects.toMatchObject({ code: "forbidden" });
    expect(calls.map((c) => c.method)).toEqual(["POST", "GET"]);
  });
  it("caps independent uploads while allowing a read of the last known state", async () => {
    for (const maxTransfers of [0, 1.5, 17]) expect(() => fixture({ maxTransfers })).toThrow();
    const { client, calls, replies, reserved } = fixture({ maxTransfers: 2 });
    const { grant, source } = await reserved();
    const ticketFor = (name: string) => {
      const uploadId = "upl_" + name.repeat(24);
      return { ...grant, ticket: { ...ticket, uploadId, url: service + "/v1/uploads/" + uploadId } };
    };
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const waitForStatus = async () => {
      await wait;
      return json({ ...open, status: "completing" });
    };
    replies.push(waitForStatus, waitForStatus, json(open));
    const a = client.advance(grant, source);
    const b = client.advance(ticketFor("b"), source);
    try {
      await expect(client.advance(ticketFor("c"), source)).rejects.toMatchObject({ code: "capacity_exhausted", sent: false });
      await expect(client.inspect(grant)).resolves.toMatchObject({ state: "open" });
    } finally {
      release();
    }
    expect(await Promise.all([a, b])).toEqual([{ state: "completing" }, { state: "completing" }]);
    expect(calls).toHaveLength(4);
    replies.push(json({ ...open, status: "aborted" }));
    expect(await client.advance(ticketFor("c"), source)).toEqual({ state: "aborted" });
  });

  it("retains a busy ticket until its transport has actually stopped", async () => {
    const { client, calls, replies, reserved } = fixture();
    const { grant, source } = await reserved();
    let release!: () => void, issued!: () => void;
    const entered = new Promise<void>((resolve) => {
      issued = resolve;
    });
    const pending = new Promise<Response>((resolve) => {
      release = () => resolve(json(open));
    });
    replies.push(() => {
      issued();
      return pending;
    });
    const controller = new AbortController();
    const attempt = client.advance(grant, source, { signal: controller.signal });
    await entered;
    controller.abort();
    await expect(attempt).rejects.toMatchObject({ code: "aborted", sent: true });
    try {
      await expect(client.advance(grant, source)).rejects.toMatchObject({ code: "capacity_exhausted", sent: false });
      await expect(client.cancel(grant)).rejects.toMatchObject({ code: "capacity_exhausted", sent: false });
      expect(calls).toHaveLength(2);
    } finally {
      release();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    replies.push(new Response(null, { status: 204 }), json({ ...open, status: "aborted" }));
    expect(await client.cancel(grant)).toEqual({ state: "aborted" });
    expect(calls.map((r) => r.method)).toEqual(["POST", "GET", "DELETE", "GET"]);
  });
});
