import { describe, expect, it } from "vitest";
import { canApplyFileChanges, filesClient, startFileChanges } from "../src/files.js";

const scope = { workspace: "org_example", app: "pdf-viewer" };
const grant = "fga_" + "a".repeat(32);
const permission = { id: grant, action: "read", expiresAt: "2031-06-01T12:00:00Z" };
const event = { id: "13", grant, kind: "changed" };
const change = { ...scope, changes: [event], cursor: "13", more: false };
const point = { ...startFileChanges(scope), cursor: "12", generation: 2 };
const file = {
  id: "fil_" + "z".repeat(24),
  versionId: "ver_" + "b".repeat(24),
  workspace: scope.workspace,
  name: "My notes.pdf",
  mediaType: "application/pdf",
  bytes: 158,
  grant: permission,
  urn: "urn:admetos:drive:file:fil_" + "z".repeat(24),
};
const selected = { app: scope.app, grant: permission, file };

function fixture(feed: unknown, detail: unknown = selected, status = 200) {
  const paths: string[] = [];
  const client = filesClient({
    apiOrigin: "https://files.example.test",
    accessToken: async () => "product",
    fetch: (async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      paths.push(path);
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer product");
      expect(init.redirect).toBe("error");
      return path.endsWith("/selections") ? Response.json(feed) : Response.json(detail, { status });
    }) as typeof fetch,
  });
  return { client, paths };
}
describe("Installed app change pages", () => {
  it("rejects regression, tampered scope, duplicate event numbers or an unbounded loop without resolving metadata", async () => {
    for (const feed of [
      { ...change, cursor: "11" },
      { ...change, cursor: "9999999999999999" },
      { ...change, app: "chat" },
      { ...change, workspace: "org_other" },
      { ...change, cursor: "12", changes: [], more: true },
      { ...change, cursor: "12" },
      { ...change, changes: [event, event] },
      { ...change, cursor: "14", changes: [{ ...event, id: "14" }, event] },
      { ...change, changes: [{ ...event, grant: "unrecognized" }] },
    ]) {
      const { client, paths } = fixture(feed);
      await expect(client.refreshSelections(point, [grant])).rejects.toThrow();
      expect(paths).toEqual(["/v1/selections"]);
    }
    expect(() => startFileChanges({ ...scope, app: "Not an app" })).toThrow();
  });
  it("does not advance when current identity, grant or version is uncertain", async () => {
    for (const bad of [
      { ...selected, app: "other" },
      { ...selected, file: { ...file, workspace: "org_elsewhere" } },
      { ...selected, file: { ...file, versionId: "?" } },
      { ...selected, file: { ...file, grant: { ...permission, id: "some-other-grant" } } },
      { ...selected, grant: { ...permission, expiresAt: "unknown" } },
    ])
      await expect(fixture(change, bad).client.refreshSelections(point)).rejects.toMatchObject({ code: "invalid_selection" });
    for (const status of [401, 403, 404, 429, 503]) {
      await expect(fixture(change, { error: "unavailable" }, status).client.refreshSelections(point)).rejects.toMatchObject({ status });
    }
  });
  it("checks a restored grant again and returns no filename or body in durable updates", async () => {
    const { client, paths } = fixture({ ...change, changes: [{ ...event, kind: "removed" }] });
    const page = await client.refreshSelections(point, [grant, grant]);
    expect(paths).toHaveLength(2);
    expect(page.updates).toEqual([{ kind: "current", grant, versionId: file.versionId, expiresAt: permission.expiresAt }]);
    expect(canApplyFileChanges(point, page)).toBe(true);
    expect(canApplyFileChanges(point, { ...page, next: { ...page.next, generation: 42 } })).toBe(false);
    const missing = fixture(change, { error: "not_found" }, 404);
    expect((await missing.client.refreshSelections(point)).updates).toEqual([{ kind: "removed", grant }]);
  });
});
