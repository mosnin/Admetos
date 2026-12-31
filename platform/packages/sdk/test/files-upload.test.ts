import { describe, expect, it, vi } from "vitest";
import { filesClient, FilesError } from "../src/files.js";

const uploadId = "upl_aaaaaaaaaaaaaaaa";
const id = "fil_yyyyyyyyyyyyyyyy";
const versionId = "ver_bbbbbbbbbbbbbbbb";
const ticket = {
  uploadId,
  partBytes: 4,
  parts: 2,
  token: "dut_" + "d".repeat(40),
  url: "https://different-environment.invalid/v1/uploads/" + uploadId,
};
const receipt = { status: "completed", fileId: id, versionId, parts: 2, received: [] };
const file = { id, versionId, urn: "urn:admetos:drive:file:" + id, name: "Hi.txt", mediaType: "text/plain", bytes: 5, scan: "clean" };
const lost = new TypeError("connection closed");
const saved = () => Response.json(file);
const ok = () => new Response(null, { status: 204 });
const input = { name: file.name, data: new Blob(["hello"]) };

function scenario(...responses: (() => Response)[]) {
  const auth = vi.fn(async () => "app-credential");
  const calls: string[] = [];
  const sent: Blob[] = [];
  const base = "https://files.example.test";
  const client = filesClient({
    apiOrigin: base,
    accessToken: auth,
    fetch: async (target, init) => {
      const url = new URL(String(target));
      expect(url.origin).toBe(base);
      expect(url.search).toBe("");
      expect(init?.credentials).toBe("omit");
      expect(init?.redirect).toBe("error");
      const header = new Headers(init?.headers).get("authorization");
      expect(header).toBe("Bearer " + (calls.length ? ticket.token : "app-credential"));
      calls.push((init?.method || "GET") + " " + url.pathname.replace("/v1/uploads/" + uploadId, "ticket"));
      if (init?.body instanceof Blob) sent.push(init.body);
      const next = responses.shift();
      if (!next) throw new Error("Unexpected call");
      return next();
    },
  });
  return { client, calls, auth, sent };
}

const start = () => Response.json(ticket);
const disconnect = (): never => {
  throw lost;
};
const status = () => Response.json(receipt);
const throughSave = ["POST /v1/uploads", "PUT ticket/parts/1", "PUT ticket/parts/2", "POST ticket/complete"];

describe("Uploads made by a connected product", () => {
  it("pins the origin and separates the app token from the upload ticket", async () => {
    const { client, calls, auth, sent } = scenario(start, ok, ok, saved);
    const progress = vi.fn();
    expect(await client.upload({ ...input, onProgress: progress })).toEqual(file);
    expect(progress.mock.calls).toEqual([
      [4, 5],
      [5, 5],
    ]);
    expect(await Promise.all(sent.map((chunk) => chunk.text()))).toEqual(["hell", "o"]);
    expect(calls).toEqual(throughSave);
    expect(auth).toHaveBeenCalledOnce();
  });

  it.each([
    ["connection loss", disconnect],
    ["truncated body", () => new Response("{")],
    ["temporary upstream outage", () => Response.json({ error: "unavailable" }, { status: 503 })],
  ] as const)("recovers %s only through the committed ticket", async (_, send) => {
    const { client, calls, auth } = scenario(start, ok, ok, send, status, saved);
    expect(await client.upload(input)).toEqual(file);
    expect(calls).toEqual([...throughSave, "GET ticket", "POST ticket/complete"]);
    expect(auth).toHaveBeenCalledOnce();
  });

  it.each(["open", "completing", "aborted"])("never replays a save when the ticket state is %s", async (state) => {
    const { client, calls } = scenario(start, ok, ok, disconnect, () => Response.json({ status: state }));
    await expect(client.upload(input)).rejects.toBe(lost);
    expect(calls).toEqual([...throughSave, "GET ticket"]);
  });

  it.each([{ parts: 3 }, { fileId: null }, { versionId: ["ver_cccccccccccccccc"] }])(
    "requires an intact completion receipt %#",
    async (change) => {
      const { client, calls } = scenario(start, ok, ok, disconnect, () => Response.json({ ...receipt, ...change }));
      await expect(client.upload(input)).rejects.toMatchObject({ status: 502, code: "invalid_receipt" });
      expect(calls).toEqual([...throughSave, "GET ticket"]);
    },
  );

  it("rejects a different file on replacement", async () => {
    const { client, calls } = scenario(start, ok, ok, saved);
    await expect(client.upload({ ...input, replace: { id: "fil_ffffffffffffffff", versionId } })).rejects.toMatchObject({
      status: 502,
      code: "invalid_receipt",
    });
    expect(calls).toEqual(throughSave);
  });

  it("honors an explicit block and never replays the upload", async () => {
    const { client, calls } = scenario(start, ok, ok, () => Response.json({ ...file, scan: "blocked" }));
    await expect(client.upload(input)).rejects.toMatchObject({ status: 451, code: "blocked" });
    expect(calls).toEqual(throughSave);
  });

  it("rejects a different version after recovery", async () => {
    const { client, calls } = scenario(start, ok, ok, disconnect, status, () =>
      Response.json({ ...file, versionId: "ver_cccccccccccccccc" }),
    );
    await expect(client.upload(input)).rejects.toMatchObject({ status: 502, code: "invalid_receipt" });
    expect(calls).toEqual([...throughSave, "GET ticket", "POST ticket/complete"]);
  });

  it.each([404, 409])("surfaces an access or version change (%i) after commit", async (statusCode) => {
    const { client, calls } = scenario(start, ok, ok, disconnect, status, () =>
      Response.json({ error: statusCode === 404 ? "not_found" : "conflict" }, { status: statusCode }),
    );
    await expect(client.upload(input)).rejects.toMatchObject({ status: statusCode });
    expect(calls).toEqual([...throughSave, "GET ticket", "POST ticket/complete"]);
  });

  it("does not loop or delete the completed ticket on a second lost response", async () => {
    const { client, calls } = scenario(start, ok, ok, disconnect, status, disconnect);
    await expect(client.upload(input)).rejects.toBe(lost);
    expect(calls).toEqual([...throughSave, "GET ticket", "POST ticket/complete"]);
  });

  it("leaves an explicit inspection hold to the owner", async () => {
    const { client, calls } = scenario(start, ok, ok, () => Response.json({ error: "inspection_held" }, { status: 503 }));
    await expect(client.upload(input)).rejects.toMatchObject({ status: 503, code: "inspection_held" });
    expect(calls).toEqual(throughSave);
  });

  it("respects an abort at completion without probing the receipt", async () => {
    const controller = new AbortController();
    const { client, calls } = scenario(start, ok, ok, () => {
      controller.abort();
      throw controller.signal.reason;
    });
    await expect(client.upload({ ...input, signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toEqual(throughSave);
  });

  it("withdraws only an incomplete ticket on interruption before completion", async () => {
    const { client, calls } = scenario(start, ok, disconnect, ok);
    await expect(client.upload(input)).rejects.toBe(lost);
    expect(calls).toEqual([...throughSave.slice(0, 3), "DELETE ticket"]);
  });

  it.each([{ token: "" }, { token: "wrong" }, { token: [ticket.token] }, { uploadId: [uploadId] }, { partBytes: 0 }, { parts: 1 }])(
    "never falls back to the app credential on a malformed ticket %#",
    async (change) => {
      const { client, calls } = scenario(() => Response.json({ ...ticket, ...change }));
      await expect(client.upload(input)).rejects.toMatchObject(new FilesError(502, "invalid_ticket"));
      expect(calls).toEqual(["POST /v1/uploads"]);
    },
  );
});
