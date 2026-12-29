import { describe, it, expect, vi } from "vitest";
import { ZipWriter, Uint8ArrayWriter, TextReader } from "@zip.js/zip.js/index-native.js";
import type { AdmetosClient } from "../src/client/port";
import { fingerprint, readExport, pathIssue, type InputSet } from "../src/pages/files/import-reader";
import { reviewExport, exclusion } from "../src/pages/files/import-plan";
import { summary, transferExport, startRun, recheckReport } from "../src/pages/files/import-run";

const actor = { person: "usr_ada", workspace: "org_studio" };
const opts = { includeOthers: false, skipKnown: false, links: true };
const noop = () => {},
  signal = new AbortController().signal;
const entry = (path: string, content: string) => ({
  path,
  folder: false,
  bytes: new TextEncoder().encode(content).length,
  open: async () => new File([content], path.split("/").pop()!),
});
const set = (entries: InputSet["entries"]) => ({ entries, close: async () => {}, outside: 0 });
const client = {
  driveUsage: async () => ({ maxFileBytes: 10_000_000, bytes: 0, reservedBytes: 0, quota: 100_000_000 }),
  files: async (a: { op: string; items: unknown[] }) => a.items.map(() => (a.op === "verifyImport" ? "verified" : false)),
} as unknown as AdmetosClient;
const review = (source: InputSet, manifest?: File) => reviewExport(client, source, actor, "ada@example.test", signal, noop, manifest);
describe("Import review", () => {
  it("offers a safe split level inside an oversized export",()=>{
    expect(pathIssue(Array(32).fill("n").join("/"))).toContain("1 level deeper");
    expect(pathIssue(Array(32).fill("n").join("/"),true)).toContain("2 levels deeper");
    expect(pathIssue(Array(30).fill("n").join("/"),true)).toBe("");
  });
  it("checks each path and measures the actual uncompressed bytes", async () => {
    for (const path of [
      "/root",
      "C:/home.txt",
      "a//b",
      "..",
      "a/../q",
      "a\\part",
      "a/\u202eexe",
      "folder/foo ",
      ".DS_Store",
      "a/".repeat(32) + "hello",
    ])
      expect(pathIssue(path)).toBeTruthy();
    expect(pathIssue("Records/川.md")).toBe("");
    const data = await fingerprint(new Blob(["abc"]), signal);
    expect(data).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
    const bad = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
    await bad.add("Takeout/Drive/../x", new TextReader("gone"), { level: 0 });
    await expect(readExport([new File([await bad.close()], "Bad.zip")], "archive", signal)).rejects.toThrow(/Unsafe/);
    await zip.add("Takeout/Drive/old", new TextReader("target"), { level: 0, unixMode: 0o120777 });
    await zip.add("Takeout/Photos/keep.jpg", new TextReader("other"), { level: 0 });
    await zip.add("Takeout/Drive/empty.txt", new TextReader(""), { level: 0 });
    const source = await readExport([new File([await zip.close()], "Export.zip")], "archive", signal);
    try {
      expect(source.outside).toBe(1);
      expect(source.entries.filter((e) => e.issue)).toHaveLength(1);
      const plan = await review(source);
      expect(summary(plan, opts).files.map((f) => f.path)).toEqual(["empty.txt"]);
    } finally {
      await source.close();
    }
  });
  it("handles an extracted folder and custom metadata without transferring another product’s files or audience", async () => {
    const files = ["Drive/A/paper.docx", "Drive/link.gshortcut", "Mail/private.mbox"].map((path) =>
      Object.defineProperty(new File(["x"], path.split("/").pop()!), "webkitRelativePath", { value: "Takeout/" + path }),
    );
    const input = await readExport(files, "folder", signal);
    const manifest = new File(
      [
        JSON.stringify({
          files: [
            { path: "A/paper.docx", owners: [{ emailAddress: "outside@example.test" }], id: "item" },
            { path: "link.gshortcut", shortcutDetails: { targetId: "item" } },
          ],
        }),
      ],
      "index.json",
    );
    const plan = await review(input, manifest);
    expect(plan.source.outside).toBe(1);
    expect(plan.ignoredAccounts).toBe(1);
    expect(summary(plan, opts).selected).toHaveLength(0);
    expect(summary(plan, { ...opts, includeOthers: true }).shortcuts[0]?.target?.path).toBe("A/paper.docx");
    await expect(review(input, new File(['{"files":[{"path":"Missing"}]}'], "index.json"))).rejects.toThrow();
  });
  it("refuses ambiguous metadata, marks identical paths and preserves different contents", async () => {
    const source = set([
      entry("A.txt", "1"),
      entry("A.txt", "1"),
      entry("a.txt", "2"),
      entry("A.txt.metadata.json", "{}"),
      entry("B.json", '{"id":"project"}'),
    ]);
    const plan = await review(source);
    expect(exclusion(plan.rows[3]!, opts)).toMatch(/Ambiguous/);
    expect(summary(plan, opts).files.map((f) => f.path)).toEqual(["A.txt", "a (2).txt", "B.json"]);
    await expect(review(set([entry("Dir/a", "1"), entry("dir/b", "2")]))).rejects.toThrow(/capitalization/);
  });
  it("checks source contents again at send time, and aborts retries into a shared destination", async () => {
    const a = entry("Data.txt", "left");
    const plan = await review(set([a]));
    a.open = async () => new File(["edit"], "Data.txt");
    const job = startRun("Import", false, opts);
    const start = vi.fn();
    const edited = {
      ...client,
      driveNewFolder: async () => ({ id: "fld_123456789012345678901234" }),
      driveStartUpload: start,
    } as unknown as AdmetosClient;
    await transferExport(edited, plan, job, signal, noop);
    expect(start).not.toHaveBeenCalled();
    expect(plan.rows[0]?.reason).toMatch(/changed/);
    const changed = { ...edited, files: async () => ["shared"] } as unknown as AdmetosClient;
    await expect(transferExport(changed, plan, job, signal, noop)).rejects.toThrow(/destination changed/);
    expect(start).not.toHaveBeenCalled();
  });
  it("refuses report replay after an account switch or in the absence of valid saved entries", async () => {
    const receipt = { actor, schema: "admetos.files.import.v1", folders: [], rows: [] };
    const report = new File([JSON.stringify(receipt)], "report.json");
    await expect(recheckReport(client, report, { ...actor, person: "other" }, signal, noop)).rejects.toThrow(/account/);
    await expect(recheckReport(client, report, actor, signal, noop)).rejects.toThrow(/no saved/);
  });
});
