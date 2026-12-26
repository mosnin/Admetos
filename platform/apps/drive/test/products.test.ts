import { describe, expect, it } from "vitest";
import { filesClient, filesUrl } from "@admetos/sdk/files";
import { ADA, BOB, ORG, http, world } from "./harness.js";

async function fixture() {
  const w = world();
  const h = await http(w);
  const client = (token: string) =>
    filesClient({
      apiOrigin: "https://drive.test",
      accessToken: async () => token,
      fetch: (async (path: string, init: RequestInit) => h.app.request(path, init)) as typeof fetch,
    });
  const robin = client(await h.personToken(ADA));
  const limited = client(await h.personToken(ADA, "member", ORG, "drive:read"));
  const member = client(await h.personToken(BOB, "member"));
  const papers = client(await h.appToken("papers"));
  const ledger = client(await h.appToken("ledger"));
  const caller = { orgId: ORG, userId: ADA, role: "admin" as const, personal: false };
  return { w, h, robin, member, papers, ledger, limited, caller };
}
describe("Files for linked products", () => {
  it("round trips attachments under the app grant, including folders and search", async () => {
    const { w, robin, papers, ledger, caller } = await fixture();
    const folder = await papers.createFolder({ name: "Receipts" });
    expect(folder.space).toEqual({ kind: "app", appId: "papers" });
    const sent: number[] = [];
    const a = await papers.upload({ name: "receipt.txt", data: new Blob(["sunflowers"]), folder: folder.urn, onProgress: (n) => sent.push(n) });
    expect(sent).toEqual([10]);
    expect((await papers.list()).folders[0]?.id).toBe(folder.id);
    expect((await papers.list({ folder: folder.id })).files[0]?.id).toBe(a.id);
    expect((await papers.search("sunflowers")).files[0]?.id).toBe(a.id);
    expect(await (await papers.read(a)).text()).toBe("sunflowers");
    expect((await ledger.list()).folders).toEqual([]);
    await expect(ledger.list({ folder: folder.id })).rejects.toMatchObject({ status: 404 });
    await expect(ledger.read(a.id)).rejects.toMatchObject({ status: 404 });
    await expect(ledger.usage()).rejects.toMatchObject({ status: 403 });
    expect((await robin.list()).files).toEqual([]);
    const fromApps = await w.service.library(caller, { view: "apps" });
    expect(fromApps.ok && fromApps.value.folders[0]?.id).toBe(folder.id);
    expect(filesUrl(a.urn)).toBe("https://app.admetos.org/files?item=" + encodeURIComponent(a.urn));
    expect(filesUrl(folder.id)).toBe("https://app.admetos.org/files?folder=" + folder.id);
  });

  it("checks the person's actual rights, pins reads and protects edits", async () => {
    const { robin, member, limited, ledger } = await fixture();
    const folder = await robin.createFolder({ name: "Personal", space: "private" });
    const file = await robin.upload({ name: "sample.txt", folder: folder.id, data: new Blob(["before"]) });
    expect((await limited.list({ space: "private" })).folders).toHaveLength(1);
    await expect(limited.upload({ name: "sample.txt", data: new Blob(["change"]), replace: file })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    });
    await expect(member.read(file.urn)).rejects.toMatchObject({ status: 404 });
    await expect(ledger.read(file)).rejects.toMatchObject({ status: 404 });
    expect((await member.search("before")).files).toHaveLength(0);
    expect((await robin.search("before")).files[0]!.id).toBe(file.id);
    const updated = await robin.upload({ name: "sample.txt", data: new Blob(["after"]), replace: file });
    expect(updated.version).toBe(2);
    await expect(robin.upload({ name: "sample.txt", data: new Blob(["conflict"]), replace: file })).rejects.toMatchObject({ status: 409 });
    expect(await (await robin.read(file)).text()).toBe("before");
    expect(await (await robin.read(file.id)).text()).toBe("after");
    const r = await robin.read(file, { range: "bytes=1-3" });
    expect(r.status).toBe(206);
    expect(await r.text()).toBe("efo");
    expect((await robin.metadata(file.urn)).versions).toHaveLength(2);
    expect((await robin.usage()).bytes).toBe(11);
  });

  it("gives an attachment app just the version explicitly selected, without a second storage charge", async () => {
    const { robin, w, papers, ledger, caller } = await fixture();
    const original = await robin.upload({ name: "draft.md", data: new Blob(["sample"]), space: { kind: "private", userId: ADA } });
    const copy = await w.service.attach(caller, original.id, original.versionId, "papers");
    if (!copy.ok) throw new Error(copy.code);
    expect(copy.value.space).toEqual({ kind: "app", appId: "papers" });
    expect(copy.value.id).not.toBe(original.id);
    expect((await robin.usage()).bytes).toBe(6);
    expect(await (await papers.read(copy.value.id)).text()).toBe("sample");
    await expect(ledger.read(copy.value.id)).rejects.toMatchObject({ status: 404 });
    await expect(papers.read(original.id)).rejects.toMatchObject({ status: 404 });
    await robin.upload({ name: "draft.md", data: new Blob(["revised"]), replace: original });
    expect(await (await papers.read(copy.value.id)).text()).toBe("sample");
    expect(await w.service.attach(caller, original.id, original.versionId, "ledger")).toMatchObject({ ok: false, code: "conflict" });
    expect(await w.service.attach({ ...caller, userId: BOB }, original.id, original.versionId, "papers")).toMatchObject({
      ok: false,
      code: "not_found",
    });
    expect((await ledger.list()).files).toEqual([]);
  });
});
