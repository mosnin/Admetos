import { afterEach, describe, expect, it, vi } from "vitest";
import { filesClient, filesUrl, pickFile } from "../src/files.js";

const origin = "https://app.admetos.org";
const input = { app: "pages", workspace: "org_a" };
const id = "fil_aaaaaaaaaaaaaaaa";
const file = { id, urn: "urn:admetos:drive:file:" + id, versionId: "ver_bbbbbbbbbbbbbbbb", mediaType: "text/plain", bytes: 42, name: "Notes.txt" };

function windowFixture() {
  const popup = {
    closed: false,
    close() {
      this.closed = true;
    },
  };
  let link = "";
  const target = new EventTarget();
  vi.stubGlobal(
    "window",
    Object.assign(target, {
      location: new URL("https://pages.example.test/work"),
      open: (href: string) => {
        link = href;
        return popup;
      },
    }),
  );
  return {
    popup,
    url: () => new URL(link),
    post: (over: Record<string, unknown> = {}, from: unknown = popup, sourceOrigin = origin) => {
      const request = new URL(link).searchParams.get("request");
      target.dispatchEvent(
        Object.assign(new Event("message"), {
          source: from,
          origin: sourceOrigin,
          data: { type: "admetos.files.selection", mode: "reference", ...input, request, file, ...over },
        }),
      );
    },
  };
}
afterEach(() => vi.unstubAllGlobals());
describe("Files picker SDK", () => {
  it("accepts only the picker window and exact origin, request, workspace and app", async () => {
    const h = windowFixture();
    const promise = pickFile(input);
    expect(h.url().pathname).toBe("/files");
    expect(h.url().searchParams.get("origin")).toBe("https://pages.example.test");
    h.post({ file: null }, {});
    h.post({ file: null }, h.popup, origin + ".example.test");
    h.post({ file: null, app: "wrong" });
    h.post({ file: null, workspace: "org_b" });
    h.post({ file: null, mode: "copy" });
    h.post({ file: null, request: "old" });
    h.post({ file: { ...file, id: "broken" } });
    expect(h.popup.closed).toBe(false);
    h.post();
    expect(await promise).toEqual(file);
    expect(h.popup.closed).toBe(true);
  });
  it("handles cancellation and abort, and never trusts redirects or invalid ids", async () => {
    const h = windowFixture();
    const cancel = pickFile(input);
    h.post({ file: null });
    expect(await cancel).toBeNull();
    const again = windowFixture();
    const stop = new AbortController();
    const pending = pickFile({ ...input, signal: stop.signal });
    stop.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(again.popup.closed).toBe(true);
    await expect(pickFile({ ...input, webOrigin: "https://example.org/other" })).rejects.toThrow();
    expect(() => filesUrl("urn:admetos:other:file:" + id)).toThrow();
    expect(() => filesClient({ apiOrigin: "http://example.test", accessToken: async () => "mock" })).toThrow();
  });
});
