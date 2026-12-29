import { describe, it, expect } from "vitest";
import { memoryLimiter } from "@admetos/sdk/ratelimit";
import type { DesktopRequest } from "@admetos/contracts";
import { launcherName, portableDeviceName, privateDeviceName } from "@admetos/sdk/files";
import { command } from "../src/commands.js";
import { desktopLookup, manageDesktop } from "../src/desktop-store.js";
import { desktopNames, readDesktop } from "../src/desktop.js";
import { desktopProperties, type DesktopEntry } from "../src/desktop-properties.js";
import { createFolder, limitedFolder, moveFolder, sweep, trash, restore, writeFile } from "../src/drive.js";
import type { Person } from "../src/guest.js";
import { world, text, person, ORG, ADA, BOB } from "./harness.js";

const setup = (token = "a") => ({ id: "mnt_" + token.repeat(24), digest: token.repeat(43), ticket: "q".repeat(16) + "." + "z".repeat(32) });
const actor = { workspace: ORG, person: ADA };
const p = { ...person(ADA, "owner"), filesSession: "s".repeat(43) } as Person;
const policy = { op: "policy", actor, revision: 0, enabled: true } as const;
const request = (segments: string[] = [], method: DesktopRequest["method"] = "GET"): DesktopRequest => ({
  ...setup(),
  method,
  depth: 1,
  segments,
});
async function create() {
  const w = world(),
    d = w.drive;
  const root = await createFolder(d, p, { name: "Desktop", parentId: null });
  const child = await createFolder(d, p, { name: "Nested", parentId: root.id });
  const file = await writeFile(d, p, { name: "Entry.md", bytes: text("# Landscape"), folderId: child.id });
  const connect = (id = "a", folder = root.id) =>
    manageDesktop(d, p, { op: "connect", actor, root: folder, label: "West office", hours: 1, confirmed: true }, setup(id));
  const open = () => readDesktop(d, p, request([child.name, file.name]));
  return { ...w, d, root, child, file, connect, open };
}
describe("A read-only computer connection for one folder", () => {
  it("requires policy and checks current capabilities, workspace, identity, membership, device and expiry", async () => {
    const { d, clock, connect, open, raw, audit } = await create();
    await expect(connect()).rejects.toMatchObject({ code: "forbidden" });
    await manageDesktop(d, p, policy);
    expect((await connect()).connections).toHaveLength(1);
    const key = setup();
    const lookup = (digest = key.digest) => desktopLookup(d, memoryLimiter({ now: d.now }), { ...key, digest }, "f".repeat(43));
    await expect(lookup()).resolves.toBe(key.ticket);
    await expect(lookup("k".repeat(43))).rejects.toThrow();
    const summary = JSON.stringify([audit(), await manageDesktop(d, p, { op: "status" })]);
    for (const v of [key.digest, key.ticket, p.filesSession!]) expect(summary).not.toContain(v);
    for (const extra of [
      { filesSession: undefined },
      { filesSession: "z".repeat(43) },
      { userId: BOB },
      { orgId: "org_other" },
      { scopes: [] },
      { guest: true },
    ]) {
      await expect(readDesktop(d, { ...p, ...extra } as Person, request([], "PROPFIND"))).rejects.toThrow();
    }
    expect(await (await open()).text()).toEqual("# Landscape");
    for (const t of ["b", "c", "d", "e", "f"]) await connect(t);
    await expect(connect("g")).rejects.toMatchObject({ code: "conflict" });
    clock.t += 3600000;
    await expect(lookup()).rejects.toThrow();
    await expect(open()).rejects.toThrow();
    expect((await manageDesktop(d, p, { op: "status" })).connections).toHaveLength(0);
    await sweep(d);
    expect(raw.prepare("SELECT id FROM files_desktop").all()).toHaveLength(0);
  });
  it("does not return private names, launchers, blocked content, unsafe names or limited subtrees", async () => {
    const { d, connect, root, child, open } = await create();
    await manageDesktop(d, p, policy);
    const special = await limitedFolder(d, p, root.id, "Restricted");
    await expect(connect("b", special.id)).rejects.toThrow();
    for (const name of ["id_rsa", ".env", "Install.lnk", "CON", "Safe.md"])
      await writeFile(d, p, { name, bytes: text(name), folderId: root.id });
    await connect();
    const list = async () => (await readDesktop(d, p, request([], "PROPFIND"))).text();
    const xml = await list();
    expect(xml).toContain("Safe.md");
    expect(xml).toContain(child.name);
    expect(xml).not.toMatch(/Restricted|id_rsa|\.env|Install\.lnk|>CON</);
    await command(d, p, { op: "createRule", name: "No external", actions: ["external"], mode: "block" });
    await expect(open()).rejects.toThrow();
    await expect(list()).rejects.toThrow();
    await expect(connect("b")).rejects.toThrow();
  });
  it("preserves a revoke across policy changes and a trash/restore cycle", async () => {
    const { d, connect, open, root } = await create();
    await manageDesktop(d, p, policy);
    await connect();
    const devices = (offline: "all" | "approved", revision: number) =>
      command(d, p, { op: "devicePolicy", actor, revision, offline, exports: "all", transfers: false });
    await devices("approved", 0);
    await expect(connect("b")).rejects.toThrow();
    await devices("all", 1);
    await expect(open()).rejects.toThrow();
    await connect();
    await trash(d, p, root.id);
    await restore(d, p, root.id);
    await expect(open()).rejects.toThrow();
  });
  for (const change of ["move", "disconnect", "replace", "restrict"] as const)
    it("rechecks at byte delivery after a concurrent " + change, async () => {
      const { d, connect, open, child, file } = await create();
      await manageDesktop(d, p, policy);
      await connect();
      const old = d.blobs.get;
      let changed = false;
      d.blobs.get = async (...args) => {
        const found = await old(...args);
        if (!changed) {
          changed = true;
          if (change === "move") await moveFolder(d, p, child.id, null);
          else if (change === "disconnect") await manageDesktop(d, p, { op: "disconnect", actor, id: setup().id });
          else if (change === "replace")
            await writeFile(d, p, { name: file.name, bytes: text("Revision two"), replaceFileId: file.id, folderId: child.id });
          else await command(d, p, { op: "createRule", name: "No copies", actions: ["copy"], mode: "block" });
        }
        return found;
      };
      await expect(open()).rejects.toMatchObject({ code: "not_found" });
      expect(changed).toBe(true);
    });
  it("keeps aliases portable, deterministic and distinct even when names collide with suffixes", async () => {
    const row: DesktopEntry = { name: "", id: "", created: 1, modified: 2, bytes: 19, version: "v1", type: "text/plain" };
    const names = ["Böl.txt", "Bo\u0308l.txt", "Böl (00000000).txt", "山".repeat(82) + ".txt", "山".repeat(82) + ".TXT"];
    const records = names.map((name, i) => ({ ...row, name, id: "f" + String(i).padStart(8, "0") }));
    const aliases = desktopNames(records);
    expect(new Set(aliases.map((r) => r.name.toLowerCase())).size).toEqual(names.length);
    expect(aliases.every((entry) => portableDeviceName(entry.name))).toBe(true);
    expect(aliases.map((r) => r.name)).toEqual(desktopNames(records).map((r) => r.name));
    expect(aliases[2]!.name).toBe(names[2]);
    for (const bad of ["/", "NUL.txt", "aux", "bad ", "folder.", "line\n", "line\u202e", "COM².txt", "..", "x\\y", "C:file"])
      expect(portableDeviceName(bad)).toBe(false);
    expect(launcherName("start.SCF")).toBe(true);
    expect(privateDeviceName("AUTH.KEY")).toBe(true);
    const opts = '<d:propfind xmlns:d="DAV:"><d:propname/></d:propfind>';
    const xml = await desktopProperties(setup().id, [], { ...row, name: "R&D", bytes: null }, aliases, opts).text();
    expect(xml).toContain("<d:displayname/>");
    expect(xml).not.toContain("R&D");
    for (const bad of ["<!DOCTYPE doc>" + opts, "<a/>", opts.replace("DAV:", "other"), opts.repeat(2)])
      expect(() => desktopProperties(setup().id, [], row, [], bad)).toThrow();
  });
});
