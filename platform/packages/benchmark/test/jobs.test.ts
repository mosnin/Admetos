import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { deriveDecisions, fill, hashCard, JobCard, loadRegistry, readRegistry } from "../src/jobs.ts";
import { fillKeys, typedOver } from "../src/browser/runner.ts";

const registryPath = new URL("../data/jobs.json", import.meta.url).pathname;
const raw = () => JSON.parse(readFileSync(registryPath, "utf8"));

const card = (over: Partial<JobCard> = {}): JobCard =>
  JobCard.parse({
    id: "t-job",
    version: 1,
    product: "drive",
    sentence: "Share {file} with {person}",
    kind: "core",
    start: "/drive",
    personas: [
      { id: "a", brings: { person: "Ben" }, wants: { role: "viewer" }, before: { file: "Plan.pdf" } },
      { id: "b", brings: { person: "Cy" }, wants: { role: "editor" }, before: { file: "Notes.md" } },
      { id: "c", brings: { person: "Di" }, wants: { role: "viewer" }, before: { file: "Q3.xlsx" } },
    ],
    fields: { who: "{brings.person}", what: "{before.file}", role: "{wants.role}", kind: "person" },
    assert: [{ visible: { role: "listitem", name: "{person}" } }],
    script: [{ click: { role: "button", name: "Share" } }],
    agent: [],
    writes: [{ kind: "share", effect: "share" }],
    ...over,
  });

describe("the registry", () => {
  it("loads, and every in-repo card's hash matches its contents", () => {
    const reg = loadRegistry(raw());
    expect(reg.cards.length).toBeGreaterThanOrEqual(5);
    expect(reg.heldOut.length).toBeGreaterThan(0);
    for (const c of reg.cards) expect(c.personas.length).toBeGreaterThanOrEqual(3);
  });

  it("refuses a card changed without re-hashing", () => {
    const r = raw();
    const c = r.jobs.find((j: { heldOut?: boolean }) => !j.heldOut);
    c.sentence = `${c.sentence} quickly`;
    expect(() => loadRegistry(r)).toThrow(/hash does not match/);
  });

  it("refuses a job listed twice: each job has one owning product", () => {
    const r = raw();
    const c = r.jobs.find((j: { heldOut?: boolean }) => !j.heldOut);
    r.jobs.push({ ...c, product: "podium" });
    expect(() => loadRegistry(r)).toThrow(/appears twice/);
  });

  it("keeps held-out contents out of the repository and loads them from a path", () => {
    const text = readFileSync(registryPath, "utf8");
    const reg = loadRegistry(raw());
    for (const h of reg.heldOut) {
      expect(text).not.toMatch(new RegExp(`"id":\\s*"${h.id}"[^}]*"sentence"`));
      expect(reg.heldOutCards).toHaveLength(0);
    }
    // A held-out card supplied at release must match the hash the registry committed to.
    const secret = card({ id: "held-1" });
    const r = raw();
    r.jobs.push({ id: "held-1", product: "drive", heldOut: true, hash: hashCard(secret) });
    const dir = mkdtempSync(join(tmpdir(), "bench-"));
    const regFile = join(dir, "jobs.json");
    const heldFile = join(dir, "held.json");
    writeFileSync(regFile, JSON.stringify(r));
    writeFileSync(heldFile, JSON.stringify([secret]));
    expect(readRegistry(regFile, heldFile).heldOutCards.map((c) => c.id)).toEqual(["held-1"]);
    writeFileSync(heldFile, JSON.stringify([{ ...secret, sentence: "something else" }]));
    expect(() => readRegistry(regFile, heldFile)).toThrow(/hash does not match/);
    writeFileSync(heldFile, JSON.stringify([{ ...secret, id: "held-2" }]));
    expect(() => readRegistry(regFile, heldFile)).toThrow(/not declared/);
  });

  it("hashes canonically: key order does not change a hash", () => {
    const c = card();
    const reordered = Object.fromEntries(Object.entries(c).reverse());
    expect(hashCard(reordered)).toBe(hashCard(c));
  });
});

describe("fixtures", () => {
  it("fills a sentence from a persona and refuses a missing value", () => {
    const c = card();
    expect(fill(c.sentence, c.personas[0]!)).toBe("Share Plan.pdf with Ben");
    expect(() => fill("{brings.nothing}", c.personas[0]!)).toThrow(/no value/);
  });

  it("derives the decision count from the fixtures, not from what anyone typed", () => {
    const d = deriveDecisions(card());
    expect(d.fields).toEqual({ who: "content", what: "computable", role: "decision", kind: "fixed" });
    expect(d).toMatchObject({ decisions: 1, content: 1, limit: 2 });
  });

  it("a field that differs between personas is a decision, however it is named", () => {
    const c = card({ fields: { x: "{wants.role}" } });
    expect(deriveDecisions(c).decisions).toBe(1);
    const same = card({ fields: { x: "viewer" } });
    expect(deriveDecisions(same).decisions).toBe(0);
  });

  it("every in-repo Drive card has a limit of at least one", () => {
    for (const c of loadRegistry(raw()).cards) expect(deriveDecisions(c).limit).toBeGreaterThanOrEqual(c.kind === "first-run" ? 0 : 1);
  });
});

describe("typing over a selection", () => {
  it("types only what replaces the selected stem, and clears the field when the selection does not line up", () => {
    expect(typedOver("Untitled.md", 0, 8, "Offsite agenda.md")).toBe("Offsite agenda");
    expect(typedOver("Untitled folder", 0, 15, "Q4 board pack")).toBe("Q4 board pack");
    expect(typedOver("Untitled.md", 0, 8, "Offsite agenda.txt")).toBeNull();
    expect(typedOver("Untitled.md", 11, 11, "Offsite.md")).toBeNull();
    expect(typedOver("Untitled.md", null, null, "x")).toBeNull();
    // A selection replaced by nothing is erased, not left in place.
    expect(fillKeys("Report.md", 0, 6, ".md")).toEqual({ selectAll: false, erase: true, type: "" });
    expect(fillKeys("Report.md", 9, 9, "Report.md")).toEqual({ selectAll: false, erase: false, type: "" });
    expect(fillKeys("Untitled.md", 0, 8, "Offsite agenda.md")).toEqual({ selectAll: false, erase: false, type: "Offsite agenda" });
    expect(fillKeys("Untitled.md", 0, 8, "Offsite.txt")).toEqual({ selectAll: true, erase: false, type: "Offsite.txt" });
    expect(fillKeys("", null, null, "x")).toEqual({ selectAll: false, erase: false, type: "x" });
  });
});
