import { describe, expect, it, vi } from "vitest";
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js/index-native.js";
import type { DriveFolderView, DriveItem } from "../src/client/types";
import { fakeClient } from "../src/client/fake";
import { droppedFiles } from "../src/lib/file-drop";
import { listingAt } from "../src/pages/drive";
import { fileLink, format, isValidName, sortItems, offlineDownloadOnly, offlineMedia, MiB } from "../src/pages/files/formats";
import { driveKey } from "../src/pages/files/actions";
import { planUnpack, unpack } from "../src/pages/files/unpack";
import { openArchive, safePath, type Archive } from "../src/pages/files/archive";
import { joinPages, readPages } from "../src/pages/files/paging";
import { pickerIntent, planSelection } from "../src/pages/files/picker";
import { columnLabel, delimitedText, readDelimited, rowLimit, cellPosition, findCells, sortedRows } from "../src/pages/files/table";

import { parseSearch, searchText } from "../src/lib/files-search";
import { markdownEdit } from "../src/pages/files/markdown";

function file(name: string, id = "fil_abcde1234"): DriveItem {
  return {
    name,
    id,
    kind: "other",
    urn: ("urn:admetos:drive:file:" + id) as DriveItem["urn"],
    app: "drive",
    sizeBytes: 12,
    updatedAt: "2026-01-01T00:00:00Z",
    by: { kind: "user", name: "Ada" },
  };
}
const folder = { ...file("Folder", "fld_12345678"), kind: "folder" as const, sizeBytes: null };

describe("Files links, types and ordering", () => {
  it.each([
    ["BUDGET.XLSX", "application/zip", "office"],
    ["Deck.ODP", undefined, "office"],
    ["Notes.docx", undefined, "office"],
    ["file", "text/tab-separated-values", "table"],
    ["Table.tsv", undefined, "table"],
    ["book.xls", undefined, "download"],
    ["Workshop.PDF", "application/octet-stream", "pdf"],
    ["README.md", "text/plain", "markdown"],
    ["Design.svg", "image/svg+xml", "code"],
    ["index.html", "text/html", "code"],
    ["main.rs", undefined, "code"],
    ["Makefile", undefined, "code"],
    ["Track", "audio/flac", "audio"],
    ["Capture", "video/webm", "video"],
    ["image.AVIF", undefined, "image"],
    ["stuff.zip", undefined, "zip"],
    ["backup.tar.gz", undefined, "zip"],
    ["backup.tar", undefined, "zip"],
    ["backup.TGZ", "application/gzip", "zip"],
    ["sample.json.gz", "application/gzip", "zip"],
    ["backup.tar.xz", undefined, "zip"],
    ["special.bin", "application/octet-stream", "download"],
  ])("chooses a safe reader for %s", (name, mediaType, expectation) => {
    expect(format({ ...file(name!), mediaType }).reader).toBe(expectation);
  });
  it("describes download-only copies consistently before offline preparation", () => {
    for (const name of ["report.tsv", "report.txt", "excerpt.ts", "notes.md", "archive.zip", "logs.tar.gz"])
      expect(offlineDownloadOnly({ ...file(name), sizeBytes: 32 * MiB })).toBe(false);
    for (const name of ["book.epub", "report.docx", "archive.7z", "logs.txz", "raw.rar", "file.bin"])
      expect(offlineDownloadOnly({ ...file(name), sizeBytes: 25 * MiB })).toBe(true);
    expect(offlineDownloadOnly({ ...file("demo.jpg"), mediaType: "image/jpeg" })).toBe(false);
    expect(offlineDownloadOnly({ ...file("demo.jpg"), mediaType: "application/octet-stream" })).toBe(true);
    expect(offlineDownloadOnly({ ...file("design.svg"), mediaType: "image/svg+xml" })).toBe(false);
    expect(offlineMedia("image/svg+xml")).toBeUndefined();
    expect(offlineMedia("text/html")).toBeUndefined();
  });
  it("keeps selection links stable through renames and distinct between folders and files", () => {
    const item = file("🗒 & ?.pdf");
    const url = new URL(fileLink(item), "https://app.example");
    expect(url.pathname).toBe("/files");
    expect([...url.searchParams]).toEqual([["item", item.urn]]);
    expect(fileLink({ ...item, name: "Renamed" })).toBe(fileLink(item));
    expect(fileLink(folder)).toBe("/files?folder=" + folder.id);
  });
  it("sorts naturally, keeps folders first and preserves the server ordering for Default", () => {
    const entries = [file("Notes 10"), file("Notes 2"), folder];
    expect(sortItems(entries, "name", true).map((d) => d.name)).toEqual(["Folder", "Notes 2", "Notes 10"]);
    expect(sortItems(entries, "name", false).map((d) => d.name)).toEqual(["Folder", "Notes 10", "Notes 2"]);
    expect(sortItems(entries, "default", false)).toBe(entries);
    expect(entries[0]?.name).toBe("Notes 10");
  });
  it("does not put app trash and active attachments into the same cache", () => {
    const read = (s: string) => listingAt(new URLSearchParams(s), true);
    const appTrash = read("view=trash&space=apps");
    expect(appTrash).toMatchObject({ view: "trash", at: { view: "apps", trash: true } });
    expect(driveKey(appTrash.at)).not.toBe(driveKey(read("view=apps").at));
    expect(read("q=Doc&view=trash&space=apps").at).toEqual({ view: "search", query: "Doc" });
  });
  it("retains all loaded pages after a refresh and removes duplicates across pages", async () => {
    const client = fakeClient("new");
    const one = file("First", "fil_1");
    const two = file("Second", "fil_2");
    const a: DriveFolderView = { folder: null, path: [], items: [one], cursor: "next" };
    const b: DriveFolderView = { folder: null, path: [], items: [one, two] };
    const load = vi.spyOn(client, "drive").mockResolvedValueOnce(a).mockResolvedValueOnce(b);
    const got = await readPages(client, { view: "starred" }, 3);
    expect(got.items).toEqual([one, two]);
    expect(load.mock.calls).toEqual([[{ view: "starred" }], [{ view: "starred", cursor: "next" }]]);
    expect(() => joinPages(a, a)).toThrow();
    expect(() => joinPages(a, { ...b, folder: { id: folder.id, name: folder.name, space: "workspace" } })).toThrow();
  });
});

describe("file picker", () => {
  it("previews only new choices that fit the type, access and combined size rules across folders", () => {
    const a = { ...file("A.mD"), versionId: "v1" };
    const b = { ...a, id: "b", name: "B.md" };
    const large = { ...a, id: "large", sizeBytes: 14 };
    const c = { ...a, id: "c", readOnly: true };
    const invalid = { ...a, id: "wrong", name: "Notes.pdf" };
    const limits = { accept: [".md"], maxBytes: 20, maxTotalBytes: 25 };
    const chosen = planSelection([a, large, b, b, invalid], [a], "reference", limits, 4);
    expect(chosen.additions).toEqual([b]);
    expect(chosen.warning).toContain("types or size");
    expect(planSelection([b], [a], "copy", limits, 1).additions).toHaveLength(0);
    expect(planSelection([a, c], [], "grant", limits, 2).additions).toEqual([a]);
    expect(planSelection([a], [a], "copy", limits, 2).warning).toContain("Already included");
    expect(planSelection([large], [a], "reference", limits, 2).warning).toContain("combined limit");
    expect(planSelection([{ ...b, trashedAt: "2026-03-12" }], [], "reference", limits, 2).additions).toEqual([]);
  });
  it("distinguishes an ordinary folder from limited, read-only and app destinations", () => {
    const item = { ...file("Examples", "fld_abcde1234"), kind: "folder" as const, sizeBytes: null };
    const canPick = (f: DriveItem) => planSelection([f], [], "folder", { writable: true }, 1).additions.length;
    expect(canPick(item)).toBe(1);
    expect(canPick({ ...item, app: "notes" })).toBe(0);
    expect(canPick({ ...item, readOnly: true })).toBe(0);
    expect(canPick({ ...item, limited: "root" })).toBe(0);
    expect(canPick(file("not a folder"))).toBe(0);
  });
  it("requires an exact HTTPS origin and workspace, a product, a valid mode and a unique request", () => {
    const args = { app: "notes", workspace: "org_studio", pick: "copy", origin: "https://notes.example", request: crypto.randomUUID() };
    const action = (override: Record<string, string>) => pickerIntent(new URLSearchParams({ ...args, ...override }), "org_studio");
    expect(action({})).toEqual({
      request: args.request,
      target: { app: args.app, workspace: args.workspace, mode: "copy", origin: args.origin },
    });
    for (const origin of ["http://notes.example", "https://notes.example/path", "*", "https://foo@notes.example", "not-an-origin"])
      expect(action({ origin })).toBeNull();
    expect(action({ app: "" })).toBeNull();
    expect(action({ workspace: "org_other" })).toBeNull();
    expect(action({ pick: "grant" })).toBeNull();
    expect(action({ request: "short" })).toBeNull();
  });
});

describe("delimited text", () => {
  it("preserves quoted line breaks, delimiters, leading zeroes, Unicode, and the byte order mark when editing", () => {
    const source = '\ufeffRegion;Code;Notes\r\nKöln;003;"A;B\r\n""C"""\r\n';
    const sheet = readDelimited(source);
    expect(sheet).toMatchObject({ delimiter: ";", newline: "\r\n", malformed: false, truncated: false, bom: true });
    expect(sheet.rows[1]).toEqual(["Köln", "003", 'A;B\r\n"C"']);
    const result = delimitedText(sheet.rows, sheet);
    expect(result).toBe(source);
  });
  it("round-trips tabs and quotes, preserves text, and escapes formulas for an imported copy", () => {
    const source = 'A\tB\n"With\ttab"\t=1+1';
    const sheet = readDelimited(source, true);
    expect(delimitedText(sheet.rows, sheet)).toBe(source);
    expect(delimitedText(sheet.rows, { ...sheet, escapeFormulae: true })).toContain("'=1+1");
    expect([0, 25, 26, 51, 52, 255].map(columnLabel)).toEqual(["A", "Z", "AA", "AZ", "BA", "IV"]);
  });
  it("distinguishes a blank file from a partial or malformed spreadsheet", () => {
    expect(readDelimited("")).toMatchObject({ rows: [], truncated: false, malformed: false });
    expect(readDelimited('key,"unterminated').malformed).toBe(true);
    expect(readDelimited("a,".repeat(260)).truncated).toBe(true);
    const rows = readDelimited("One,Two\n".repeat(rowLimit + 1));
    expect(rows.truncated).toBe(true);
    expect(rows.rows).toHaveLength(rowLimit);
  });
});

describe("archives and folder imports", () => {
  it("plans a private folder, preserves empty directories and checks all entries before decoding", async () => {
    const entries = (names: string[], size = 2) =>
      ({
        entries: new Map(
          names.map((filename) => [filename, { filename, directory: filename.endsWith("/"), encrypted: false, uncompressedSize: size }]),
        ),
      }) as unknown as Archive;
    for (const list of [["../a"], ["x", "x/file"], ["x/ file.txt"], ["x/.."], ["/Top"]])
      expect(() => planUnpack(entries(list), "Docs.zip")).toThrow();
    expect(() => planUnpack(entries(["a"], 25 * 1048576), "Docs.zip")).toThrow();
    expect(() => planUnpack(entries(["a", "b", "c"], 24 * 1048576), "Docs.zip")).toThrow();
    expect(() => planUnpack(entries(Array.from({ length: 101 }, (_, i) => "file" + i)), "Docs.zip")).toThrow();
    const archive = entries(["Notes/", "Notes/Hi.txt", "Other/Empty/"]);
    archive.read = async () => new TextEncoder().encode("hi");
    const plan = planUnpack(archive, "Archive.ZIP");
    expect(plan).toEqual({ folder: "Archive", files: ["Notes/Hi.txt"], empty: ["Other/Empty"], bytes: 2 });
    const files = await unpack(archive, plan, () => {});
    expect(files[0]).toEqual({ path: ["Archive", "Other", "Empty"] });
    expect(files[1]?.path).toEqual(["Archive", "Notes"]);
    expect(files[1]?.file?.name).toBe("Hi.txt");
    expect(await files[1]?.file?.text()).toBe("hi");
  });
  it("accepts ordinary Unicode paths and refuses ambiguous or unsafe paths", () => {
    expect(safePath("Photos/新しい.jpg")).toBe(true);
    for (const p of [
      "C:/temp",
      "../top",
      "images/../root",
      "./readme",
      "/absolute",
      "folder//item",
      "a\\b",
      "a/ \t",
      "a/.. ",
      "a/\0file",
      "x/".repeat(32),
    ])
      expect(safePath(p)).toBe(false);
    expect(isValidName(" hi ")).toBe(true);
  });
  it("reads one member on demand, applies an output cap, and checks its checksum", async () => {
    const bytes = new TextEncoder().encode("sample-member-contents");
    const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false, level: 0 });
    const path = "Project/Notes.txt";
    await zip.add(path, new Uint8ArrayReader(bytes));
    const data = (await zip.close()).slice();
    const reader = await openArchive(data.buffer);
    try {
      expect([...reader.entries.keys()]).toEqual([path]);
      await expect(reader.read(path, bytes.length - 1)).rejects.toThrow();
      expect(await reader.read(path)).toEqual(bytes);
      await expect(reader.read("missing")).rejects.toThrow();
    } finally {
      await reader.close();
    }
    const offset = Buffer.from(data).indexOf(bytes);
    expect(offset).toBeGreaterThan(0);
    data[offset] = 0;
    const corrupt = await openArchive(data.buffer);
    try {
      await expect(corrupt.read(path)).rejects.toThrow();
    } finally {
      await corrupt.close();
    }
  });
  it("drains all batches of directory entries and preserves nested paths", async () => {
    const entry = (name: string) => ({ isFile: true, name, file: (ok: (f: File) => void) => ok(new File(["text"], name)) });
    const folder = (name: string, pages: unknown[][]) => ({
      isFile: false,
      isDirectory: true,
      name,
      createReader: () => ({ readEntries: (ok: (arr: unknown[]) => void) => ok(pages.shift() ?? []) }),
    });
    const dir = folder("Design", [[entry("One.txt")], [folder("Review", [[entry("Two.txt")], [entry("Three.txt")]])]]);
    const data = { items: [{ kind: "file", webkitGetAsEntry: () => dir }] } as unknown as DataTransfer;
    expect((await droppedFiles(data)).map((f) => [f.path, f.file?.name])).toEqual([
      [["Design"], "One.txt"],
      [["Design", "Review"], "Two.txt"],
      [["Design", "Review"], "Three.txt"],
    ]);
  });
});

describe("Document formatting", () => {
  it("preserves selections including Unicode and toggles inline formatting", () => {
    const source = "A 🌲 tree";
    const edit = markdownEdit("bold", source, 2, 4);
    expect(edit).toEqual({ from: 2, to: 4, value: "**🌲**", selection: [4, 6] });
    expect(markdownEdit("bold", "A **🌲** tree", 4, 6)).toEqual({ from: 2, to: 8, value: "🌲", selection: [2, 4] });
    expect(markdownEdit("italic", "_Text_", 0, 6).value).toBe("Text");
    expect(markdownEdit("code", "", 0, 0).selection).toEqual([1, 1]);
    const link = markdownEdit("link", "Files", 0, 5);
    expect(link.value.slice(...link.selection)).toBe("https://");
  });

  it("changes only complete selected lines and keeps the caret on the edited line", () => {
    expect(markdownEdit("heading", "# Hello\nWorld", 4, 4)).toEqual({ from: 0, to: 7, value: "## Hello", selection: [5, 5] });
    expect(markdownEdit("task", "One\nTwo\nThree", 0, 8).value).toBe("- [ ] One\n- [ ] Two");
    expect(markdownEdit("bullet", "- One\n- Two", 0, 11).value).toBe("One\nTwo");
    expect(markdownEdit("quote", "Hello\n", 6, 6)).toEqual({ from: 6, to: 6, value: "> ", selection: [8, 8] });
  });
});

describe("Advanced search", () => {
  it("supports filters alone, plus words, dates, creator, scope and file format", () => {
    const filters = {
      type: "sheet",
      by: "me",
      in: "shared",
      after: "2026-10-01",
      before: "2026-12-27",
      extension: "csv",
      minimumBytes: 10 * 1048576,
      starred: true,
      nameOnly: true,
    } as const;
    expect(parseSearch(searchText("North Star", filters))).toEqual({ query: "North Star", filters });
    expect(parseSearch("type:PDF")).toEqual({ query: "", filters: { type: "pdf" } });
    expect(parseSearch("memo in:apps team")).toEqual({ query: "memo team", filters: { in: "apps" } });
  });
  it("preserves literal file names, quoted queries and invalid operators", () => {
    for (const q of ["report:2026", "type:constructor", "after:2026-02-29", "min:1.1", "by:unknown", "ext:../pdf"])
      expect(parseSearch(q)).toEqual({ query: q });
    expect(parseSearch('"type:pdf"')).toEqual({ query: "type:pdf" });
  });
});

describe("Spreadsheet navigation and sorting", () => {
  it("finds matches on another sheet, outside the rendered page and column block", () => {
    const rows = Array.from({ length: 101 }, () => [] as string[]);
    rows[100]![52] = "COAST";
    expect(
      findCells(
        [
          { name: "A", rows: [["coastline"]] },
          { name: "B", rows },
        ],
        "coast",
      ),
    ).toEqual([
      { tab: 0, row: 0, column: 0 },
      { tab: 1, row: 100, column: 52 },
    ]);
    expect(cellPosition(" ba101 ", 1, 101, 53)).toEqual({ tab: 1, row: 100, column: 52 });
    for (const address of ["A0", "-A1", "A102", "BB1", "1", "A 1", "<script>"]) expect(cellPosition(address, 1, 101, 53)).toBeNull();
  });
  it("keeps a header, numeric order, ties, empty cells and row values together", () => {
    const rows = [
      ["Name", "Count"],
      ["A", "20"],
      ["B", ""],
      ["C", "2"],
      ["D", "2"],
    ];
    expect(sortedRows(rows, 1, true, true).map((r) => r[0])).toEqual(["Name", "C", "D", "A", "B"]);
    expect(sortedRows(rows, 1, true, false).map((r) => r[0])).toEqual(["Name", "A", "C", "D", "B"]);
    expect(rows[1]).toEqual(["A", "20"]);
  });
});
