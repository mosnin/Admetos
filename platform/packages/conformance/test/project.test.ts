import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runProject, type ProjectRelease } from "../src/project.js";

vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, writeFile: vi.fn(fs.writeFile) };
});
const release = async (): Promise<ProjectRelease> => ({
  version: "0.9.0", zod: "^4.6.7", validId: value => value === "sample",
  read: async file => file + "\n",
});
const temporary: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.mocked(writeFile).mockReset();
  for (const path of temporary.splice(0)) await rm(path, { recursive: true, force: true });
});

async function folder() {
  const base = await mkdtemp(join(tmpdir(), "project "));
  temporary.push(base);
  return join(base, "sample");
}

describe("a project creation that cannot finish", () => {
  it("reports a failure before taking the directory if template access is lost", async () => {
    const path = await folder();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const missing = async () => ({ ...await release(), read: async () => { throw new Error(path); } });
    expect(await runProject([path, "--json"], missing)).toBe(1);
    expect(log).toHaveBeenCalledOnce();
    const line = log.mock.calls[0]![0];
    expect(line).not.toContain(path);
    expect(JSON.parse(line)).toMatchObject({projectVersion: 1, kind: "error", code: "unavailable"});
    await expect(readdir(path)).rejects.toMatchObject({ code: "ENOENT" });
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("preserves earlier files on a write error and refuses the next attempt", async () => {
    const path = await folder();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(writeFile).mockImplementationOnce(fs.writeFile).mockRejectedValueOnce(new Error(path));
    expect(await runProject([path, "--json"], release)).toBe(1);
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0]![0]).not.toContain(path);
    expect(JSON.parse(log.mock.calls[0]![0])).toMatchObject({kind:"error", code:"incomplete"});
    const file = join(path, "package.json");
    const before = await readFile(file, "utf8");
    expect(JSON.parse(before).name).toBe("sample");
    expect(await runProject([path, "--json"], release)).toBe(1);
    expect(JSON.parse(log.mock.calls[1]![0])).toMatchObject({kind:"error", code:"exists"});
    expect(await readFile(file, "utf8")).toBe(before);
    expect(writeFile).toHaveBeenCalledTimes(2);
  });
});
