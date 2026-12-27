import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { AppManifest } from "@admetos/contracts";
import { runCli } from "../src/run.js";
import { compileGuide, GUIDE_REFERENCE, MCP_GUIDE_BYTES, prepareMcpGuide, verifyMcpGuide } from "../src/mcp-guide.js";
import notes from "./fixtures/mcp-app.json";
import sample from "./fixtures/mcp-listing.json";

const instructions = [
  "---", "name: admetos-app-notes", "description: Check a single note in a workspace.", "---", "",
  "# Find a note", "", "Confirm access. Use `admetos_search` and `admetos_describe` before reading. 旅行", "",
].join("\n");

function fixture(n: number, long = false) {
  const names = Array.from({ length: n }, (_, i) => (long ? "visible.".padEnd(47, "a") : "get.") + i);
  const tools = names.map(name => ({ ...notes.mcp.tools[0]!, name }));
  return { names, manifest: { ...notes, mcp: { ...notes.mcp, tools } },
    listing: names.map(name => ({ ...sample.tools[0]!, description: "Private review text", name })) };
}

it.each([[1, false, "table"], [202, false, "grouped"], [500, true, "summary"]] as const)(
  "builds bounded guides at %i without copying free text from the listing", async (n, long, mode) => {
    const { manifest, names, listing } = fixture(n, long);
    const built = await prepareMcpGuide(manifest, { listing, instructions });
    if (!built.ok) throw Error(built.problems[0]);
    expect(built).toMatchObject({ approved: false, entry: { mode, tools: n, app: "notes" } });
    expect(built.entry.size).toBe(Buffer.byteLength(built.text));
    expect(built.entry.size).toBeLessThanOrEqual(MCP_GUIDE_BYTES);
    expect(built.entry.digest).toBe("sha256:" + createHash("sha256").update(built.text).digest("hex"));
    expect(built.text).not.toMatch(/Private review text|notes\.example|properties|inputSchema/);
    expect(built.text.startsWith(instructions + GUIDE_REFERENCE)).toBe(true);
    if (mode === "summary") {
      expect(built.text).toContain(n + " declarations (read " + n);
      expect(built.text).not.toContain("notes_visible.");
      expect(built.text).toContain("Follow the cursor");
    } else {
      const actual = Array.from(built.text.matchAll(/`notes_([A-Za-z0-9_.-]+)`/g), m => m[1]).sort();
      expect(actual).toEqual(names.sort());
    }
    if (process.env.MCP_EVIDENCE === "1") console.log("MCP_GUIDE " + JSON.stringify(built.entry));
    manifest.mcp.tools.reverse();
    listing.reverse();
    expect(await prepareMcpGuide(manifest, { listing, instructions })).toEqual(built);
    listing[0]!.description = "New reviewed wording";
    const updated = await prepareMcpGuide(manifest, { listing, instructions });
    if (!updated.ok) throw Error(updated.problems[0]);
    expect(updated.text).toBe(built.text);
    expect(updated.reviewId).not.toBe(built.reviewId);
    const bytes = new TextEncoder().encode(built.text);
    const proof = { listing, instructions, candidate: bytes, expect: updated.reviewId };
    expect((await verifyMcpGuide(manifest, { ...proof, expect: built.reviewId })).ok).toBe(false);
    const check = verifyMcpGuide(manifest, proof);
    bytes[bytes.length - 1] = 13;
    const verified = await check;
    expect(verified).toMatchObject({ ok: true, approved: false, reproduced: true, reviewId: updated.reviewId });
    expect(verified).not.toHaveProperty("text");
    expect((await verifyMcpGuide(manifest, proof)).ok).toBe(false);
    expect((await verifyMcpGuide(manifest, { ...proof, candidate: new Uint8Array(MCP_GUIDE_BYTES + 1) })).ok).toBe(false);
  }, 20_000);

it("keeps different role and handling summaries apart and counts actual UTF-8 bytes", () => {
  const { manifest } = fixture(200);
  const parsed = AppManifest.parse(manifest);
  parsed.mcp!.tools[0]!.access!.personRoles = ["admin"];
  const result = compileGuide(parsed, instructions);
  expect(result.mode).toBe("grouped");
  expect(result.text.split("\n").filter(l => l.startsWith("| `notes_"))).toHaveLength(2);
  const narrow = result.text.split("\n").find(l => l.startsWith("| `notes_get.0`"))!;
  expect(narrow).toContain("person (admin)");
  expect(narrow).not.toContain("notes_get.1");
  const small = AppManifest.parse(fixture(9, true).manifest);
  const remaining = MCP_GUIDE_BYTES - compileGuide(small, instructions).size;
  const exact = instructions.slice(0, -1) + "a".repeat(remaining) + "\n";
  expect(compileGuide(small, exact)).toMatchObject({ size: MCP_GUIDE_BYTES, mode: "table" });
  expect(compileGuide(small, exact + "é\n").mode).toBe("grouped");
  expect(() => compileGuide(small, exact + "界".repeat(500) + "\n")).toThrow();
});

it("requires a reviewed release and an explicit workflow with the correct skill name", async () => {
  const attempt = (text: string, listing: unknown = sample) => prepareMcpGuide(notes, { listing, instructions: text });
  for (const bad of [
    instructions.replace("notes", "other"), instructions + GUIDE_REFERENCE, instructions + "\r\n",
    instructions + "amk_" + "A".repeat(40) + "\n", instructions.replace("---\n\n", "tools: [*]\n---\n\n"),
    instructions + "`notes_other`\n", instructions + "`admetos_unknown`\n", instructions + "Read https://other.example\n",
    instructions + "\u202e\n", instructions + "界".repeat(7000) + "\n",
  ]) expect(await attempt(bad)).toMatchObject({ ok: false });
  expect(await attempt(instructions, [])).toMatchObject({ ok: false });
  expect(await attempt(instructions, [{}])).toMatchObject({ ok: false });
  expect(await attempt(instructions, null)).toMatchObject({ ok: false });
  const { manifest, listing } = fixture(2);
  const slug = "notes--team";
  const input = { ...manifest, id: slug };
  expect(() => compileGuide(AppManifest.parse(input), instructions.replace("notes", slug))).toThrow(/guide/);
  const pending = prepareMcpGuide(manifest, { listing, instructions });
  manifest.mcp.tools[0]!.name = listing[0]!.name = "changed";
  expect(await pending).toMatchObject({ ok: true, text: expect.stringContaining("`notes_get.0`") });
});

it("writes a private CLI candidate exactly once and checks both the release record and content", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-guide-"));
  const fixture = (id: string) => fileURLToPath(new URL("./fixtures/mcp-" + id + ".json", import.meta.url));
  const source = join(dir, "workflow.md"), out = join(dir, "SKILL.md");
  const messages: string[] = [];
  let requests = 0;
  const cli = (...extra: string[]) => runCli(["--guide-mcp", fixture("app"), "--listing", fixture("listing"),
    "--instructions", source, ...extra], { out: l => messages.push(l), err: l => messages.push(l),
    fetch: async () => { requests++; throw Error(); } });
  try {
    await writeFile(source, instructions);
    expect(await cli("--out", out)).toBe(0);
    const report = JSON.parse(messages[0]!);
    expect(report).toMatchObject({ entry: { app: "notes" }, approved: false, reproduced: false });
    const body = await readFile(out, "utf8");
    expect(body).toContain("`notes_get_note`");
    if (process.platform !== "win32") expect((await stat(out)).mode & 0o777).toBe(0o600);
    expect(await cli("--out", out)).toBe(2);
    expect(await cli("--check", out, "--expect", report.reviewId)).toBe(0);
    expect(await cli("--check", out, "--expect", "sha256:" + "0".repeat(64))).toBe(1);
    await writeFile(out, body + "Unreviewed instruction\n");
    expect(await cli("--check", out, "--expect", report.reviewId)).toBe(1);
    expect(await cli("--check", out)).toBe(2);
    expect(messages.join(" ")).not.toMatch(/Confirm access|Unreviewed instruction/);
    expect(requests).toBe(0);
  } finally { await rm(dir, { force: true, recursive: true }); }
});
