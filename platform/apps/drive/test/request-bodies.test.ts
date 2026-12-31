import { DRIVE_PART_BYTES } from "@admetos/contracts";
import { describe, expect, it } from "vitest";
import { streamed } from "../../../e2e/files/streamed-body.js";
import { ADA, http, text, world } from "./harness.js";

describe("request byte ceilings", () => {
  it("does not reserve storage for oversized JSON even when the character count fits", async () => {
    const w = world();
    const h = await http(w);
    const headers = { authorization: "Bearer " + (await h.personToken(ADA)) };
    const input = streamed([text('{"name":"'), text("é".repeat(32768)), text('","bytes":10}')], headers);
    const result = await h.req("/v1/uploads", input.init);
    expect(result.status).toBe(413);
    expect(await result.json()).toMatchObject({ error: "too_large" });
    expect(input.reads()).toBe(2);
    expect(input.cancel).toHaveBeenCalledOnce();
    expect(w.raw.prepare("SELECT count(*) n FROM upload").get()).toMatchObject({ n: 0 });
    expect(w.blobs.objects.size).toBe(0);
  });

  it("keeps an acknowledged part on overflow, accepts a valid retry and enforces optional-body limits", async () => {
    const w = world();
    const h = await http(w);
    const headers = { authorization: "Bearer " + (await h.personToken(ADA)) };
    const start = await h.req("/v1/uploads", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "a.txt", bytes: 4, mediaType: "text/plain" }),
    });
    const t = (await start.json()) as { uploadId: string; token: string };
    expect(start.status).toBe(201);
    const path = "/v1/uploads/" + t.uploadId;
    const upload = { authorization: "Bearer " + t.token };
    const put = (chunks: Uint8Array[]) => h.req(path + "/parts/1", streamed(chunks, upload, "PUT").init);
    expect((await put([text("once")])).status).toBe(200);
    const before = w.raw.prepare("SELECT parts_revision,object_key FROM upload").get();
    const tooBig = streamed([new Uint8Array(DRIVE_PART_BYTES), text("x"), text("tail")], upload, "PUT");
    const rejected = await h.req(path + "/parts/1", tooBig.init);
    expect(rejected.status).toBe(413);
    expect(rejected.headers.get("access-control-allow-origin")).toBe("*");
    expect(tooBig.cancel).toHaveBeenCalledOnce();
    expect(tooBig.reads()).toBe(2);
    expect(w.raw.prepare("SELECT parts_revision,object_key FROM upload").get()).toEqual(before);
    expect(w.usageRow()).toMatchObject({ used_bytes: 0, reserved_bytes: 4 });
    expect((await h.req(path, { headers: upload })).status).toBe(200);
    expect((await put([text("ne"), text("xt")])).status).toBe(200);
    const complete = await h.req(path + "/complete", { headers: upload, method: "POST" });
    const file = (await complete.json()) as { id: string };
    expect(complete.status).toBe(200);
    const resource = "/v1/files/" + file.id;
    expect(await (await h.req(resource + "/content", { headers })).text()).toBe("next");
    expect(w.usageRow()).toMatchObject({ used_bytes: 4, reserved_bytes: 0 });
    expect((await h.req(resource + "/url", { method: "POST", headers })).status).toBe(200);
    expect((await h.req(resource + "/url", { method: "POST", headers, body: "{" })).status).toBe(400);
    const tooMuch = streamed([new Uint8Array(65537), text("unread")], headers);
    expect((await h.req(resource + "/url", tooMuch.init)).status).toBe(413);
    expect(tooMuch.cancel).toHaveBeenCalledOnce();
  });

  it("applies the same cap and response privacy to a file request", async () => {
    const w = world();
    const h = await http(w);
    const input = streamed(
      [new Uint8Array(DRIVE_PART_BYTES + 1), text("tail")],
      { authorization: "Bearer dut_" + "t".repeat(40) },
      "PUT",
    );
    const result = await h.req("/r/dfr_" + "a".repeat(40) + "/uploads/upl_sample/parts/1", input.init);
    expect(result.status).toBe(413);
    expect(result.headers.get("referrer-policy")).toBe("no-referrer");
    expect(result.headers.get("cache-control")).toBe("no-store");
    expect(input.cancel).toHaveBeenCalledOnce();
    expect(w.blobs.objects.size).toBe(0);
  });

  it("rejects an unbounded MCP message before dispatching any tool", async () => {
    const h = await http(world());
    const headers = { authorization: "Bearer " + (await h.personToken(ADA)) };
    const input = streamed([text("["), new Uint8Array(1_500_000), text("]")], headers);
    const result = await h.req("/mcp", input.init);
    expect(result.status).toBe(413);
    expect(input.cancel).toHaveBeenCalledOnce();
  });
});
